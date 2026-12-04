import {
    blockerFor,
    checkWarnings,
    containerState,
    gpuNeedsToolkit,
    toolkitInstallCommand,
    buildCheckScript,
    buildDockerRunCommand,
    EXIT_MARKER,
    explainDockerFailure,
    hasStoppedContainer,
    isRemoteTabbyRunning,
    parseExecOutput,
    parseRemoteCheck,
    recommendTabbyPlan,
    withExitMarker,
} from '../src/utils/remote-tabby-install.utils';

describe('exit marker', () => {
    it('appends the status and reads it back', () => {
        expect(withExitMarker('docker ps')).toBe(`docker ps\necho "${EXIT_MARKER}:$?"`);
        expect(parseExecOutput(`abc123\n${EXIT_MARKER}:0\n`)).toEqual({ output: 'abc123', code: 0 });
        expect(parseExecOutput(`Error: boom\r\n${EXIT_MARKER}:125`)).toEqual({ output: 'Error: boom', code: 125 });
        expect(parseExecOutput('cut off')).toEqual({ output: 'cut off', code: null });
    });
});

describe('check script', () => {
    it('is read-only and probes the chosen port', () => {
        const script = buildCheckScript(8080);
        expect(script).toContain('http://127.0.0.1:8080/v1/health');
        expect(script).not.toMatch(/docker (run|rm|start|stop|pull)\b/);
        expect(script).not.toMatch(/\bsudo\b/);
    });

    it('parses a GPU server with Docker', () => {
        const check = parseRemoteCheck([
            'os=Linux x86_64',
            'distro=Ubuntu 22.04.4 LTS',
            'distro_id=ubuntu debian',
            'nvidia_toolkit=yes',
            'mem_mb=63883',
            'disk_free_mb=420113',
            'docker_version=Docker version 27.3.1, build ce12230',
            'docker=ok',
            'container=',
            'gpu=NVIDIA L4, 23034',
            'health=000',
        ].join('\n'));
        expect(check).toEqual({
            os: 'Linux x86_64',
            distro: 'Ubuntu 22.04.4 LTS',
            distroId: 'ubuntu debian',
            nvidiaToolkit: true,
            memoryMiB: 63883,
            diskFreeMiB: 420113,
            docker: 'ok',
            dockerVersion: 'Docker version 27.3.1, build ce12230',
            gpus: [{ name: 'NVIDIA L4', memoryMiB: 23034 }],
            container: '',
            health: 0,
        });
    });

    it('reads a missing Docker, a running container and a 401 health check', () => {
        expect(parseRemoteCheck('os=Linux aarch64\ndocker=missing\nhealth=').docker).toBe('missing');
        const running = parseRemoteCheck('docker=ok\ncontainer=Up 3 hours\nhealth=401')
        expect(isRemoteTabbyRunning(running)).toBe(true);
        expect(hasStoppedContainer(running)).toBe(false);
        expect(hasStoppedContainer(parseRemoteCheck('docker=ok\ncontainer=Exited (137) 2 days ago\nhealth=000'))).toBe(true);
    });
});

describe('recommendTabbyPlan', () => {
    const base = { os: 'Linux x86_64', distro: '', distroId: '', nvidiaToolkit: true, memoryMiB: 0, diskFreeMiB: 0, docker: 'ok' as const, dockerVersion: '', container: '', health: 0 };

    it('picks 7B models for a large GPU, 1.5B for a small one, and the smallest pair on CPU', () => {
        expect(recommendTabbyPlan({ ...base, gpus: [{ name: 'NVIDIA L4', memoryMiB: 23034 }] })).toMatchObject({ completionModel: 'Qwen2.5-Coder-7B', chatModel: 'Qwen2.5-Coder-7B-Instruct', device: 'cuda' });
        expect(recommendTabbyPlan({ ...base, gpus: [{ name: 'NVIDIA T400', memoryMiB: 4096 }] })).toMatchObject({ completionModel: 'Qwen2.5-Coder-1.5B', device: 'cuda' });
        expect(recommendTabbyPlan({ ...base, gpus: [] })).toMatchObject({ completionModel: 'StarCoder-1B', chatModel: 'Qwen2-1.5B-Instruct', device: 'cpu' });
    });
});

describe('buildDockerRunCommand', () => {
    it('binds to the server loopback and uses the GPU when chosen', () => {
        expect(buildDockerRunCommand({ completionModel: 'Qwen2.5-Coder-7B', chatModel: 'Qwen2.5-Coder-7B-Instruct', device: 'cuda', remotePort: 8080 }))
            .toBe('docker run -d --name tabby --restart unless-stopped --gpus all -p 127.0.0.1:8080:8080 -v "$HOME/.tabby:/data" tabbyml/tabby serve --model Qwen2.5-Coder-7B --chat-model Qwen2.5-Coder-7B-Instruct --device cuda');
    });

    it('drops the GPU flags on CPU', () => {
        const command = buildDockerRunCommand({ completionModel: 'StarCoder-1B', chatModel: 'Qwen2-1.5B-Instruct', device: 'cpu', remotePort: 9090 });
        expect(command).not.toContain('--gpus');
        expect(command).not.toContain('--device');
        expect(command).toContain('-p 127.0.0.1:9090:8080');
    });

    it('rejects model names that could inject shell', () => {
        expect(() => buildDockerRunCommand({ completionModel: 'x; rm -rf ~', chatModel: 'Qwen2-1.5B-Instruct', device: 'cpu', remotePort: 8080 })).toThrow(/Model names/);
        expect(() => buildDockerRunCommand({ completionModel: 'StarCoder-1B', chatModel: '$(id)', device: 'cpu', remotePort: 8080 })).toThrow(/Model names/);
        expect(() => buildDockerRunCommand({ completionModel: 'StarCoder-1B', chatModel: 'Qwen2-1.5B-Instruct', device: 'cpu', remotePort: 70000 })).toThrow(/port/);
    });
});

