/**
 * Shell commands and output checks for managing a Tabby server on this
 * computer (AI settings → Tabby): start / restart / stop / download, Docker
 * Desktop, and what a failed run's output means. Pure string building, moved
 * out of ProviderConfigComponent so it can be tested; the component runs them.
 *
 * `platform` is Node's process.platform ('darwin', 'win32', 'linux', …).
 */

import { isValidTabbyModelId } from './tabby-model-config.utils';
import { LEGACY_TABBY_FOLDER, TLINK_AI_FOLDER } from './tlink-ai-folder.utils';

/** Printed by the Homebrew-service lines when launchd runs Tabby; the component tells the user. */
export const HOMEBREW_TABBY_SERVICE_MARKER = 'TLINK_TABBY_HOMEBREW_SERVICE';

export type TabbyServiceAction = 'start' | 'restart' | 'stop';

export interface TabbyServeOptions {
    platform: string;
    /** Apple silicon / arm64: Tabby uses the Metal backend on macOS. */
    arm64: boolean;
    completionModel: string;
    chatModel: string;
    /**
     * Chat goes to another model server ([model.chat.http] in config.toml):
     * no --chat-model, which would override that section.
     */
    chatFromConfig?: boolean;
    /** The server's data folder (TABBY_ROOT): ~/.tlinkAI, or ~/.tabby until it has moved (tabbyDataFolder). */
    dataFolder: string;
    /** Linux: run on an NVIDIA graphics card (`--device cuda`; the server's CUDA build). */
    nvidia?: boolean;
    /** macOS: start the server itself, not through a Homebrew service (after that service failed to start). */
    direct?: boolean;
}

