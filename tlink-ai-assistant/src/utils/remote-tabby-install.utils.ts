/**
 * Install Tabby on a remote Linux server over an existing SSH session.
 *
 * Pure helpers: the read-only check script and its parser, model
 * recommendations from the server's GPU, the `docker run` command, and
 * plain-English explanations of the usual Docker failures. The component
 * (RemoteTabbyInstallComponent) runs these over an SSH exec channel.
 *
 * Tabby is published on the server's loopback only (-p 127.0.0.1:…), so it
 * is never exposed on the network; NexTerm reaches it through an SSH local
 * port forward. That also keeps the admin sign-up (open until the first
 * account exists) private.
 */

import { classifyTabbyIdentity, TABBY_IDENTITY_PATHS, TabbyIdentity, TabbyIdentityProbe } from './tabby-health.utils';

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
    /**
     * Driver each NVIDIA GPU on the PCI bus is bound to ('nvidia', 'nouveau',
     * 'vfio-pci', '' for none). Finds the GPU even when nvidia-smi can't.
     */
    nvidiaPciDrivers: string[];
    /** nvidia-smi listed the GPUs ('ok'), failed (no driver loaded), or isn't installed. */
    nvidiaSmi: 'ok' | 'failed' | 'missing';
    /** Running kernel (`uname -r`). */
    kernel: string;
    /**
     * Only looked up while the module isn't loaded: an NVIDIA module exists
     * for the running kernel (null = not looked up), and its version.
     */
    nvidiaModuleOnDisk: boolean | null;
    nvidiaModuleVersion: string;
    /** The open-source nouveau driver is loaded (it blocks NVIDIA's). */
    nouveau: boolean;
    /** UEFI Secure Boot is on (unsigned kernel modules are refused). */
    secureBoot: boolean;
    /** Docker comes from a snap (its confinement hides the host's NVIDIA driver). */
    dockerSnap: boolean;
    /** Docker runs rootless (GPU access needs extra setup). */
    dockerRootless: boolean;
    /** Total RAM in MiB (0 = unknown). */
    memoryMiB: number;
    /** Free space in the user's home folder in MiB (0 = unknown). */
    diskFreeMiB: number;
    /** 'stopped': installed, but the Docker service isn't running. */
    docker: 'ok' | 'missing' | 'denied' | 'stopped';
    /** The host port an existing "tabby" container publishes (0 = none / no container). */
    containerPort: number;
    dockerVersion: string;
    gpus: RemoteGpu[];
    /** `docker ps -a` status of a container named "tabby", or '' when none. */
    container: string;
    /** HTTP status of Tabby's /v1/health on the server (0 = nothing answered or no curl). */
    health: number;
    /** Whether what answers there names itself Tabby (asked only when /v1/health answers 200, 401 or 403). */
    identity: TabbyIdentity;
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
        'echo "kernel=$(uname -r 2>/dev/null)"',
        'echo "mem_mb=$(awk \'/^MemTotal:/ {printf "%d", $2/1024}\' /proc/meminfo 2>/dev/null)"',
        'echo "disk_free_mb=$(df -Pm "$HOME" 2>/dev/null | awk \'NR==2 {print $4}\')"',
        'if command -v docker >/dev/null 2>&1; then',
        '  echo "docker_version=$(docker --version 2>/dev/null)"',
        // docker info's error tells "no permission" from "service not running".
        '  if docker_err=$(docker info 2>&1 >/dev/null); then',
        '    echo "docker=ok"',
        '    docker info --format \'{{json .SecurityOptions}}\' 2>/dev/null | grep -q rootless && echo "docker_rootless=yes"',
        '    echo "container=$(docker ps -a --filter \'name=^/tabby$\' --format \'{{.Status}}\' 2>/dev/null | head -n 1)"',
        // The port an existing container publishes; health is checked there.
        '    tabby_port=$(docker port tabby 8080/tcp 2>/dev/null | head -n 1 | sed "s/.*://")',
        '    [ -n "$tabby_port" ] && echo "container_port=$tabby_port"',
        '  else',
        '    case "$docker_err" in *"ermission denied"*) echo "docker=denied" ;; *) echo "docker=stopped" ;; esac',
        '  fi',
        'else',
        '  echo "docker=missing"',
        'fi',
        // Without a loaded driver nvidia-smi fails and prints its error on
        // stdout, so only its successful output becomes gpu= lines.
        'if command -v nvidia-smi >/dev/null 2>&1; then',
        '  if smi=$(nvidia-smi --query-gpu=name,memory.total --format=csv,noheader,nounits 2>/dev/null); then',
        '    echo "nvidia_smi=ok"; echo "$smi" | sed "s/^/gpu=/"',
        '  else',
        '    echo "nvidia_smi=failed"',
        '  fi',
        'else',
        '  echo "nvidia_smi=missing"',
        'fi',
        // NVIDIA VGA / 3D controllers on the PCI bus (not NVSwitches), and the
        // driver each is bound to: finds the GPU even with no driver loaded.
        'for d in /sys/bus/pci/devices/*; do',
        '  [ "$(cat "$d/vendor" 2>/dev/null)" = 0x10de ] || continue',
        '  case "$(cat "$d/class" 2>/dev/null)" in 0x0300*|0x0302*) ;; *) continue ;; esac',
        '  drv=$(readlink "$d/driver" 2>/dev/null); echo "nvidia_pci=${drv##*/}"',
        'done',
        // Docker's --gpus runs nvidia-container-runtime-hook; without it:
        // "could not select device driver with capabilities: [[gpu]]".
        'if command -v nvidia-container-runtime-hook >/dev/null 2>&1 || command -v nvidia-ctk >/dev/null 2>&1; then echo "nvidia_toolkit=yes"; else echo "nvidia_toolkit=no"; fi',
        // When the module isn't loaded: is there one for this kernel, and is
        // nouveau or Secure Boot in its way? (All readable without root.)
        'if [ -r /proc/driver/nvidia/version ]; then',
        '  echo "nvidia_kmod=yes"',
        'else',
        '  m=$(command -v modinfo || echo /sbin/modinfo)',
        '  if "$m" -F filename nvidia >/dev/null 2>&1; then echo "nvidia_module=$("$m" -F version nvidia 2>/dev/null | head -n 1)"; else echo "nvidia_module=none"; fi',
        '  [ -d /sys/module/nouveau ] && echo "nouveau=yes"',
        '  f=$(ls /sys/firmware/efi/efivars/SecureBoot-* 2>/dev/null | head -n 1)',
        '  [ -n "$f" ] && [ "$(od -An -t u1 -j 4 -N 1 "$f" 2>/dev/null | tr -d " ")" = 1 ] && echo "secure_boot=on"',
        'fi',
        'command -v snap >/dev/null 2>&1 && snap list docker >/dev/null 2>&1 && echo "docker_snap=yes"',
        ...buildHealthProbeLines(port),
    ].join('\n');
}

