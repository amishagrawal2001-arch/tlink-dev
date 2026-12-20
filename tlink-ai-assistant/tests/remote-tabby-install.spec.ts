import {
    REMOTE_MOVE_TABBY_FOLDER,
    blockerFor,
    gpuProblem,
    gpuUsable,
    isGpuFailure,
    checkWarnings,
    containerState,
    gpuNeedsToolkit,
    gpuDriverProblem,
    hasNvidiaGpu,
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
    buildWaitScript,
    parseWaitOutput,
    tabbyContainerDown,
    explainTabbyExit,
    WAIT_LOG_MARKER,
    viaSh,
    gpuSelectable,
    buildHealthProbeLines,
    isStaleTabbyForward,
    portTakenByOtherService,
    TABBY_FORWARD_DESCRIPTION,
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
        // The existing container's published port, else the chosen one; never through a proxy.
        expect(script).toContain('curl --noproxy \'*\'');
        expect(script).toContain('p=${tabby_port:-8080}');
        expect(script).toContain('"http://127.0.0.1:$p/v1/health"');
        expect(script).not.toMatch(/docker (run|rm|start|stop|pull)\b/);
        expect(script).not.toMatch(/\bsudo\b/);
    });

    it('parses a GPU server with Docker', () => {
        const check = parseRemoteCheck([
            'os=Linux x86_64',
            'distro=Ubuntu 22.04.4 LTS',
            'distro_id=ubuntu debian',
            'nvidia_toolkit=yes',
            'nvidia_kmod=yes',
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
            nvidiaKernelModule: true,
            nvidiaPciDrivers: [],
            nvidiaSmi: 'missing',
            kernel: '',
            nvidiaModuleOnDisk: null,
            nvidiaModuleVersion: '',
            nouveau: false,
            secureBoot: false,
            dockerSnap: false,
            dockerRootless: false,
            memoryMiB: 63883,
            diskFreeMiB: 420113,
            docker: 'ok',
            dockerVersion: 'Docker version 27.3.1, build ce12230',
            gpus: [{ name: 'NVIDIA L4', memoryMiB: 23034 }],
            container: '',
            containerPort: 0,
            health: 0,
            identity: 'unknown',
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
    const base = { ...parseRemoteCheck(''), os: 'Linux x86_64', nvidiaToolkit: true, nvidiaKernelModule: true, docker: 'ok' as const };

    it('picks 7B models for a large GPU, 1.5B for a small one, and the smallest pair on CPU', () => {
        expect(recommendTabbyPlan({ ...base, gpus: [{ name: 'NVIDIA L4', memoryMiB: 23034 }] })).toMatchObject({ completionModel: 'Qwen2.5-Coder-7B', chatModel: 'Qwen2.5-Coder-7B-Instruct', device: 'cuda' });
        expect(recommendTabbyPlan({ ...base, gpus: [{ name: 'NVIDIA T400', memoryMiB: 4096 }] })).toMatchObject({ completionModel: 'Qwen2.5-Coder-1.5B', device: 'cuda' });
        expect(recommendTabbyPlan({ ...base, gpus: [] })).toMatchObject({ completionModel: 'StarCoder-1B', chatModel: 'Qwen2-1.5B-Instruct', device: 'cpu' });
    });
});

describe('buildDockerRunCommand', () => {
    it('binds to the server loopback and uses the GPU when chosen', () => {
        expect(buildDockerRunCommand({ completionModel: 'Qwen2.5-Coder-7B', chatModel: 'Qwen2.5-Coder-7B-Instruct', device: 'cuda', remotePort: 8080 }))
            .toBe(`${REMOTE_MOVE_TABBY_FOLDER}; docker run -d --name tabby --restart unless-stopped --gpus all -p 127.0.0.1:8080:8080 -v "$HOME/.tlinkAI:/data" tabbyml/tabby serve --model Qwen2.5-Coder-7B --chat-model Qwen2.5-Coder-7B-Instruct --device cuda`);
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
    const base = parseRemoteCheck('');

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
    const base = { ...parseRemoteCheck(''), os: 'Linux x86_64', distro: 'Ubuntu 22.04.4 LTS', distroId: 'ubuntu debian', nvidiaToolkit: true, nvidiaKernelModule: true, memoryMiB: 65_536, diskFreeMiB: 400_000, docker: 'ok' as const };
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
        expect(recommendTabbyPlan({ ...gpuServer, nvidiaToolkit: true, nvidiaKernelModule: true })).toMatchObject({ device: 'cuda', completionModel: 'Qwen2.5-Coder-7B' });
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
        expect(containerState({ ...gpuServer, container: 'Restarting (1) 4 seconds ago' })).toBe('restarting');
        expect(hasStoppedContainer({ ...gpuServer, container: 'Restarting (1) 4 seconds ago' })).toBe(false);
        // Force-replace refuses a container that is running by the time it runs.
        expect(buildDockerRunCommand({ completionModel: 'StarCoder-1B', chatModel: 'Qwen2-1.5B-Instruct', device: 'cpu', remotePort: 8080 }, 'force'))
            .toMatch(/; if docker inspect -f '\{\{\.State\.Status\}\}' tabby 2>\/dev\/null \| grep -qx running; then echo "The tabby container is running now.*" >&2; false; else docker rm -f tabby && docker run -d --name tabby .*; fi$/);
        expect(buildDockerRunCommand({ completionModel: 'StarCoder-1B', chatModel: 'Qwen2-1.5B-Instruct', device: 'cpu', remotePort: 8080 }, true))
            .toBe(`${REMOTE_MOVE_TABBY_FOLDER}; docker rm tabby && docker run -d --name tabby --restart unless-stopped -p 127.0.0.1:8080:8080 -v "$HOME/.tlinkAI:/data" tabbyml/tabby serve --model StarCoder-1B --chat-model Qwen2-1.5B-Instruct`);
    });
});

describe('GPU problems Docker reports as "driver not loaded"', () => {
    const ok = parseRemoteCheck('os=Linux x86_64\ndocker=ok\ngpu=NVIDIA H100 80GB HBM3, 81559\nnvidia_toolkit=yes\nnvidia_kmod=yes\nhealth=000');

    it('a healthy GPU server gets the GPU plan', () => {
        expect(gpuProblem(ok)).toBeNull();
        expect(gpuUsable(ok)).toBe(true);
        expect(recommendTabbyPlan(ok).device).toBe('cuda');
    });

    it('names snap Docker and rootless Docker, and falls back to CPU', () => {
        expect(gpuProblem({ ...ok, dockerSnap: true })).toMatch(/snap package/);
        expect(gpuProblem({ ...ok, dockerRootless: true })).toMatch(/rootless/);
        // nvidia-smi listing the GPU means the driver works, whatever /proc says.
        expect(gpuProblem({ ...ok, nvidiaKernelModule: false })).toBeNull();
        expect(recommendTabbyPlan({ ...ok, dockerSnap: true }).device).toBe('cpu');
        expect(parseRemoteCheck('docker_snap=yes\ndocker_rootless=yes')).toMatchObject({ dockerSnap: true, dockerRootless: true });
    });

    it('explains the hook errors precisely', () => {
        const hook = 'docker: Error response from daemon: failed to create task for container: failed to create shim task: OCI runtime create failed: runc create failed: unable to start container process: error during container init: error running prestart hook #0: exit status 1, stdout: , stderr: Auto-detected mode as \'legacy\'\nnvidia-container-cli: initialization error: nvml error: driver not loaded';
        expect(explainDockerFailure(hook)).toMatch(/couldn't reach the GPU driver/);
        expect(explainDockerFailure(hook)).not.toMatch(/install the NVIDIA Container Toolkit/);
        expect(explainDockerFailure('nvidia-container-cli: initialization error: nvml error: driver/library version mismatch')).toMatch(/Reboot the server/);
        expect(isGpuFailure(hook)).toBe(true);
        expect(isGpuFailure('port is already allocated')).toBe(false);
    });
});

describe('NVIDIA driver not loaded on the server', () => {
    // The server from the bug report: nvidia-smi fails, the GPU is only on the
    // PCI bus, the toolkit is installed, and modprobe nvidia fails.
    const server = (extra: string) => parseRemoteCheck([
        'os=Linux x86_64', 'distro_id=ubuntu debian', 'kernel=6.8.0-49-generic', 'docker=ok', 'nvidia_toolkit=yes',
        'nvidia_smi=failed', 'nvidia_pci=', 'nvidia_pci=', 'health=000', extra,
    ].join('\n'));

    it('finds the GPU on the PCI bus, never from nvidia-smi\'s error text', () => {
        const check = parseRemoteCheck('nvidia_smi=failed\ngpu=NVIDIA-SMI has failed because it couldn\'t communicate with the NVIDIA driver. Make sure that the latest NVIDIA driver is installed and running.\nnvidia_pci=\nnvidia_pci=nvidia\nnvidia_module=none');
        expect(check.gpus).toEqual([]);
        expect(check.nvidiaPciDrivers).toEqual(['', 'nvidia']);
        expect(check).toMatchObject({ nvidiaSmi: 'failed', nvidiaModuleOnDisk: false, nvidiaModuleVersion: '' });
        expect(hasNvidiaGpu(check)).toBe(true);
    });

    it('names a missing module for the running kernel, and uses the CPU', () => {
        const check = server('nvidia_module=none');
        expect(gpuDriverProblem(check)).toMatch(/no NVIDIA kernel module for the running kernel 6\.8\.0-49-generic/);
        expect(gpuDriverProblem(check)).toContain('sudo ubuntu-drivers install --gpgpu');
        expect(gpuDriverProblem({ ...check, distroId: 'rocky rhel' })).not.toContain('ubuntu-drivers');
        expect(gpuProblem(check)).toBe(gpuDriverProblem(check));
        expect(gpuUsable(check)).toBe(false);
        expect(recommendTabbyPlan(check).device).toBe('cpu');
    });

    it('names vfio-pci, nouveau, no driver at all, and Secure Boot', () => {
        expect(gpuDriverProblem(parseRemoteCheck('nvidia_pci=vfio-pci\nnvidia_module=550.127.05'))).toMatch(/bound to vfio-pci/);
        expect(gpuDriverProblem(server('nvidia_module=550.127.05\nnouveau=yes'))).toMatch(/nouveau driver has the GPU/);
        expect(gpuDriverProblem(parseRemoteCheck('nvidia_smi=missing\nnvidia_pci=\nnvidia_module=none'))).toMatch(/no NVIDIA driver on this server/);
        expect(gpuDriverProblem(server('nvidia_module=550.127.05\nsecure_boot=on'))).toMatch(/module \(550\.127\.05\) isn't loaded, and Secure Boot is on/);
        expect(gpuDriverProblem(server('nvidia_module=550.127.05'))).toMatch(/module \(550\.127\.05\) isn't loaded\. Load it with sudo modprobe nvidia/);
    });

    it('asks for the driver before the toolkit, and stays quiet once the module is loaded', () => {
        const noToolkit = { ...server('nvidia_module=none'), nvidiaToolkit: false };
        expect(gpuNeedsToolkit(noToolkit)).toBe(false);
        expect(gpuDriverProblem(noToolkit)).not.toBeNull();
        expect(gpuDriverProblem(parseRemoteCheck('nvidia_kmod=yes\nnvidia_pci=nvidia\nnvidia_smi=ok\ngpu=NVIDIA H100 80GB HBM3, 81559'))).toBeNull();
        expect(gpuDriverProblem(parseRemoteCheck('nvidia_smi=missing'))).toBeNull();
    });

    it('only probes the module, nouveau and Secure Boot when the module is not loaded, without root', () => {
        const script = buildCheckScript(8080);
        expect(script).toMatch(/if \[ -r \/proc\/driver\/nvidia\/version \]; then\n {2}echo "nvidia_kmod=yes"\nelse\n/);
        expect(script).toContain('-F filename nvidia');
        expect(script).toContain('/sys/firmware/efi/efivars/SecureBoot-');
        expect(script).not.toMatch(/\b(sudo|modprobe|insmod)\b/);
    });
});

describe('waiting for Tabby to start on the server', () => {
    const wait = (state: string, health: string, log: string) => parseWaitOutput(`state=${state}\nhealth=${health}\n${WAIT_LOG_MARKER}\n${log}`);

    it('asks the server, read-only, for the container state, health and log', () => {
        const script = buildWaitScript(8080, 30);
        expect(script).toContain("docker inspect -f '{{.State.Status}} {{.State.ExitCode}} {{.State.OOMKilled}} {{.RestartCount}}' tabby");
        expect(script).toContain('http://127.0.0.1:8080/v1/health');
        expect(script).toContain('docker logs --tail 30 tabby 2>&1');
        expect(script).not.toMatch(/\b(sudo|docker (run|rm|start|stop|restart))\b/);
    });

    it('parses the state, health and log, splitting progress bars', () => {
        expect(wait('running 0 false 0', '000', '2024-12-04 INFO tabby::serve\r 10% |███   | 100MB/1GB\r 20% |████  | 200MB/1GB\n')).toEqual({
            status: 'running', exitCode: 0, oomKilled: false, restarts: 0, health: 0,
            log: ['2024-12-04 INFO tabby::serve', '10% |███   | 100MB/1GB', '20% |████  | 200MB/1GB'],
        });
        expect(wait('', 'nocurl', '').status).toBe('');
        expect(wait('', 'nocurl', '').health).toBeNull();
        expect(wait('restarting 1 false 3', '000', '').restarts).toBe(3);
    });

    it('keeps waiting while the container runs or is being created', () => {
        expect(tabbyContainerDown(wait('running 0 false 0', '000', ''), 0)).toBe(false);
        expect(tabbyContainerDown(wait('created 0 false 0', '000', ''), 0)).toBe(false);
        // A container restarted earlier (e.g. a reused one) isn't a new crash.
        expect(tabbyContainerDown(wait('running 0 false 2', '000', ''), 2)).toBe(false);
    });

    it('stops at once when the container is gone, exited, restarting, or crashed since the wait began', () => {
        expect(tabbyContainerDown(wait('', '000', ''), 0)).toBe(true);
        expect(tabbyContainerDown(wait('exited 1 false 0', '000', ''), 0)).toBe(true);
        expect(tabbyContainerDown(wait('restarting 1 false 4', '000', ''), 0)).toBe(true);
        expect(tabbyContainerDown(wait('running 0 false 1', '000', ''), 0)).toBe(true);
    });

    it('explains why it stopped', () => {
        expect(explainTabbyExit(wait('', '000', ''))).toMatch(/no longer on the server/);
        const offline = 'ERROR tabby_download: Failed to fetch model registry: error sending request for url (https://raw.githubusercontent.com/TabbyML/registry-tabby/main/models.json)';
        expect(explainTabbyExit(wait('restarting 1 false 3', '000', offline))).toMatch(/^The AI server keeps crashing \(exit code 1; Docker restarted it 3 times\)\. It couldn't download its models.*-e HTTPS_PROXY=/);
        expect(explainTabbyExit(wait('exited 137 true 0', '000', ''))).toMatch(/^The AI server stopped \(exit code 137\)\. It was killed.*out of memory/);
        expect(explainTabbyExit(wait('exited 132 false 0', '000', ''))).toMatch(/AVX2/);
        expect(explainTabbyExit(wait('exited 1 false 0', '000', 'No space left on device (os error 28)'))).toMatch(/disk space/);
        // Tabby's own model server refusing connections while it starts isn't a network problem.
        expect(explainTabbyExit(wait('exited 1 false 0', '000', 'WARN llama-server: connection refused (os error 111)'))).toBe('The AI server stopped (exit code 1). Its latest output is above.');
    });
});

describe('review fixes: shell, Docker service, ports, GPU', () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { execFileSync } = require('child_process');

    it('runs scripts under sh whatever the login shell, quoting intact', () => {
        const script = `printf '%s|' 'it'"'"'s' "two words"; for f in /definitely/not/here/*; do :; done; echo ok`;
        expect(viaSh(script)).toMatch(/^sh -c '/);
        // As the user's login shell would run it (zsh aborts on an unmatched glob unless under sh).
        const shell = require('fs').existsSync('/bin/zsh') ? '/bin/zsh' : '/bin/sh';
        expect(execFileSync(shell, ['-c', viaSh(script)], { encoding: 'utf8' })).toBe("it's|two words|ok\n");
    });

    it('tells a stopped Docker service from a permission problem', () => {
        const stopped = parseRemoteCheck('docker=stopped');
        expect(stopped.docker).toBe('stopped');
        expect(blockerFor(stopped)).toEqual({ message: expect.stringMatching(/service isn't running/), fix: 'sudo systemctl enable --now docker' });
        expect(buildCheckScript(8080)).toContain('case "$docker_err" in *"ermission denied"*) echo "docker=denied" ;; *) echo "docker=stopped" ;; esac');
    });

    it('reads the port an existing container publishes', () => {
        expect(parseRemoteCheck('docker=ok\ncontainer=Up 2 hours\ncontainer_port=9090').containerPort).toBe(9090);
        expect(parseRemoteCheck('docker=ok').containerPort).toBe(0);
    });

    it('explains a loaded driver whose nvidia-smi fails, and keeps GPU selectable with snap/rootless Docker', () => {
        const mismatch = parseRemoteCheck('nvidia_kmod=yes\nnvidia_smi=failed\nnvidia_pci=nvidia\nnvidia_toolkit=yes');
        expect(gpuDriverProblem(mismatch)).toMatch(/version mismatch.*reboot/);
        const snap = parseRemoteCheck('nvidia_kmod=yes\nnvidia_smi=ok\ngpu=NVIDIA L4, 23034\nnvidia_toolkit=yes\ndocker_snap=yes');
        expect(gpuProblem(snap)).toMatch(/snap package/);
        expect(gpuSelectable(snap)).toBe(true);
        expect(recommendTabbyPlan(snap).device).toBe('cpu');
        expect(gpuSelectable(mismatch)).toBe(false);
    });
});

describe('what answers on the port: Tabby, or another service', () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const http = require('http');
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { execFile } = require('child_process');

    /** Serve `routes` (path → [status, body]; others 404), run the probe lines under sh, parse them. */
    async function probe(routes: Record<string, [number, string]>) {
        const server = http.createServer((req: any, res: any) => {
            const [status, body] = routes[req.url] ?? [404, 'not found'];
            res.writeHead(status, { 'content-type': 'text/plain' });
            res.end(body);
        });
        await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
        try {
            const script = buildHealthProbeLines(server.address().port).join('\n');
            const output: string = await new Promise((resolve, reject) => {
                execFile('/bin/sh', ['-c', script], { encoding: 'utf8' }, (error: Error | null, stdout: string) => error ? reject(error) : resolve(stdout));
            });
            return parseRemoteCheck(output);
        } finally {
            server.close();
        }
    }

    const openapi = (title: string) => JSON.stringify({ openapi: '3.1.0', info: { title, version: '0.32.0' } });

    it('a 401 from Tabby (admin account set up): running', async () => {
        const check = await probe({ '/v1/health': [401, ''], '/api-docs/openapi.json': [200, openapi('Tabby Server')], '/': [200, '<title>Tabby</title>'] });
        expect(check).toEqual(expect.objectContaining({ health: 401, identity: 'tabby' }));
        expect(isRemoteTabbyRunning(check)).toBe(true);
        expect(portTakenByOtherService(check)).toBe(false);
    });

    it('a 401 from another service: not Tabby, and its port is taken', async () => {
        const check = await probe({ '/v1/health': [401, 'Unauthorized'], '/': [200, '<html><head><title>Grafana</title></head></html>'] });
        expect(check).toEqual(expect.objectContaining({ health: 401, identity: 'other' }));
        expect(isRemoteTabbyRunning(check)).toBe(false);
        expect(portTakenByOtherService(check)).toBe(true);
        const plan = recommendTabbyPlan(check, 8080);
        expect(checkWarnings(check, plan)).toContainEqual(expect.stringMatching(/Something other than the AI server answers on the server's port 8080 \(HTTP 401\)/));
    });

    it('a sign-in in front of everything: can\'t tell, so a 401 still counts as Tabby', async () => {
        const check = await probe({ '/v1/health': [401, ''], '/api-docs/openapi.json': [401, ''], '/': [401, ''] });
        expect(check.identity).toBe('unknown');
        expect(isRemoteTabbyRunning(check)).toBe(true);
    });

    it('a 200 /v1/health from another service isn\'t Tabby either', async () => {
        const check = await probe({ '/v1/health': [200, '{"status":"ok"}'], '/': [200, '<title>Other</title>'] });
        expect(check.identity).toBe('other');
        expect(isRemoteTabbyRunning(check)).toBe(false);
    });

    it('nothing listening: no identity probes, nothing taken', async () => {
        const check = parseRemoteCheck('docker=ok\nhealth=000');
        expect(check).toEqual(expect.objectContaining({ health: 0, identity: 'unknown' }));
        expect(portTakenByOtherService(check)).toBe(false);
    });

    it('an existing tabby container answering is never reported as another service', () => {
        const check = parseRemoteCheck('docker=ok\ncontainer=Up 2 minutes\nhealth=503');
        expect(portTakenByOtherService(check)).toBe(false);
    });
});

describe('replacing an earlier Tabby forward', () => {
    const forward = (port: number, targetPort: number, description = TABBY_FORWARD_DESCRIPTION) => ({ type: 'Local', port, targetPort, description });

    it('replaces one holding the same local port, or leading to a port Tabby has left', () => {
        // Tabby's container now publishes 9090; the old forward took 18080 to 8080.
        expect(isStaleTabbyForward(forward(18080, 8080), 18080, 9090)).toBe(true);
        expect(isStaleTabbyForward(forward(18081, 8080), 18080, 9090)).toBe(true);
    });

    it('replaces one an earlier version labelled "Tabby (remote)" the same way', () => {
        expect(TABBY_FORWARD_DESCRIPTION).toBe('Self-hosted AI (remote)');
        expect(isStaleTabbyForward(forward(18080, 8080, 'Tabby (remote)'), 18080, 9090)).toBe(true);
        expect(isStaleTabbyForward(forward(18080, 8080, 'Tabby (remote)'), 18080, 8080)).toBe(false);
    });

    it('keeps the current one, one on another local port to the same server port, and other forwards', () => {
        expect(isStaleTabbyForward(forward(18080, 8080), 18080, 8080)).toBe(false);
        expect(isStaleTabbyForward(forward(18081, 8080), 18080, 8080)).toBe(false);
        expect(isStaleTabbyForward(forward(18080, 5432, 'Postgres'), 18080, 8080)).toBe(false);
        expect(isStaleTabbyForward({ ...forward(18080, 9090), type: 'Remote' }, 18080, 8080)).toBe(false);
    });
});