export function quoteForPosixShell(raw: string): string {
    return `'${String(raw).replace(/'/g, `'\\''`)}'`;
}

export function escapeForPowerShellSingleQuote(raw: string): string {
    return String(raw).replace(/'/g, "''");
}

/**
 * Shell lines that hand Tabby to launchd when Homebrew installed it as
 * a service (`brew services start tabby`). That job has KeepAlive, so
 * killing the process only makes launchd restart it, and a second Tabby
 * started next to it crashes on the busy port ("Address already in
 * use"). Stop uses `bootout`, which keeps the job registered to start
 * at login (unlike `brew services stop`).
 *
 * The plist alone doesn't mean launchd runs Tabby (a failed
 * `brew services start` leaves it while Tabby was started directly), so:
 * Start/Restart use launchd only if the job is loaded (or loads) and
 * kickstart succeeds, and otherwise fall through to the direct start;
 * Stop boots the job out and still runs the pkill lines that follow.
 */
export function homebrewTabbyServiceLines(action: TabbyServiceAction): string[] {
    const setup = [
        'TABBY_PLIST="$HOME/Library/LaunchAgents/homebrew.mxcl.tabby.plist"',
        'TABBY_JOB="gui/$(id -u)/homebrew.mxcl.tabby"',
    ];
    if (action === 'stop') {
        return [
            ...setup,
            `if [ -f "$TABBY_PLIST" ] && launchctl print "$TABBY_JOB" >/dev/null 2>&1; then launchctl bootout "$TABBY_JOB" >/dev/null 2>&1; echo "${HOMEBREW_TABBY_SERVICE_MARKER}"; fi`,
        ];
    }
    const loaded = '{ launchctl print "$TABBY_JOB" >/dev/null 2>&1 || launchctl bootstrap "gui/$(id -u)" "$TABBY_PLIST" >/dev/null 2>&1; }';
    const kick = `launchctl kickstart ${action === 'restart' ? '-k ' : ''}"$TABBY_JOB" >/dev/null 2>&1`;
    return [
        ...setup,
        `if [ -f "$TABBY_PLIST" ] && ${loaded} && ${kick}; then echo "${HOMEBREW_TABBY_SERVICE_MARKER}"; exit 0; fi`,
    ];
}

/**
 * Printed (exit 1) when the AI server isn't installed: Windows has no
 * tabby.exe on PATH or where Install via NexTerm (Windows package) unpacks it;
 * Linux has no `tabby` on PATH or in ~/tabby (Install by hand) and no Docker
 * container.
 */
export const WINDOWS_TABBY_MISSING_MARKER = 'TLINK_TABBY_NOT_INSTALLED';

/** Printed when the command acted on the AI server's Docker container (Install via NexTerm (Docker)). */
export const TABBY_DOCKER_MARKER = 'TLINK_TABBY_DOCKER';

/**
 * sh: when Install via NexTerm (Docker) made the AI server's container, run
 * `docker <action> tabby` and exit: its server isn't a process here, and
 * Start/Stop/Restart had nothing else to act on.
 */
function posixDockerLines(action: TabbyServiceAction): string[] {
    return [
        `if command -v docker >/dev/null 2>&1 && docker container inspect tabby >/dev/null 2>&1; then docker ${action} tabby >/dev/null && echo "${TABBY_DOCKER_MARKER}"; exit $?; fi`,
    ];
}

/** PowerShell: the same, with Docker Desktop on Windows. */
function windowsDockerLines(action: TabbyServiceAction): string {
    return windowsDockerContainerLines(`& $docker ${action} tabby | Out-Null; if($LASTEXITCODE -ne 0){ exit $LASTEXITCODE }; Write-Output '${TABBY_DOCKER_MARKER}'; exit 0`);
}

/** PowerShell: run `then` when docker is on PATH and the AI server's container exists. */
function windowsDockerContainerLines(then: string): string {
    return "$docker=(Get-Command docker -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1).Source; " +
        `if($docker){ & $docker container inspect tabby *> $null; if($LASTEXITCODE -eq 0){ ${then} } }`;
}

/**
 * PowerShell: stop the AI server (`tabby.exe serve …`), not every program
 * called tabby.exe: the Tabby terminal app is one too.
 */
export const WINDOWS_STOP_TABBY_SERVER =
    "Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | " +
    "Where-Object { $_.Name -eq 'tabby.exe' -and ($_.CommandLine -like '* serve *' -or $_.CommandLine -like '* serve') } | " +
    'ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }';

/**
 * PowerShell that sets $tabby to tabby.exe: the one on PATH, else the one
 * Install via NexTerm (Windows package) unpacked under %LOCALAPPDATA%\Tlink\Tabby
 * (tabbyWindowsInstallCommand), which isn't on PATH. Neither: prints
 * WINDOWS_TABBY_MISSING_MARKER and exits 1.
 */
export const WINDOWS_FIND_TABBY =
    "$tabby=(Get-Command tabby -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1).Source; " +
    "if(-not $tabby){ $dir=Join-Path $env:LOCALAPPDATA 'Tlink\\Tabby'; if(Test-Path $dir){ $tabby=(Get-ChildItem -Path $dir -Filter tabby.exe -Recurse -ErrorAction SilentlyContinue | Select-Object -First 1).FullName } }; " +
    `if(-not $tabby){ Write-Output '${WINDOWS_TABBY_MISSING_MARKER}'; exit 1 }`;

/**
 * PowerShell: stop the model servers (llama-server.exe) the AI server
 * started. Windows doesn't end them when tabby.exe is stopped, and the app's
 * own Ollama runs its models with a llama-server.exe too, so they're told
 * apart by the model path: under ~/.tlinkAI/models or ~/.tabby/models (`?`
 * matches either slash), never ~/.ollama.
 */
export const WINDOWS_STOP_TABBY_MODEL_SERVERS =
    "Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | " +
    `Where-Object { $_.Name -eq 'llama-server.exe' -and ($_.CommandLine -like '*${TLINK_AI_FOLDER}?models?*' -or $_.CommandLine -like '*${LEGACY_TABBY_FOLDER}?models?*') } | ` +
    'ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }';

/** Whether a Windows command's output says tabby.exe isn't installed (WINDOWS_FIND_TABBY). */
export function isWindowsTabbyMissing(output: string): boolean {
    return String(output || '').includes(WINDOWS_TABBY_MISSING_MARKER);
}

/** PowerShell that sets TABBY_ROOT for the tabby.exe the command starts. */
function windowsTabbyRoot(dataFolder: string): string {
    return `$env:TABBY_ROOT='${escapeForPowerShellSingleQuote(dataFolder)}'`;
}

/** The Windows chat arguments (CPU): none when chat goes to another model server. */
function windowsChatArgs(options: TabbyServeOptions): string {
    return options.chatFromConfig ? '' : ` --chat-model ${escapeForPowerShellSingleQuote(options.chatModel)} --chat-device cpu`;
}

/**
 * Stops a Tabby running directly (not as a Homebrew service) and the model
 * servers it started: their model paths are under ~/.tlinkAI, or under
 * ~/.tabby for one started before the folder moved (or by a Tabby that
 * uses ~/.tabby, which then links to ~/.tlinkAI).
 */
function posixStopServerLines(): string[] {
    return [
        'pkill -f "tabby serve" >/dev/null 2>&1 || true',
        `pkill -f "llama-server -m $HOME/${TLINK_AI_FOLDER}/models/" >/dev/null 2>&1 || true`,
        `pkill -f "llama-server -m $HOME/${LEGACY_TABBY_FOLDER}/models/" >/dev/null 2>&1 || true`,
        'sleep 1',
    ];
}

/**
 * sh: after the stop lines, wait up to 10 s for port 8080 to be free (a
 * stopped server takes a moment to let go). Still taken: Start leaves the
 * server that has it; Restart says so and fails (it used to report success
 * while the old server was still shutting down, and then nothing ran).
 * `lsof` on macOS; `ss` where Linux has no lsof.
 */
function posixPortLines(action: 'start' | 'restart'): string[] {
    return [
        "port_busy() { if command -v lsof >/dev/null 2>&1; then lsof -nP -iTCP:8080 -sTCP:LISTEN >/dev/null 2>&1; elif command -v ss >/dev/null 2>&1; then ss -ltn 'sport = :8080' 2>/dev/null | tail -n +2 | grep -q .; else return 1; fi; }",
        'for i in 1 2 3 4 5 6 7 8 9 10; do port_busy || break; sleep 1; done',
        action === 'restart'
            ? 'if port_busy; then echo "Port 8080 is still in use after stopping the AI server: another program has it."; exit 1; fi'
            : 'if port_busy; then echo "tabby already listening on 8080"; exit 0; fi',
    ];
}

/** sh: `TABBY_BIN` set to the server binary (`extra` are more places to look), else the missing marker and exit 1. */
function posixFindTabbyLines(extra: string[], missing: string): string[] {
    return [
        'TABBY_BIN="$(command -v tabby || true)"',
        ...extra.map(candidate => `if [ -z "$TABBY_BIN" ] && [ -x "${candidate}" ]; then TABBY_BIN="${candidate}"; fi`),
        `if [ -z "$TABBY_BIN" ]; then echo "${missing}"; exit 1; fi`,
    ];
}

const MAC_TABBY_PLACES = ['/opt/homebrew/bin/tabby', '/usr/local/bin/tabby'];
/** Install by hand → Linux unpacks the server into ~/tabby. */
const LINUX_TABBY_PLACES = ['$HOME/tabby/tabby', '/usr/local/bin/tabby'];

export function tabbyStartCommand(options: TabbyServeOptions, action: 'start' | 'restart' = 'start'): string {
    const { platform, completionModel, chatModel } = options;

    if (platform === 'win32') {
        const escapedCompletionModel = escapeForPowerShellSingleQuote(completionModel);
        return `powershell -NoProfile -ExecutionPolicy Bypass -Command "${windowsDockerLines(action)}; ${WINDOWS_FIND_TABBY}; ${windowsTabbyRoot(options.dataFolder)}; $serveArgs='serve --model ${escapedCompletionModel}${windowsChatArgs(options)} --host 127.0.0.1 --port 8080 --device cpu'; Start-Process -FilePath $tabby -ArgumentList $serveArgs -WindowStyle Hidden; Write-Output ('Started the AI server: ' + $tabby)"`;
    }

    // macOS: Metal on Apple silicon. Linux: the CPU, or the NVIDIA card.
    const mac = platform === 'darwin';
    const deviceBackend = mac ? (options.arm64 ? 'metal' : 'cpu') : (options.nvidia ? 'cuda' : 'cpu');
    const escapedCompletionModel = quoteForPosixShell(completionModel);
    const chatArgs = options.chatFromConfig ? '' : ` --chat-model ${quoteForPosixShell(chatModel)}`;
    const chatDevice = options.chatFromConfig ? '' : ` --chat-device ${deviceBackend}`;
    // The Homebrew service runs Tabby without TABBY_ROOT: it uses ~/.tabby,
    // which links to ~/.tlinkAI once the folder has moved (settleTabbyFolder).
    const service = mac
        ? (options.direct ? [] : homebrewTabbyServiceLines(action))
        : posixDockerLines(action);
    // Only this computer reaches the server (127.0.0.1): until its first
    // account exists, anyone who can reach it can make themselves its admin.
    return [
        ...service,
        ...posixFindTabbyLines(mac ? MAC_TABBY_PLACES : LINUX_TABBY_PLACES, mac ? 'tabby binary not found' : WINDOWS_TABBY_MISSING_MARKER),
        `TABBY_DATA=${quoteForPosixShell(options.dataFolder)}`,
        'mkdir -p "$TABBY_DATA"',
        ...posixStopServerLines(),
        ...posixPortLines(action),
        `TABBY_ROOT="$TABBY_DATA" nohup "$TABBY_BIN" serve --model ${escapedCompletionModel}${chatArgs} --host 127.0.0.1 --port 8080 --device ${deviceBackend}${chatDevice} > "$TABBY_DATA/tlink-tabby.log" 2>&1 < /dev/null &`,
        'echo "Started the AI server: $TABBY_BIN"'
    ].join('\n');
}

export function tabbyRestartCommand(options: TabbyServeOptions): string {
    const { platform } = options;

    if (platform === 'win32') {
        const completionModel = escapeForPowerShellSingleQuote(options.completionModel);
        return `powershell -NoProfile -ExecutionPolicy Bypass -Command "${windowsDockerLines('restart')}; ${WINDOWS_FIND_TABBY}; ${WINDOWS_STOP_TABBY_SERVER}; ${WINDOWS_STOP_TABBY_MODEL_SERVERS}; Start-Sleep -Milliseconds 750; ${windowsTabbyRoot(options.dataFolder)}; $serveArgs='serve --model ${completionModel}${windowsChatArgs(options)} --host 127.0.0.1 --port 8080 --device cpu'; Start-Process -FilePath $tabby -ArgumentList $serveArgs -WindowStyle Hidden; Write-Output ('Restarted the AI server: ' + $tabby)"`;
    }

    return tabbyStartCommand(options, 'restart');
}

export function tabbyStopCommand(platform: string): string {
    if (platform === 'win32') {
        return `powershell -NoProfile -ExecutionPolicy Bypass -Command "${windowsDockerLines('stop')}; ${WINDOWS_STOP_TABBY_SERVER}; ${WINDOWS_STOP_TABBY_MODEL_SERVERS}; Start-Sleep -Milliseconds 750; Write-Output 'Stop command sent to the AI server.'"`;
    }

    return [
        ...(platform === 'darwin' ? homebrewTabbyServiceLines('stop') : posixDockerLines('stop')),
        ...posixStopServerLines(),
        'echo "Stop command sent to the AI server."'
    ].join('\n');
}

/** `tabby download` into the server's data folder (see TabbyServeOptions.dataFolder). */
export function tabbyDownloadCommand(platform: string, modelId: string, dataFolder: string): string {
    // A Docker install's server is inside its container (data in /data,
    // which is ~/.tlinkAI here): download with the tabby in there.
    if (platform === 'win32') {
        const escapedModel = escapeForPowerShellSingleQuote(modelId);
        const inContainer = windowsDockerContainerLines(`& $docker exec tabby tabby download --model '${escapedModel}'; exit $LASTEXITCODE`);
        return `powershell -NoProfile -ExecutionPolicy Bypass -Command "${inContainer}; ${WINDOWS_FIND_TABBY}; ${windowsTabbyRoot(dataFolder)}; & $tabby download --model '${escapedModel}'; if($LASTEXITCODE -ne 0){ exit $LASTEXITCODE }"`;
    }

    const mac = platform === 'darwin';
    const escapedModel = quoteForPosixShell(modelId);
    return [
        ...mac ? [] : [`if command -v docker >/dev/null 2>&1 && docker container inspect tabby >/dev/null 2>&1; then docker exec tabby tabby download --model ${escapedModel}; exit $?; fi`],
        ...posixFindTabbyLines(mac ? MAC_TABBY_PLACES : LINUX_TABBY_PLACES, 'tabby binary not found'),
        `TABBY_ROOT=${quoteForPosixShell(dataFolder)} "${'$'}TABBY_BIN" download --model ${escapedModel}`
    ].join('\n');
}

/** `docker info`, finding the CLI inside Docker Desktop when it isn't on PATH. */
export function dockerInfoProbeCommand(platform: string): string {
    if (platform === 'win32') {
        return `powershell -NoProfile -ExecutionPolicy Bypass -Command "$cmd=(Get-Command docker -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1).Source; if($cmd){ & $cmd info; exit $LASTEXITCODE }; $candidates=@((Join-Path $env:ProgramFiles 'Docker\\Docker\\resources\\bin\\docker.exe'),(Join-Path $env:LOCALAPPDATA 'Programs\\Docker\\Docker\\resources\\bin\\docker.exe')); $exe=$candidates | Where-Object { Test-Path $_ } | Select-Object -First 1; if($exe){ & $exe info; exit $LASTEXITCODE }; Write-Error 'docker CLI not found'; exit 1"`;
    }

    return 'if command -v docker >/dev/null 2>&1; then docker info; elif [ -x "/Applications/Docker.app/Contents/Resources/bin/docker" ]; then "/Applications/Docker.app/Contents/Resources/bin/docker" info; else echo "docker CLI not found" >&2; exit 1; fi';
}

export function dockerDesktopInstallCommand(platform: string): string | null {
    if (platform === 'darwin') {
        return 'brew install --cask docker';
    }

    if (platform === 'win32') {
        return `powershell -NoProfile -ExecutionPolicy Bypass -Command "if(-not (Get-Command winget -ErrorAction SilentlyContinue)){ throw 'winget is not available' }; winget install -e --id Docker.DockerDesktop --accept-package-agreements --accept-source-agreements --silent"`;
    }

    return null;
}

export function dockerDesktopStartCommand(platform: string): string | null {
    if (platform === 'darwin') {
        return 'open -ga Docker';
    }

    if (platform === 'win32') {
        return `powershell -NoProfile -ExecutionPolicy Bypass -Command "$candidates=@((Join-Path $env:ProgramFiles 'Docker\\Docker\\Docker Desktop.exe'),(Join-Path $env:LOCALAPPDATA 'Programs\\Docker\\Docker\\Docker Desktop.exe'),(Join-Path $env:LOCALAPPDATA 'Programs\\Docker\\Docker Desktop.exe')); $exe=$candidates | Where-Object { Test-Path $_ } | Select-Object -First 1; if(-not $exe){ throw 'Docker Desktop executable not found' }; Start-Process -FilePath $exe; Write-Output ('Started Docker Desktop: ' + $exe)"`;
    }

    return null;
}

export function isDockerCliMissing(output: string): boolean {
    const text = String(output || '').toLowerCase();
    return text.includes('docker: command not found') ||
        text.includes('docker cli not found') ||
        text.includes('docker is not recognized') ||
        text.includes("'docker' is not recognized");
}

/** What a failed Docker run's output means, in a sentence the user can act on; null when it's not recognised. */
export function dockerFailureHint(output: string): string | null {
    const text = String(output || '').toLowerCase();
    const dockerDesktopUrl = 'https://www.docker.com/products/docker-desktop/';

    const missingCli =
        text.includes('docker: command not found') ||
        text.includes('docker is not recognized') ||
        text.includes("'docker' is not recognized");

    if (missingCli) {
        return `Docker CLI is not installed. Install Docker Desktop, then retry.\n${dockerDesktopUrl}`;
    }

    const armManifestMismatch =
        text.includes('no matching manifest') &&
        text.includes('linux/arm64');

    if (armManifestMismatch) {
        return 'The AI server\'s Docker image is built for x86-64 only, and Docker didn\'t run it on this ARM64 computer. Run the server on an x86-64 computer, or set up x86-64 emulation for Docker (on Linux: the qemu-user-static and binfmt-support packages).';
    }

    // An ARM64 Linux without x86-64 emulation can't start the x86-64 image.
    if (text.includes('exec format error')) {
        return 'This computer can\'t run the AI server\'s x86-64 Docker image (there\'s no ARM64 build). On Linux, install x86-64 emulation (the qemu-user-static and binfmt-support packages) and retry, or run the server on an x86-64 computer.';
    }

    const cudaRuntimeMissing =
        text.includes('libcuda.so.1') ||
        (text.includes('cuda') && text.includes('cannot open shared object file'));

    if (cudaRuntimeMissing) {
        return 'The AI server\'s Docker image needs the NVIDIA CUDA runtime (libcuda.so.1), which this computer doesn\'t have. Use Install via NexTerm (Windows package) on Windows, or Install by hand on Linux.';
    }

    const daemonUnavailable =
        text.includes('failed to connect to the docker api') ||
        text.includes('cannot connect to the docker daemon') ||
        text.includes('is the docker daemon running') ||
        text.includes('docker.sock: connect: no such file or directory') ||
        (text.includes('docker.sock') && text.includes('connection refused'));

    if (daemonUnavailable) {
        return `Docker is installed but not running. Start Docker Desktop (on Linux: sudo systemctl start docker) and wait until it's running, then retry.\n${dockerDesktopUrl}`;
    }

    const dockerPermission =
        text.includes('permission denied') &&
        (text.includes('docker.sock') || text.includes('/var/run/docker.sock'));

    if (dockerPermission) {
        return 'Docker is running, but this user isn\'t allowed to use it (docker.sock: permission denied). Add yourself to the docker group (sudo usermod -aG docker $USER), sign out and back in, then retry.';
    }

    return null;
}