/**
 * The check script's last part: /v1/health on the existing container's port
 * ($tabby_port), else `port`, and whether what answers is Tabby.
 */
export function buildHealthProbeLines(port: number): string[] {
    const url = (path: string) => `"http://127.0.0.1:$p${path}"`;
    // --noproxy: a proxy set for the server (http_proxy) must not answer for 127.0.0.1.
    const status = (path: string) => `$(curl --noproxy '*' -s -o /dev/null -m 3 -w '%{http_code}' ${url(path)} 2>/dev/null)`;
    const { api, page } = TABBY_IDENTITY_PATHS;
    return [
        `p=\${tabby_port:-${Math.floor(port)}}`,
        `health=${status('/v1/health')}`,
        'echo "health=$health"',
        // Another service can answer /v1/health too (a 401 is common). Tabby
        // names itself, without a token, in its API description and web page.
        'case "$health" in 200|401|403)',
        `  if curl --noproxy '*' -s -m 3 ${url(api)} 2>/dev/null | grep -qiE '"title" *: *"Tabby'; then echo "tabby_api=yes"; else echo "tabby_api=${status(api)}"; fi`,
        `  if curl --noproxy '*' -s -m 3 ${url(page)} 2>/dev/null | grep -qiE '<title> *Tabby'; then echo "tabby_page=yes"; else echo "tabby_page=${status(page)}"; fi`,
        '  ;;',
        'esac',
    ];
}

/**
 * A script as one `sh -c '…'` command. Exec channels run commands through
 * the user's login shell, which may be zsh (where an unmatched glob or
 * `extendedglob` aborts the script), fish or csh; the scripts are POSIX sh.
 */