describe('blockers and failures', () => {
    const base = { os: '', distro: '', distroId: '', nvidiaToolkit: false, memoryMiB: 0, diskFreeMiB: 0, dockerVersion: '', gpus: [], container: '', health: 0 };

    it('gives the fix command for missing Docker and missing permission', () => {
        expect(blockerFor({ ...base, docker: 'missing' })?.fix).toBe('curl -fsSL https://get.docker.com | sudo sh');
        expect(blockerFor({ ...base, docker: 'denied' })?.fix).toBe('sudo usermod -aG docker $USER');
        expect(blockerFor({ ...base, docker: 'ok' })).toBeNull();
    });

    it('explains common docker run failures', () => {
        expect(explainDockerFailure('docker: Error response from daemon: could not select device driver "" with capabilities: [[gpu]].')).toMatch(/NVIDIA Container Toolkit/);
        expect(explainDockerFailure('Bind for 127.0.0.1:8080 failed: port is already allocated.')).toMatch(/already in use on the server/);
        expect(explainDockerFailure('docker: Error response from daemon: Conflict. The container name "/tabby" is already in use by container "abc"')).toMatch(/already exists/);
        expect(explainDockerFailure('weird\nlast line here')).toBe('Docker failed: last line here');
    });
});

describe('checkWarnings', () => {
    const base = { os: 'Linux x86_64', distro: 'Ubuntu 22.04.4 LTS', distroId: 'ubuntu debian', nvidiaToolkit: true, memoryMiB: 65_536, diskFreeMiB: 400_000, docker: 'ok' as const, dockerVersion: '', gpus: [], container: '', health: 0 };
    const small = { completionModel: 'StarCoder-1B', chatModel: 'Qwen2-1.5B-Instruct', device: 'cpu' as const, remotePort: 8080 };
    const big = { completionModel: 'Qwen2.5-Coder-7B', chatModel: 'Qwen2.5-Coder-7B-Instruct', device: 'cuda' as const, remotePort: 8080 };

    it('is quiet for a roomy Linux server', () => {
        expect(checkWarnings(base, big)).toEqual([]);
    });

    it('flags a network device', () => {
        expect(checkWarnings({ ...base, distro: 'Junos OS Evolved 23.4R2' }, small)[0]).toMatch(/network device \(Junos OS Evolved/);
    });

    it('flags too little RAM for the chosen models, and too little disk', () => {
        expect(checkWarnings({ ...base, memoryMiB: 12_000 }, big)).toEqual(['The server has 12 GB of RAM; these models need about 16 GB or more.']);
        expect(checkWarnings({ ...base, memoryMiB: 12_000 }, small)).toEqual([]);
        expect(checkWarnings({ ...base, diskFreeMiB: 9_000 }, small)[0]).toMatch(/Only 9 GB is free/);
    });

    it('stays quiet when RAM and disk are unknown', () => {
        expect(checkWarnings({ ...base, memoryMiB: 0, diskFreeMiB: 0 }, big)).toEqual([]);
    });
});

describe('GPU without the NVIDIA Container Toolkit', () => {
    const gpuServer = parseRemoteCheck('os=Linux x86_64\ndistro_id=ubuntu debian\ndocker=ok\ngpu=NVIDIA A100-SXM4-80GB, 81920\nnvidia_toolkit=no\ncontainer=Created\nhealth=000');

    it('is detected, and the plan falls back to CPU until the toolkit is installed', () => {
        expect(gpuNeedsToolkit(gpuServer)).toBe(true);
        expect(recommendTabbyPlan(gpuServer)).toMatchObject({ device: 'cpu', completionModel: 'StarCoder-1B' });
        expect(recommendTabbyPlan({ ...gpuServer, nvidiaToolkit: true })).toMatchObject({ device: 'cuda', completionModel: 'Qwen2.5-Coder-7B' });
    });

    it('gives the apt or dnf install for the distribution', () => {
        const apt = toolkitInstallCommand(gpuServer)!;
        expect(apt).toContain('sudo apt-get install -y nvidia-container-toolkit');
        // Only NVIDIA's list is refreshed, so another broken repository can't stop the chain.
        expect(apt).toContain('sudo apt-get update -o Dir::Etc::sourcelist=sources.list.d/nvidia-container-toolkit.list -o Dir::Etc::sourceparts=-');
        expect(apt).not.toMatch(/sudo apt-get update &&/);
        expect(apt).toMatch(/nvidia-ctk runtime configure --runtime=docker && sudo systemctl restart docker$/);
        expect(toolkitInstallCommand({ ...gpuServer, distroId: 'rocky rhel centos fedora' })).toContain('install -y --setopt=skip_if_unavailable=True nvidia-container-toolkit');
        expect(toolkitInstallCommand({ ...gpuServer, distroId: 'arch' })).toBeNull();
    });

    it('treats a created-but-never-started container as a leftover to replace', () => {
        expect(containerState(gpuServer)).toBe('created');
        expect(hasStoppedContainer(gpuServer)).toBe(false);
        expect(containerState({ ...gpuServer, container: 'Exited (1) 3 minutes ago' })).toBe('exited');
        expect(containerState({ ...gpuServer, container: 'Up 10 seconds' })).toBe('running');
        expect(buildDockerRunCommand({ completionModel: 'StarCoder-1B', chatModel: 'Qwen2-1.5B-Instruct', device: 'cpu', remotePort: 8080 }, true))
            .toMatch(/^docker rm tabby && docker run -d --name tabby /);
    });
});