/** A Homebrew-service start that failed in a way a direct `tabby serve` may get past. */
export function isMacBrewServiceStartFailure(output: string): boolean {
    const text = String(output || '').toLowerCase();
    return (
        text.includes('homebrew.mxcl.tabby.plist') ||
        (text.includes('brew services') && text.includes('tabby')) ||
        text.includes('launchctl') ||
        text.includes('exited with 5')
    );
}

/** The last `maxLines` non-empty lines of a command's output, at most 600 characters. */
export function tailOutput(output: string, maxLines = 8): string {
    if (!output?.trim()) {
        return '';
    }
    const lines = output
        .split(/\r?\n/)
        .map(line => line.trim())
        .filter(Boolean);
    return lines.slice(-maxLines).join('\n').slice(0, 600);
}

/** The models a server starts with when none are picked (or a pick isn't a plain model id). */
export const DEFAULT_TABBY_COMPLETION_MODEL = 'StarCoder-1B';
export const DEFAULT_TABBY_CHAT_MODEL = 'Qwen2-1.5B-Instruct';

/** Model ids go into the commands unquoted, so only plain ones (isValidTabbyModelId); anything else gets the default. */
function commandModel(modelId: string, fallback: string): string {
    const id = String(modelId || '').trim();
    return id && isValidTabbyModelId(id) ? id : fallback;
}