export function viaSh(script: string): string {
    return `sh -c '${script.replace(/'/g, '\'\\\'\'')}'`
}

export function parseRemoteCheck(output: string): RemoteTabbyCheck {
    const check: RemoteTabbyCheck = {
        os: '', distro: '', distroId: '', nvidiaToolkit: false, nvidiaKernelModule: false, dockerSnap: false, dockerRootless: false,
        nvidiaPciDrivers: [], nvidiaSmi: 'missing', kernel: '', nvidiaModuleOnDisk: null, nvidiaModuleVersion: '', nouveau: false, secureBoot: false,
        memoryMiB: 0, diskFreeMiB: 0, docker: 'missing', dockerVersion: '', gpus: [], container: '', containerPort: 0, health: 0,
        identity: 'unknown',
    };
    const number = (value: string) => /^\d+$/.test(value) ? Number(value) : 0;
    const identityProbes: TabbyIdentityProbe[] = [];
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
            case 'nvidia_pci': check.nvidiaPciDrivers.push(value); break;
            case 'nvidia_smi': check.nvidiaSmi = value === 'ok' || value === 'failed' ? value : 'missing'; break;
            case 'kernel': check.kernel = value; break;
            case 'nvidia_module':
                check.nvidiaModuleOnDisk = value !== 'none';
                check.nvidiaModuleVersion = value === 'none' ? '' : value;
                break;
            case 'nouveau': check.nouveau = value === 'yes'; break;
            case 'secure_boot': check.secureBoot = value === 'on'; break;
            case 'docker_snap': check.dockerSnap = value === 'yes'; break;
            case 'docker_rootless': check.dockerRootless = value === 'yes'; break;
            case 'mem_mb': check.memoryMiB = number(value); break;
            case 'disk_free_mb': check.diskFreeMiB = number(value); break;
            case 'docker_version': check.dockerVersion = value; break;
            case 'docker': check.docker = value === 'ok' || value === 'denied' || value === 'stopped' ? value : 'missing'; break;
            case 'container_port': check.containerPort = number(value); break;
            case 'container': check.container = value; break;
            case 'health': check.health = number(value); break;
            case 'tabby_api':
            case 'tabby_page':
                identityProbes.push(value === 'yes' ? 'yes' : number(value));
                break;
            case 'gpu': {
                // "name, memory"; anything else is nvidia-smi's error text.
                const [name, memory] = value.split(',').map(part => part.trim());
                if (name && memory !== undefined) {
                    check.gpus.push({ name, memoryMiB: Number(memory) || 0 });
                }
                break;
            }
            default:
                break;
        }
    }
    check.identity = classifyTabbyIdentity(identityProbes);
    return check;
}

/**
 * Tabby already answers on the server (200, or 401 once an admin account
 * exists), unless the check found that what answers isn't Tabby.
 */
export function isRemoteTabbyRunning(check: Pick<RemoteTabbyCheck, 'health'> & Partial<Pick<RemoteTabbyCheck, 'identity'>>): boolean {
    return (check.health === 200 || check.health === 401) && check.identity !== 'other';
}

/**
 * Something other than Tabby answers on the port Tabby would use, so
 * `docker run` there would fail with "port is already allocated".
 */
export function portTakenByOtherService(check: RemoteTabbyCheck): boolean {
    return check.health > 0 && !isRemoteTabbyRunning(check) && containerState(check) === 'none';
}

/** The label on the SSH forward the installer adds (and the one it replaces). */
export const TABBY_FORWARD_DESCRIPTION = 'Self-hosted AI (remote)';

/** Labels earlier versions gave that forward: still recognised, so it is replaced too. */
export const LEGACY_TABBY_FORWARD_DESCRIPTIONS: readonly string[] = ['Tabby (remote)'];

/**
 * An earlier installer forward that the new one replaces: it holds
 * the same local port (the new forward couldn't listen there), or it leads
 * to a server port Tabby no longer uses. One on another local port to the
 * same server port still works, and the Tabby URL may use it, so it stays.
 */
