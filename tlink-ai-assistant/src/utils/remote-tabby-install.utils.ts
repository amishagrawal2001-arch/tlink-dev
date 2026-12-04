/**
 * Install Tabby on a remote Linux server over an existing SSH session.
 *
 * Pure helpers: the read-only check script and its parser, model
 * recommendations from the server's GPU, the `docker run` command, and
 * plain-English explanations of the usual Docker failures. The component
 * (RemoteTabbyInstallComponent) runs these over an SSH exec channel.
 *
 * Tabby is published on the server's loopback only (-p 127.0.0.1:…), so it
 * is never exposed on the network; Tlink reaches it through an SSH local
 * port forward. That also keeps the admin sign-up (open until the first
 * account exists) private.
 */

export const EXIT_MARKER = '__TLINK_EXIT__';

export const REMOTE_COMPLETION_MODELS = [
    'StarCoder-1B', 'StarCoder-3B', 'StarCoder-7B',
    'Qwen2.5-Coder-1.5B', 'Qwen2.5-Coder-3B', 'Qwen2.5-Coder-7B', 'Qwen2.5-Coder-14B',
];

export const REMOTE_CHAT_MODELS = [
    'Qwen2-1.5B-Instruct', 'Qwen2.5-Coder-1.5B-Instruct', 'Qwen2.5-Coder-7B-Instruct',
    'Qwen2.5-Coder-14B-Instruct', 'Qwen2.5-Coder-32B-Instruct', 'Qwen3-8B', 'Qwen3-14B',
];

export interface RemoteGpu {
    name: string;
    memoryMiB: number;
}

export interface RemoteTabbyCheck {
    os: string;
    /** PRETTY_NAME from /etc/os-release, e.g. "Ubuntu 22.04.4 LTS". */
    distro: string;
    /** ID and ID_LIKE from /etc/os-release, e.g. "ubuntu debian". */
    distroId: string;
    /** NVIDIA Container Toolkit present (what Docker's --gpus needs). */
    nvidiaToolkit: boolean;
    /** The NVIDIA kernel module is loaded (/proc/driver/nvidia/version). */
    nvidiaKernelModule: boolean;
    /** Docker comes from a snap (its confinement hides the host's NVIDIA driver). */
    dockerSnap: boolean;
    /** Docker runs rootless (GPU access needs extra setup). */
    dockerRootless: boolean;
    /** Total RAM in MiB (0 = unknown). */
    memoryMiB: number;
    /** Free space in the user's home folder in MiB (0 = unknown). */
    diskFreeMiB: number;
    docker: 'ok' | 'missing' | 'denied';
    dockerVersion: string;
    gpus: RemoteGpu[];
    /** `docker ps -a` status of a container named "tabby", or '' when none. */
    container: string;
    /** HTTP status of Tabby's /v1/health on the server (0 = nothing answered or no curl). */
    health: number;
}

export type TabbyDevice = 'cuda' | 'cpu';

export interface RemoteTabbyPlan {
    completionModel: string;
    chatModel: string;
    device: TabbyDevice;
    remotePort: number;
}

/** Run `command` and print its exit status after a marker (exec channels don't report it). */
export function withExitMarker(command: string): string {
    return `${command}\necho "${EXIT_MARKER}:$?"`;
}

/** Output with the marker removed, and the exit code it carried (null if the command never got there). */
export function parseExecOutput(raw: string): { output: string; code: number | null } {
    const match = raw.match(new RegExp(`(?:\\r?\\n)?${EXIT_MARKER}:(\\d+)\\s*$`));
    if (!match) {
        return { output: raw.trimEnd(), code: null };
    }
    return { output: raw.slice(0, match.index).trimEnd(), code: Number(match[1]) };
}