/** The container keeps its data in ~/.tlinkAI (mounted at /data), on this computer or another. */
export interface TabbyDockerOptions extends Omit<TabbyServeOptions, 'dataFolder'> {
    /** Run on an NVIDIA graphics card (`--gpus all`, CUDA); needs the NVIDIA Container Toolkit. */
    nvidia?: boolean;
    /**
     * The server for this computer: only this computer reaches it
     * (127.0.0.1; Docker's port publishing goes around ufw), and it starts
     * again after the computer restarts.
     */
    local?: boolean;
    /** Windows: the command is for PowerShell (Install by hand), not cmd.exe (what Install via NexTerm runs). */
    powershell?: boolean;
}

/**
 * `docker run` for the AI server, with the models picked on the page: the
 * command shown under Install by hand, and the one Install via NexTerm (Docker)
 * runs. On arm64 it runs the x86-64 image (`--platform linux/amd64`). Not
 * for macOS: the image needs NVIDIA CUDA.
 */
export function tabbyDockerRunCommand(options: TabbyDockerOptions): string {
    const completion = commandModel(options.completionModel, DEFAULT_TABBY_COMPLETION_MODEL);
    const chat = commandModel(options.chatModel, DEFAULT_TABBY_CHAT_MODEL);
    const windowsHome = options.powershell ? `$env:USERPROFILE\\${TLINK_AI_FOLDER}` : `%USERPROFILE%\\\\${TLINK_AI_FOLDER}`;
    const volume = options.platform === 'win32' ? `"${windowsHome}:/data"` : `"$HOME/${TLINK_AI_FOLDER}:/data"`;
    const compat = options.arm64 ? ' --platform linux/amd64' : '';
    const gpus = options.nvidia ? ' --gpus all' : '';
    const device = options.nvidia ? 'cuda' : 'cpu';
    const restart = options.local ? ' --restart unless-stopped' : '';
    const port = options.local ? '127.0.0.1:8080:8080' : '8080:8080';
    return `docker run -d --name tabby${restart}${gpus} -p ${port} -v ${volume}${compat} registry.tabbyml.com/tabbyml/tabby serve --model ${completion} --chat-model ${chat} --device ${device} --chat-device ${device}`;
}