export function isStaleTabbyForward(
    forward: { type?: unknown; port?: unknown; targetPort?: unknown; description?: unknown },
    localPort: number,
    remotePort: number,
): boolean {
    const description = String(forward.description ?? '');
    if (String(forward.type) !== 'Local'
        || (description !== TABBY_FORWARD_DESCRIPTION && !LEGACY_TABBY_FORWARD_DESCRIPTIONS.includes(description))) {
        return false;
    }
    const port = Number(forward.port);
    const targetPort = Number(forward.targetPort);
    if (port === localPort && targetPort === remotePort) {
        return false;
    }
    return port === localPort || targetPort !== remotePort;
}

/**
 * The "tabby" container: running ("Up …"), created but never started (a
 * `docker run` whose start failed, e.g. no GPU support), crash-looping
 * ("Restarting …": it exits and Docker's restart policy starts it again), or
 * exited.
 */
export function containerState(check: RemoteTabbyCheck): 'none' | 'running' | 'created' | 'restarting' | 'exited' {
    if (!check.container) { return 'none'; }
    if (/^Up\b/i.test(check.container)) { return 'running'; }
    if (/^Created\b/i.test(check.container)) { return 'created'; }
    if (/^Restarting\b/i.test(check.container)) { return 'restarting'; }
    return 'exited';
}

/** A stopped container named "tabby" that `docker start` can bring back. */
export function hasStoppedContainer(check: RemoteTabbyCheck): boolean {
    return containerState(check) === 'exited';
}

/** An NVIDIA GPU is on the server, whether or not its driver works. */
export function hasNvidiaGpu(check: RemoteTabbyCheck): boolean {
    return check.gpus.length > 0 || check.nvidiaPciDrivers.length > 0;
}

/**
 * Why the server's own NVIDIA driver isn't working, or null. Docker reports
 * this as "nvml error: driver not loaded", and no Docker setting fixes it.
 */
export function gpuDriverProblem(check: RemoteTabbyCheck): string | null {
    // nvidia-smi listing the GPUs means the driver works.
    if (check.gpus.length || !check.nvidiaPciDrivers.length) {
        return null;
    }
    if (check.nvidiaKernelModule) {
        // Loaded, yet nvidia-smi fails: typically a driver update with the old
        // module still loaded (driver/library version mismatch).
        return check.nvidiaSmi === 'failed'
            ? 'The NVIDIA kernel module is loaded, but nvidia-smi fails. This usually follows a driver update while the old module is still loaded (driver/library version mismatch): reboot the server, then Check again.'
            : null;
    }
    const bound = check.nvidiaPciDrivers;
    if (bound.length && bound.every(driver => driver === 'vfio-pci')) {
        return 'The NVIDIA GPU is bound to vfio-pci, which reserves it for virtual machines, so this server and its containers can\'t use it. Install the AI server inside the VM that has the GPU, or release it from vfio-pci, then Check again.';
    }
    if (check.nouveau || bound.includes('nouveau')) {
        return 'The open-source nouveau driver has the GPU, which keeps NVIDIA\'s driver from loading. Blacklist nouveau ("blacklist nouveau" in /etc/modprobe.d/blacklist-nouveau.conf), rebuild the initramfs (sudo update-initramfs -u, or sudo dracut --force), reboot, then Check again.';
    }
    const ubuntu = check.distroId.split(/\s+/).includes('ubuntu');
    if (check.nvidiaSmi === 'missing' && !check.nvidiaModuleOnDisk) {
        return `There's an NVIDIA GPU but no NVIDIA driver on this server. Install the driver (${ubuntu ? 'sudo ubuntu-drivers install --gpgpu, or ' : ''}the driver from NVIDIA's CUDA repository), reboot, then Check again.`;
    }
    const kernel = check.kernel ? ` ${check.kernel}` : '';
    if (check.nvidiaModuleOnDisk === false) {
        return `The NVIDIA driver is installed, but there's no NVIDIA kernel module for the running kernel${kernel}. Usually the kernel was updated and the driver wasn't rebuilt for it. Reinstall the driver for this kernel (${ubuntu ? 'sudo ubuntu-drivers install --gpgpu; ' : ''}for a DKMS install, sudo dkms autoinstall), reboot, then Check again.`;
    }
    const version = check.nvidiaModuleVersion ? ` (${check.nvidiaModuleVersion})` : '';
    if (check.secureBoot) {
        return `The NVIDIA kernel module${version} isn't loaded, and Secure Boot is on: it refuses kernel modules not signed with an enrolled key. Enroll the driver's signing key (MOK) or turn Secure Boot off in the server's firmware, reboot, then Check again.`;
    }
    return `The NVIDIA kernel module${version} isn't loaded. Load it with sudo modprobe nvidia (or reboot), then Check again. If that fails, its message and sudo dmesg | grep -i nvrm say why, e.g. a GPU that needs NVIDIA's open kernel modules, or a driver too old for the GPU.`;
}