/** Read-only probe of the server; one `key=value` per line. */
export function buildCheckScript(remotePort: number): string {
    const port = Math.floor(remotePort);
    return [
        'echo "os=$(uname -sm 2>/dev/null)"',
        'echo "distro=$( (. /etc/os-release 2>/dev/null && echo "$PRETTY_NAME") )"',
        'echo "distro_id=$( (. /etc/os-release 2>/dev/null && echo "$ID $ID_LIKE") )"',
        'echo "mem_mb=$(awk \'/^MemTotal:/ {printf "%d", $2/1024}\' /proc/meminfo 2>/dev/null)"',
        'echo "disk_free_mb=$(df -Pm "$HOME" 2>/dev/null | awk \'NR==2 {print $4}\')"',
        'if command -v docker >/dev/null 2>&1; then',
        '  echo "docker_version=$(docker --version 2>/dev/null)"',
        '  if docker info >/dev/null 2>&1; then',
        '    echo "docker=ok"',
        '    docker info --format \'{{json .SecurityOptions}}\' 2>/dev/null | grep -q rootless && echo "docker_rootless=yes"',
        '    echo "container=$(docker ps -a --filter name=^/tabby$ --format \'{{.Status}}\' 2>/dev/null | head -n 1)"',
        '  else',
        '    echo "docker=denied"',
        '  fi',
        'else',
        '  echo "docker=missing"',
        'fi',
        'if command -v nvidia-smi >/dev/null 2>&1; then',
        '  nvidia-smi --query-gpu=name,memory.total --format=csv,noheader,nounits 2>/dev/null | sed "s/^/gpu=/"',
        'fi',
        // Docker's --gpus runs nvidia-container-runtime-hook; without it:
        // "could not select device driver with capabilities: [[gpu]]".
        'if command -v nvidia-container-runtime-hook >/dev/null 2>&1 || command -v nvidia-ctk >/dev/null 2>&1; then echo "nvidia_toolkit=yes"; else echo "nvidia_toolkit=no"; fi',
        '[ -r /proc/driver/nvidia/version ] && echo "nvidia_kmod=yes"',
        'command -v snap >/dev/null 2>&1 && snap list docker >/dev/null 2>&1 && echo "docker_snap=yes"',
        `echo "health=$(curl -s -o /dev/null -m 3 -w '%{http_code}' http://127.0.0.1:${port}/v1/health 2>/dev/null)"`,
    ].join('\n');
}

export function parseRemoteCheck(output: string): RemoteTabbyCheck {
    const check: RemoteTabbyCheck = {
        os: '', distro: '', distroId: '', nvidiaToolkit: false, nvidiaKernelModule: false, dockerSnap: false, dockerRootless: false,
        memoryMiB: 0, diskFreeMiB: 0, docker: 'missing', dockerVersion: '', gpus: [], container: '', health: 0,
    };
    const number = (value: string) => /^\d+$/.test(value) ? Number(value) : 0;
    for (const line of output.split(/\r?\n/)) {
        const eq = line.indexOf('=');
        if (eq <= 0) {
            continue;
        }
        const key = line.slice(0, eq).trim();
        const value = line.slice(eq + 1).trim();
        switch (key) {
            case 'os': check.os = value; break;
            case 'distro': check.distro = value; break;
            case 'distro_id': check.distroId = value.toLowerCase(); break;
            case 'nvidia_toolkit': check.nvidiaToolkit = value === 'yes'; break;
            case 'nvidia_kmod': check.nvidiaKernelModule = value === 'yes'; break;
            case 'docker_snap': check.dockerSnap = value === 'yes'; break;
            case 'docker_rootless': check.dockerRootless = value === 'yes'; break;
            case 'mem_mb': check.memoryMiB = number(value); break;
            case 'disk_free_mb': check.diskFreeMiB = number(value); break;
            case 'docker_version': check.dockerVersion = value; break;
            case 'docker': check.docker = value === 'ok' || value === 'denied' ? value : 'missing'; break;
            case 'container': check.container = value; break;
            case 'health': check.health = number(value); break;
            case 'gpu': {
                const [name, memory] = value.split(',').map(part => part.trim());
                if (name) {
                    check.gpus.push({ name, memoryMiB: Number(memory) || 0 });
                }
                break;
            }
            default:
                break;
        }
    }
    return check;
}