/**
 * Windows: download the server and start it, its data in ~/.tlinkAI
 * (TABBY_ROOT). With a ~/.tlinkAI/config.toml it starts with that file's
 * models, otherwise with the models picked on the page.
 */
export function tabbyWindowsInstallCommand(models: { completionModel: string; chatModel: string }): string {
    return `powershell -NoProfile -ExecutionPolicy Bypass -Command "${tabbyWindowsInstallScript(models)}"`;
}

/**
 * The PowerShell inside tabbyWindowsInstallCommand, to paste into PowerShell
 * (Install by hand): pasted there, the `powershell -Command "…"` form had its
 * $variables filled in by the outer PowerShell first and broke. After the
 * download it stops a running server (Windows can't replace the files it has
 * open, and the install used to fail halfway with "Access denied"); the new
 * one is reached only from this computer.
 */
export function tabbyWindowsInstallScript(models: { completionModel: string; chatModel: string }): string {
    const completion = commandModel(models.completionModel, DEFAULT_TABBY_COMPLETION_MODEL);
    const chat = commandModel(models.chatModel, DEFAULT_TABBY_CHAT_MODEL);
    return `& { $ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'; $zip=Join-Path $env:TEMP 'tabby_windows.zip'; $dest=Join-Path $env:LOCALAPPDATA 'Tlink\\Tabby'; Invoke-WebRequest -UseBasicParsing -Uri 'https://github.com/TabbyML/tabby/releases/latest/download/tabby_x86_64-windows-msvc-cpu.zip' -OutFile $zip; ${WINDOWS_STOP_TABBY_SERVER}; ${WINDOWS_STOP_TABBY_MODEL_SERVERS}; Start-Sleep -Milliseconds 750; if(Test-Path $dest){Remove-Item $dest -Recurse -Force}; Expand-Archive -Path $zip -DestinationPath $dest -Force; $exe=Get-ChildItem -Path $dest -Filter tabby.exe -Recurse | Select-Object -First 1; if(-not $exe){throw 'tabby.exe not found in package'}; $env:TABBY_ROOT=Join-Path $env:USERPROFILE '${TLINK_AI_FOLDER}'; $config=Join-Path $env:TABBY_ROOT 'config.toml'; $serveArgs=if(Test-Path $config){'serve --host 127.0.0.1'}else{'serve --model ${completion} --chat-model ${chat} --host 127.0.0.1'}; Start-Process -FilePath $exe.FullName -ArgumentList $serveArgs -WindowStyle Hidden; Write-Output ('Tabby started from ' + $exe.FullName) }`;
}