/**
 * An NVIDIA GPU with a working driver (nvidia-smi lists it), but no NVIDIA
 * Container Toolkit for Docker. A driver problem comes first: see gpuDriverProblem.
 */
export function gpuNeedsToolkit(check: RemoteTabbyCheck): boolean {
    return check.gpus.length > 0 && !check.nvidiaToolkit;
}

/**
 * Why Docker can't use the server's GPU, other than a missing toolkit, or
 * null. These show up as "nvml error: driver not loaded" from NVIDIA's hook.
 */
export function gpuProblem(check: RemoteTabbyCheck): string | null {
    const driver = gpuDriverProblem(check);
    if (driver) {
        return driver;
    }
    if (!check.gpus.length || !check.nvidiaToolkit) {
        return null;
    }
    if (check.dockerSnap) {
        return 'Docker on this server is the snap package, whose sandbox hides the host\'s NVIDIA driver from containers. To use the GPU, install Docker from Docker\'s own repository (docs.docker.com/engine/install) instead of the snap, then Check again.';
    }
    if (check.dockerRootless) {
        return 'Docker runs rootless here, which needs extra NVIDIA setup (no-cgroups mode, see NVIDIA\'s Container Toolkit docs) before containers can use the GPU.';
    }
    return null;
}

/** Docker can hand the GPU to a container: GPU, toolkit, and none of the known problems. */
export function gpuUsable(check: RemoteTabbyCheck): boolean {
    return check.gpus.length > 0 && check.nvidiaToolkit && !gpuProblem(check);
}

/**
 * GPU (CUDA) may be chosen: a working driver and the toolkit. Snap or
 * rootless Docker only warn (rootless works after its setup); the plan
 * still defaults to the CPU there, and a failed GPU start falls back to it.
 */