/** Tabby already answers on the server (200, or 401 once an admin account exists). */
export function isRemoteTabbyRunning(check: RemoteTabbyCheck): boolean {
    return check.health === 200 || check.health === 401;
}

/**
 * The "tabby" container: running ("Up …"), created but never started (a
 * `docker run` whose start failed, e.g. no GPU support), or exited.
 */
export function containerState(check: RemoteTabbyCheck): 'none' | 'running' | 'created' | 'exited' {
    if (!check.container) { return 'none'; }
    if (/^Up\b/i.test(check.container)) { return 'running'; }
    if (/^Created\b/i.test(check.container)) { return 'created'; }
    return 'exited';
}

/** A stopped container named "tabby" that `docker start` can bring back. */
export function hasStoppedContainer(check: RemoteTabbyCheck): boolean {
    return containerState(check) === 'exited';
}

/** An NVIDIA GPU is there, but Docker can't use it yet. */
export function gpuNeedsToolkit(check: RemoteTabbyCheck): boolean {
    return check.gpus.length > 0 && !check.nvidiaToolkit;
}

/**
 * Why Docker can't use the server's GPU even with the toolkit, or null.
 * These show up as "nvml error: driver not loaded" from NVIDIA's hook.
 */
export function gpuProblem(check: RemoteTabbyCheck): string | null {
    if (!check.gpus.length || !check.nvidiaToolkit) {
        return null;
    }
    if (check.dockerSnap) {
        return 'Docker on this server is the snap package, whose sandbox hides the host\'s NVIDIA driver from containers. To use the GPU, install Docker from Docker\'s own repository (docs.docker.com/engine/install) instead of the snap, then Check again.';
    }
    if (check.dockerRootless) {
        return 'Docker runs rootless here, which needs extra NVIDIA setup (no-cgroups mode, see NVIDIA\'s Container Toolkit docs) before containers can use the GPU.';
    }
    if (!check.nvidiaKernelModule) {
        return 'The NVIDIA kernel module isn\'t loaded (no /proc/driver/nvidia/version). This usually follows a driver or kernel update: reboot the server, then Check again.';
    }
    return null;
}

/** Docker can hand the GPU to a container: GPU, toolkit, and none of the known problems. */
export function gpuUsable(check: RemoteTabbyCheck): boolean {
    return check.gpus.length > 0 && check.nvidiaToolkit && !gpuProblem(check);
}

/**
 * Commands that install the NVIDIA Container Toolkit (NVIDIA's documented
 * steps) for the server's distribution, or null when it isn't recognised.
 * They end by restarting Docker, which briefly restarts its other containers.
 *
 * The package refresh is limited to NVIDIA's repository (apt) or skips
 * repositories that fail (dnf/yum): an unrelated broken repository on the
 * server (seen: a Mellanox OFED repo with a missing signing key) otherwise
 * fails the refresh and stops the whole chain before the install.
 */
