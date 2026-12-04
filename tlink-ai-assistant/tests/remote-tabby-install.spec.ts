import {
    blockerFor,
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
            'docker_version=Docker version 27.3.1, build ce12230',
            'docker=ok',
            'container=',
            'gpu=NVIDIA L4, 23034',
            'health=000',
        ].join('\n'));
        expect(check).toEqual({
            os: 'Linux x86_64',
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
    const base = { os: 'Linux x86_64', docker: 'ok' as const, dockerVersion: '', container: '', health: 0 };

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
    const base = { os: '', dockerVersion: '', gpus: [], container: '', health: 0 };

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