/** The systems Install by hand has commands for. */
export type TabbyInstallSystem = 'mac' | 'linux' | 'windows';

/** The Install by hand system for Node's process.platform (anything not macOS or Windows gets the Linux commands). */
export function tabbyInstallSystemFor(platform: string): TabbyInstallSystem {
    if (platform === 'darwin') {
        return 'mac';
    }
    if (platform === 'win32') {
        return 'windows';
    }
    return 'linux';
}

/**
 * The server's Linux downloads (x86-64 only): a folder holding `tabby` and
 * the `llama-server` it runs next to it. The NVIDIA build needs the NVIDIA
 * driver and the CUDA 12 runtime.
 */
export const TABBY_LINUX_DOWNLOADS = {
    cpu: 'https://github.com/TabbyML/tabby/releases/latest/download/tabby_x86_64-manylinux_2_28.tar.gz',
    nvidia: 'https://github.com/TabbyML/tabby/releases/latest/download/tabby_x86_64-manylinux_2_28-cuda123.tar.gz',
};

/** Linux without Docker: download the server into ~/tabby. */
export function tabbyLinuxInstallCommand(nvidia: boolean): string {
    const url = nvidia ? TABBY_LINUX_DOWNLOADS.nvidia : TABBY_LINUX_DOWNLOADS.cpu;
    return `mkdir -p ~/tabby && curl -fL ${url} | tar -xz -C ~/tabby --strip-components=1`;
}