export function toolkitInstallCommand(check: RemoteTabbyCheck): string | null {
    const ids = check.distroId.split(/\s+/);
    if (ids.some(id => id === 'ubuntu' || id === 'debian')) {
        return [
            'curl -fsSL https://nvidia.github.io/libnvidia-container/gpgkey | sudo gpg --dearmor --yes -o /usr/share/keyrings/nvidia-container-toolkit-keyring.gpg',
            'curl -s -L https://nvidia.github.io/libnvidia-container/stable/deb/nvidia-container-toolkit.list | sed \'s#deb https://#deb [signed-by=/usr/share/keyrings/nvidia-container-toolkit-keyring.gpg] https://#g\' | sudo tee /etc/apt/sources.list.d/nvidia-container-toolkit.list > /dev/null',
            'sudo apt-get update -o Dir::Etc::sourcelist=sources.list.d/nvidia-container-toolkit.list -o Dir::Etc::sourceparts=- -o APT::Get::List-Cleanup=0',
            'sudo apt-get install -y nvidia-container-toolkit',
            'sudo nvidia-ctk runtime configure --runtime=docker',
            'sudo systemctl restart docker',
        ].join(' && ');
    }
    if (ids.some(id => ['rhel', 'centos', 'fedora', 'rocky', 'almalinux', 'amzn', 'ol'].includes(id))) {
        return [
            'curl -s -L https://nvidia.github.io/libnvidia-container/stable/rpm/nvidia-container-toolkit.repo | sudo tee /etc/yum.repos.d/nvidia-container-toolkit.repo > /dev/null',
            'sudo $(command -v dnf || command -v yum) install -y --setopt=skip_if_unavailable=True nvidia-container-toolkit',
            'sudo nvidia-ctk runtime configure --runtime=docker',
            'sudo systemctl restart docker',
        ].join(' && ');
    }
    return null;
}

/**
 * Models that fit the server: 7B with ≥ 12 GB of GPU memory, 1.5B with a
 * smaller GPU, and the smallest pair on CPU (slow either way).
 */
export function recommendTabbyPlan(check: RemoteTabbyCheck, remotePort = 8080): RemoteTabbyPlan {
    const memory = Math.max(0, ...check.gpus.map(gpu => gpu.memoryMiB));
    // No GPU, or one Docker can't use yet (toolkit missing, snap Docker, driver not loaded…).
    if (!gpuUsable(check)) {
        return { completionModel: 'StarCoder-1B', chatModel: 'Qwen2-1.5B-Instruct', device: 'cpu', remotePort };
    }
    if (memory >= 12_000) {
        return { completionModel: 'Qwen2.5-Coder-7B', chatModel: 'Qwen2.5-Coder-7B-Instruct', device: 'cuda', remotePort };
    }
    return { completionModel: 'Qwen2.5-Coder-1.5B', chatModel: 'Qwen2.5-Coder-1.5B-Instruct', device: 'cuda', remotePort };
}

const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/;

/** True when a docker run failure is about the GPU (the CPU plan avoids it). */
export function isGpuFailure(output: string): boolean {
    return /nvml error|driver not loaded|could not select device driver|nvidia-container-cli|invalid runtime name: nvidia|prestart hook/i.test(output);
}

/**
 * The install command; throws on model names that aren't plain ids (they go
 * into a shell). With `replace`, an existing stopped "tabby" container is
 * removed first (`docker rm` refuses a running one).
 */
export function buildDockerRunCommand(plan: RemoteTabbyPlan, replace = false): string {
    if (!MODEL_ID.test(plan.completionModel) || !MODEL_ID.test(plan.chatModel)) {
        throw new Error('Model names may only contain letters, digits, ".", "_" and "-".');
    }
    const port = Math.floor(plan.remotePort);
    if (!Number.isFinite(port) || port < 1 || port > 65535) {
        throw new Error('The server port must be between 1 and 65535.');
    }
    const gpu = plan.device === 'cuda';
    return (replace ? 'docker rm tabby && ' : '') + [
        'docker run -d --name tabby --restart unless-stopped',
        gpu ? '--gpus all' : '',
        `-p 127.0.0.1:${port}:8080`,
        '-v "$HOME/.tabby:/data"',
        'tabbyml/tabby serve',
        `--model ${plan.completionModel}`,
        `--chat-model ${plan.chatModel}`,
        gpu ? '--device cuda' : '',
    ].filter(Boolean).join(' ');
}

const NETWORK_OS = /\b(junos|evo|eos|arista|nx-?os|ios-?xr|cumulus|sonic|wind river|vyos|pan-?os|fortios)\b/i;