export function gpuSelectable(check: RemoteTabbyCheck): boolean {
    return check.gpus.length > 0 && check.nvidiaToolkit && !gpuDriverProblem(check);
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
 * On the server, once: the data folder of an earlier install ($HOME/.tabby)
 * becomes $HOME/.tlinkAI, and $HOME/.tabby links to it. Skipped when
 * $HOME/.tlinkAI exists; if the move fails, nothing changes (the new
 * container starts with an empty folder and downloads its models again).
 * Plain `[ ] && …` so it also works when typed into a fish shell.
 */
export const REMOTE_MOVE_TABBY_FOLDER = '[ -d "$HOME/.tabby" ] && [ ! -L "$HOME/.tabby" ] && [ ! -e "$HOME/.tlinkAI" ] && mv "$HOME/.tabby" "$HOME/.tlinkAI" && ln -s "$HOME/.tlinkAI" "$HOME/.tabby"';

/**
 * The install command; throws on model names that aren't plain ids (they go
 * into a shell). With `replace`, an existing stopped "tabby" container is
 * removed first (`docker rm` refuses a running one); 'force' also removes a
 * crash-looping one, which plain `docker rm` refuses too. The container keeps
 * its data in $HOME/.tlinkAI (REMOTE_MOVE_TABBY_FOLDER moves an earlier one).
 */
export function buildDockerRunCommand(plan: RemoteTabbyPlan, replace: boolean | 'force' = false): string {
    if (!MODEL_ID.test(plan.completionModel) || !MODEL_ID.test(plan.chatModel)) {
        throw new Error('Model names may only contain letters, digits, ".", "_" and "-".');
    }
    const port = Math.floor(plan.remotePort);
    if (!Number.isFinite(port) || port < 1 || port > 65535) {
        throw new Error('The server port must be between 1 and 65535.');
    }
    const gpu = plan.device === 'cuda';
    const run = [
        'docker run -d --name tabby --restart unless-stopped',
        gpu ? '--gpus all' : '',
        `-p 127.0.0.1:${port}:8080`,
        '-v "$HOME/.tlinkAI:/data"',
        'tabbyml/tabby serve',
        `--model ${plan.completionModel}`,
        `--chat-model ${plan.chatModel}`,
        gpu ? '--device cuda' : '',
    ].filter(Boolean).join(' ');
    if (replace === 'force') {
        // Force-removes a crash-looping container, but never one that has
        // come up since the check (a stale check must not kill a working Tabby).
        return `${REMOTE_MOVE_TABBY_FOLDER}; `
            + 'if docker inspect -f \'{{.State.Status}}\' tabby 2>/dev/null | grep -qx running; then '
            + 'echo "The tabby container is running now, so it was not replaced. Check the server again." >&2; false; '
            + `else docker rm -f tabby && ${run}; fi`;
    }
    return `${REMOTE_MOVE_TABBY_FOLDER}; ` + (replace ? 'docker rm tabby && ' : '') + run;
}

const NETWORK_OS = /\b(junos|evo|eos|arista|nx-?os|ios-?xr|cumulus|sonic|wind river|vyos|pan-?os|fortios)\b/i;

/**
 * Reasons this server may be the wrong place for Tabby (shown, not
 * enforced): a network device, too little RAM, too little disk.
 */
export function checkWarnings(check: RemoteTabbyCheck, plan: RemoteTabbyPlan | null): string[] {
    const warnings: string[] = [];
    if (plan && portTakenByOtherService(check)) {
        warnings.push(`Something other than the AI server answers on the server's port ${plan.remotePort} (HTTP ${check.health}), so Install would fail there ("port is already allocated"). Pick another server port, then Check again.`);
    }
    if (NETWORK_OS.test(check.distro) || NETWORK_OS.test(check.os)) {
        warnings.push(`This looks like a network device (${check.distro || check.os}). Install the AI server on a general-purpose Linux server instead.`);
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
    if (check.docker === 'stopped') {
        return {
            message: 'Docker is installed, but its service isn\'t running. Start it (and have it start at boot), then Check again.',
            fix: 'sudo systemctl enable --now docker',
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
        return 'Docker\'s NVIDIA hook couldn\'t reach the GPU driver ("driver not loaded"). Usually the server\'s own NVIDIA driver isn\'t loaded (nvidia-smi fails there too); otherwise Docker is a snap or rootless. The check below names the cause when it can. This plan now uses the CPU; Check again after fixing it to use the GPU.';
    }
    if (/could not select device driver|unknown or invalid runtime name: nvidia/i.test(output)) {
        return 'Docker can\'t use the GPU: install the NVIDIA Container Toolkit on the server (docs.nvidia.com/datacenter/cloud-native/container-toolkit), or install with CPU instead.';
    }
    if (/nvidia-container-cli|prestart hook/i.test(output)) {
        return 'NVIDIA\'s container hook failed while starting the AI server on the GPU (see the log). Install with CPU, or fix the GPU setup on the server and Check again.';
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

export const WAIT_LOG_MARKER = '__TLINK_TABBY_LOG__';

/** Where the "tabby" container is while Tabby starts, read on the server itself. */
export interface RemoteTabbyProgress {
    /** docker inspect .State.Status: running, restarting, exited, created, dead…; '' = no container. */
    status: string;
    exitCode: number;
    oomKilled: boolean;
    restarts: number;
    /** HTTP status of /v1/health on the server (0 = nothing answered); null = no curl there to ask. */
    health: number | null;
    /** Its latest output, one line per entry (progress bars split on \r). */
    log: string[];
}

/**
 * Read-only status for the wait after `docker run`: the container's state,
 * a health check made on the server, and its latest log lines. Checking on
 * the server keeps the local forward idle until Tabby listens; until then
 * every forwarded connection is refused (and logged in the SSH tab).
 */
export function buildWaitScript(remotePort: number, logLines = 30): string {
    const port = Math.floor(remotePort);
    const lines = Math.max(1, Math.floor(logLines));
    return [
        'echo "state=$(docker inspect -f \'{{.State.Status}} {{.State.ExitCode}} {{.State.OOMKilled}} {{.RestartCount}}\' tabby 2>/dev/null)"',
        'if command -v curl >/dev/null 2>&1; then',
        `  echo "health=$(curl --noproxy '*' -s -o /dev/null -m 3 -w '%{http_code}' http://127.0.0.1:${port}/v1/health 2>/dev/null)"`,
        'else',
        '  echo "health=nocurl"',
        'fi',
        `echo "${WAIT_LOG_MARKER}"`,
        `docker logs --tail ${lines} tabby 2>&1`,
    ].join('\n');
}

export function parseWaitOutput(output: string): RemoteTabbyProgress {
    const progress: RemoteTabbyProgress = { status: '', exitCode: 0, oomKilled: false, restarts: 0, health: 0, log: [] };
    const at = output.indexOf(WAIT_LOG_MARKER);
    const head = at >= 0 ? output.slice(0, at) : output;
    for (const line of head.split(/\r?\n/)) {
        const eq = line.indexOf('=');
        const key = line.slice(0, eq).trim();
        const value = line.slice(eq + 1).trim();
        if (key === 'state') {
            const [status = '', exitCode = '0', oom = 'false', restarts = '0'] = value.split(/\s+/);
            progress.status = status.toLowerCase();
            progress.exitCode = Number(exitCode) || 0;
            progress.oomKilled = oom === 'true';
            progress.restarts = Number(restarts) || 0;
        } else if (key === 'health') {
            progress.health = value === 'nocurl' ? null : (/^\d+$/.test(value) ? Number(value) : 0);
        }
    }
    if (at >= 0) {
        progress.log = output.slice(at + WAIT_LOG_MARKER.length)
            .split(/[\r\n]+/)
            .map(line => line.trim())
            .filter(Boolean)
            .map(line => line.length > 300 ? `${line.slice(0, 297)}…` : line);
    }
    return progress;
}

/**
 * The container stopped or keeps crashing: it's gone, not running, or Docker
 * restarted it since the wait began (`restartsAtStart`).
 */
export function tabbyContainerDown(progress: RemoteTabbyProgress, restartsAtStart: number): boolean {
    if (!progress.status) {
        return true;
    }
    if (progress.status === 'running') {
        return progress.restarts > restartsAtStart;
    }
    return progress.status !== 'created' || progress.exitCode !== 0;
}

/** Why Tabby's container stopped, from its state and latest output. */
export function explainTabbyExit(progress: RemoteTabbyProgress): string {
    if (!progress.status) {
        return 'The "tabby" container is no longer on the server (it was removed). Check the server again, then install.';
    }
    const log = progress.log.join('\n');
    const crashed = progress.status === 'restarting' || (progress.status === 'running' && progress.restarts > 0)
        ? `The AI server keeps crashing (exit code ${progress.exitCode}; Docker restarted it ${progress.restarts} time${progress.restarts === 1 ? '' : 's'})`
        : `The AI server stopped (exit code ${progress.exitCode})`;
    let reason = 'Its latest output is above.';
    if (progress.oomKilled || progress.exitCode === 137) {
        reason = 'It was killed (exit 137), usually because the server ran out of memory. Pick smaller models, or free memory on the server.';
    } else if (progress.exitCode === 132 || /illegal instruction/i.test(log)) {
        reason = 'The CPU lacks an instruction set the AI server\'s model runner needs (usually AVX2).';
    } else if (/no space left on device/i.test(log)) {
        reason = 'The server ran out of disk space while downloading the models.';
    } else if (/error sending request for url|dns error|failed to lookup address|failed to (fetch|download)|unable to get local issuer|certificate verify failed/i.test(log)) {
        // Download errors only: a bare "connection refused" can be Tabby's own model server starting.
        reason = 'It couldn\'t download its models: the server can\'t reach the model registry (raw.githubusercontent.com, huggingface.co). If the server reaches the internet through a proxy, the container needs it too: Docker\'s own proxy settings don\'t apply inside containers. Add -e HTTPS_PROXY=http://<proxy>:<port> -e HTTP_PROXY=http://<proxy>:<port> to the docker run command (run it in the SSH tab).';
    } else if (/libcuda|cuda driver|no cuda-capable device|cuda error/i.test(log)) {
        reason = 'Its model server couldn\'t use CUDA: the GPU isn\'t available to the container.';
    } else if (/permission denied/i.test(log)) {
        reason = 'It couldn\'t write its data folder ($HOME/.tlinkAI on the server, mounted at /data).';
    }
    return `${crashed}. ${reason}`;
}