/** Linux without Docker: start the downloaded server in the background with the picked models, its data in ~/.tlinkAI; its output goes to ~/tabby/server.log. */
export function tabbyLinuxStartCommand(models: { completionModel: string; chatModel: string }, nvidia: boolean): string {
    const completion = commandModel(models.completionModel, DEFAULT_TABBY_COMPLETION_MODEL);
    const chat = commandModel(models.chatModel, DEFAULT_TABBY_CHAT_MODEL);
    const device = nvidia ? ' --device cuda' : '';
    return `TABBY_ROOT=~/${TLINK_AI_FOLDER} nohup ~/tabby/tabby serve --model ${completion} --chat-model ${chat}${device} > ~/tabby/server.log 2>&1 &`;
}

/** Another Mac (after `brew install tabbyml/tabby/tabby`): start the server in the background with the picked models, on Apple silicon's GPU, its data in ~/.tlinkAI. */
export function tabbyMacStartCommand(models: { completionModel: string; chatModel: string }): string {
    const completion = commandModel(models.completionModel, DEFAULT_TABBY_COMPLETION_MODEL);
    const chat = commandModel(models.chatModel, DEFAULT_TABBY_CHAT_MODEL);
    return `TABBY_ROOT=~/${TLINK_AI_FOLDER} nohup tabby serve --model ${completion} --chat-model ${chat} --device metal > ~/Library/Logs/tabby-server.log 2>&1 &`;
}