/**
 * Reasons this server may be the wrong place for Tabby (shown, not
 * enforced): a network device, too little RAM, too little disk.
 */
export function checkWarnings(check: RemoteTabbyCheck, plan: RemoteTabbyPlan | null): string[] {
    const warnings: string[] = [];
    if (NETWORK_OS.test(check.distro) || NETWORK_OS.test(check.os)) {
        warnings.push(`This looks like a network device (${check.distro || check.os}). Install Tabby on a general-purpose Linux server instead.`);
    }
    const large = !!plan && /-(7|14|32)B\b/.test(`${plan.completionModel} ${plan.chatModel}`);
    const neededMiB = large ? 16_384 : 8_192;
    if (check.memoryMiB > 0 && check.memoryMiB < neededMiB) {
        warnings.push(`The server has ${(check.memoryMiB / 1024).toFixed(0)} GB of RAM; these models need about ${neededMiB / 1024} GB or more.`);
    }
    if (check.diskFreeMiB > 0 && check.diskFreeMiB < 20_480) {
        warnings.push(`Only ${(check.diskFreeMiB / 1024).toFixed(0)} GB is free in your home folder on the server; the image and models need about 20 GB.`);
    }
    return warnings;
}

/** What the user should run themselves (in their SSH tab) to fix a blocker, if anything. */
export function blockerFor(check: RemoteTabbyCheck): { message: string; fix: string } | null {
    if (check.docker === 'missing') {
        return {
            message: 'Docker is not installed on this server.',
            fix: 'curl -fsSL https://get.docker.com | sudo sh',
        };
    }
    if (check.docker === 'denied') {
        return {
            message: 'Your user can\'t run Docker without sudo. Add it to the docker group, then reconnect the SSH session.',
            fix: 'sudo usermod -aG docker $USER',
        };
    }
    return null;
}

/** A clearer reason for a failed `docker run` / `docker start`. */
export function explainDockerFailure(output: string): string {
    if (/nvml error: driver\/library version mismatch|driver\/library version mismatch/i.test(output)) {
        return 'The NVIDIA driver was updated but the old one is still loaded (driver/library version mismatch). Reboot the server, then Check again, or install with CPU.';
    }
    if (/nvml error: driver not loaded|driver not loaded/i.test(output)) {
        return 'Docker\'s NVIDIA hook couldn\'t reach the GPU driver ("driver not loaded"). The check below names the cause when it can (snap Docker, rootless Docker, or a driver that needs a reboot). This plan now uses the CPU; switch back to GPU after fixing it.';
    }
    if (/could not select device driver|unknown or invalid runtime name: nvidia/i.test(output)) {
        return 'Docker can\'t use the GPU: install the NVIDIA Container Toolkit on the server (docs.nvidia.com/datacenter/cloud-native/container-toolkit), or install with CPU instead.';
    }
    if (/nvidia-container-cli|prestart hook/i.test(output)) {
        return 'NVIDIA\'s container hook failed while starting Tabby on the GPU (see the log). Install with CPU, or fix the GPU setup on the server and Check again.';
    }
    if (/port is already allocated|address already in use/i.test(output)) {
        return 'That port is already in use on the server. Pick another server port.';
    }
    if (/container name "\/tabby" is already in use|Conflict\. The container name/i.test(output)) {
        return 'A container named "tabby" already exists. Check the server again to start or reuse it.';
    }
    if (/permission denied.*docker\.sock/i.test(output)) {
        return 'Your user can\'t run Docker without sudo. Add it to the docker group and reconnect.';
    }
    if (/no space left on device/i.test(output)) {
        return 'The server ran out of disk space (the image and models need several GB).';
    }
    const lastLine = output.trim().split(/\r?\n/).filter(Boolean).pop();
    return lastLine ? `Docker failed: ${lastLine}` : 'Docker failed without output.';
}
