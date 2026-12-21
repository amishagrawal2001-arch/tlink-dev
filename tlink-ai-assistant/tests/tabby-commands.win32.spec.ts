/**
 * The Windows server commands, run the way the settings page runs them
 * (Node spawn with shell: true → cmd.exe → PowerShell) against a fake
 * tabby.exe that writes down its arguments and its TABBY_ROOT. Windows only: CI runs it in
 * the Windows build job; elsewhere it's skipped.
 */
import { spawn, spawnSync } from 'child_process'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import {
    dockerDesktopStartCommand,
    dockerInfoProbeCommand,
    isWindowsTabbyMissing,
    TABBY_DOCKER_MARKER,
    tabbyDownloadCommand,
    tabbyRestartCommand,
    tabbyStartCommand,
    tabbyStopCommand,
} from '../src/utils/tabby-commands.utils'

const onWindows = process.platform === 'win32' ? describe : describe.skip

const FAKE_TABBY_SOURCE = `
using System;
using System.IO;
public static class FakeTabby {
    public static int Main(string[] args) {
        string log = Environment.GetEnvironmentVariable("FAKE_TABBY_LOG");
        if (log != null) {
            File.AppendAllText(log, String.Join(" ", args) + " | TABBY_ROOT=" + Environment.GetEnvironmentVariable("TABBY_ROOT") + Environment.NewLine);
        }
        string exit = Environment.GetEnvironmentVariable("FAKE_TABBY_EXIT");
        return exit == null ? 0 : Int32.Parse(exit);
    }
}`

// A model server that just waits: what the AI server and Ollama both start as llama-server.exe.
const FAKE_MODEL_SERVER_SOURCE = `
public static class FakeModelServer {
    public static void Main(string[] args) { System.Threading.Thread.Sleep(120000); }
}`

// A user name with an apostrophe, to check the PowerShell quoting of TABBY_ROOT.
const DATA = "C:\\Users\\o'brien\\.tlinkAI"
const serve = { platform: 'win32', arm64: false, completionModel: 'StarCoder-1B', chatModel: 'Qwen2-1.5B-Instruct', dataFolder: DATA }
const SERVE_ARGS = `serve --model StarCoder-1B --chat-model Qwen2-1.5B-Instruct --chat-device cpu --host 127.0.0.1 --port 8080 --device cpu | TABBY_ROOT=${DATA}`

/** A fake tabby.exe at `exePath`, built with the C# compiler Windows PowerShell has. */
function buildFakeTabby (exePath: string, code = FAKE_TABBY_SOURCE): void {
    fs.mkdirSync(path.dirname(exePath), { recursive: true })
    const source = path.join(path.dirname(exePath), `${path.basename(exePath, '.exe')}.cs`)
    fs.writeFileSync(source, code)
    const result = spawnSync('powershell', [
        '-NoProfile', '-Command',
        `Add-Type -TypeDefinition (Get-Content -Raw '${source}') -OutputAssembly '${exePath}' -OutputType ConsoleApplication`,
    ], { encoding: 'utf8' })
    if (result.status !== 0 || !fs.existsSync(exePath)) {
        throw new Error(`could not build the fake tabby.exe: ${result.stdout}${result.stderr}`)
    }
}

/** process.env with these variables replaced (Windows names are case-insensitive, so drop every spelling first). */
function envWith (vars: Record<string, string>): Record<string, string> {
    const names = Object.keys(vars).map(name => name.toUpperCase())
    const env: Record<string, string> = {}
    for (const [name, value] of Object.entries(process.env)) {
        if (value !== undefined && !names.includes(name.toUpperCase())) {
            env[name] = value
        }
    }
    return { ...env, ...vars }
}

function run (command: string, env: Record<string, string>): Promise<{ code: number | null, output: string }> {
    return new Promise((resolve, reject) => {
        const child = spawn(command, { shell: true, env })
        let output = ''
        child.stdout.on('data', chunk => { output += chunk })
        child.stderr.on('data', chunk => { output += chunk })
        child.on('error', reject)
        child.on('close', code => resolve({ code, output }))
    })
}

/** The fake's log once it has `lines` lines (Start-Process doesn't wait for it). */
async function logLines (log: string, lines: number): Promise<string[]> {
    for (let i = 0; i < 100; i++) {
        const text = fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : ''
        const got = text.split(/\r?\n/).filter(Boolean)
        if (got.length >= lines) {
            return got
        }
        await new Promise(r => setTimeout(r, 100))
    }
    return fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split(/\r?\n/).filter(Boolean) : []
}

/** Whether the process ends within `ms`. */
function endsWithin (child: ReturnType<typeof spawn>, ms: number): Promise<boolean> {
    if (child.exitCode !== null || child.signalCode !== null) {
        return Promise.resolve(true)
    }
    return new Promise(resolve => {
        const timer = setTimeout(() => resolve(false), ms)
        child.once('exit', () => { clearTimeout(timer); resolve(true) })
    })
}

onWindows('Windows server commands (cmd.exe → PowerShell, fake tabby.exe)', () => {
    jest.setTimeout(120000)

    let root: string
    let systemPath: string
    /** PATH without the folders that have `exe` (the Windows runner has Docker on PATH). */
    const pathWithout = (exe: string) => systemPath.split(';').filter(dir => dir && !fs.existsSync(path.join(dir, exe))).join(';')
    /** The commands look for a Docker install's container first: keep the runner's Docker out of the other tests. */
    const noDocker = () => pathWithout('docker.exe')
    beforeAll(() => {
        // The long form of the path (no RUNNER~1), as PowerShell prints it.
        root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'tlink-tabby-')))
        systemPath = Object.entries(process.env).find(([name]) => name.toUpperCase() === 'PATH')?.[1] ?? ''
    })
    afterAll(() => {
        fs.rmSync(root, { recursive: true, force: true })
    })

    test('no tabby.exe anywhere: the marker and exit 1, not a PowerShell error record', async () => {
        const env = envWith({ LOCALAPPDATA: path.join(root, 'empty'), PATH: noDocker() })
        for (const command of [tabbyStartCommand(serve), tabbyRestartCommand(serve), tabbyDownloadCommand('win32', 'StarCoder-1B', DATA)]) {
            const result = await run(command, env)
            expect(result.code).toBe(1)
            expect(isWindowsTabbyMissing(result.output)).toBe(true)
            expect(result.output).not.toContain('CategoryInfo')
        }
    })

    test('tabby.exe where Install via NexTerm (Windows package) unpacks it, not on PATH: download, start and restart use it', async () => {
        const localAppData = path.join(root, 'installed')
        const exe = path.join(localAppData, 'Tlink', 'Tabby', 'tabby_x86_64-windows-msvc-cpu', 'tabby.exe')
        buildFakeTabby(exe)
        const log = path.join(root, 'installed.log')
        const env = envWith({ LOCALAPPDATA: localAppData, PATH: noDocker(), FAKE_TABBY_LOG: log })

        const download = await run(tabbyDownloadCommand('win32', 'Qwen2.5-Coder-3B', DATA), env)
        expect(download.code).toBe(0)
        expect(isWindowsTabbyMissing(download.output)).toBe(false)
        expect(await logLines(log, 1)).toEqual([`download --model Qwen2.5-Coder-3B | TABBY_ROOT=${DATA}`])

        const start = await run(tabbyStartCommand(serve), env)
        expect(start.code).toBe(0)
        expect(start.output.trim()).toBe(`Started the AI server: ${exe}`)
        expect((await logLines(log, 2))[1]).toBe(SERVE_ARGS)

        const restart = await run(tabbyRestartCommand(serve), env)
        expect(restart.code).toBe(0)
        expect(restart.output.trim()).toBe(`Restarted the AI server: ${exe}`)
        expect((await logLines(log, 3))[2]).toBe(SERVE_ARGS)
    })

    test('tabby.exe on PATH comes first', async () => {
        const localAppData = path.join(root, 'both')
        buildFakeTabby(path.join(localAppData, 'Tlink', 'Tabby', 'tabby.exe'))
        const onPath = path.join(root, 'on-path', 'tabby.exe')
        buildFakeTabby(onPath)
        const env = envWith({ LOCALAPPDATA: localAppData, PATH: `${path.dirname(onPath)};${noDocker()}`, FAKE_TABBY_LOG: path.join(root, 'both.log') })

        const start = await run(tabbyStartCommand(serve), env)
        expect(start.code).toBe(0)
        expect(start.output.trim()).toBe(`Started the AI server: ${onPath}`)
    })

    test('Stop and Restart end the AI server\'s model servers (any folder spelling), not Ollama\'s', async () => {
        const server = path.join(root, 'model-server', 'llama-server.exe')
        buildFakeTabby(server, FAKE_MODEL_SERVER_SOURCE)
        const home = path.join(root, 'home')
        const start = (model: string) => spawn(server, ['-m', model, '--port', '30888'], { stdio: 'ignore' })
        const tabbyModel = () => start(path.join(home, '.tlinkAI', 'models', 'TabbyML', 'StarCoder-1B', 'ggml', 'model-00001-of-00001.gguf'))
        const ollama = start(path.join(home, '.ollama', 'models', 'blobs', 'sha256-0123abcd'))
        try {
            const stopped = [tabbyModel(), start(`${home.replace(/\\/g, '/')}/.tabby/models/TabbyML/Qwen2-1.5B-Instruct/ggml/model-00001-of-00001.gguf`)]
            await new Promise(r => setTimeout(r, 1500))
            const stop = await run(tabbyStopCommand('win32'), envWith({ PATH: noDocker() }))
            expect(stop.output.trim()).toBe('Stop command sent to the AI server.')
            for (const child of stopped) {
                expect(await endsWithin(child, 10000)).toBe(true)
            }
            expect(await endsWithin(ollama, 2000)).toBe(false)

            const localAppData = path.join(root, 'restart')
            buildFakeTabby(path.join(localAppData, 'Tlink', 'Tabby', 'tabby.exe'))
            const left = tabbyModel()
            await new Promise(r => setTimeout(r, 1500))
            const restart = await run(tabbyRestartCommand(serve), envWith({ LOCALAPPDATA: localAppData, PATH: noDocker(), FAKE_TABBY_LOG: path.join(root, 'restart.log') }))
            expect(restart.code).toBe(0)
            expect(await endsWithin(left, 10000)).toBe(true)
            expect(await endsWithin(ollama, 2000)).toBe(false)
        } finally {
            ollama.kill()
        }
    })

    test('Stop ends the AI server (tabby.exe serve), not another program called tabby.exe (the Tabby terminal is one)', async () => {
        const exe = path.join(root, 'sleepy', 'tabby.exe')
        buildFakeTabby(exe, FAKE_MODEL_SERVER_SOURCE)
        const server = spawn(exe, ['serve', '--model', 'StarCoder-1B', '--port', '30889'], { stdio: 'ignore' })
        const terminal = spawn(exe, [], { stdio: 'ignore' })
        try {
            await new Promise(r => setTimeout(r, 1500))
            const stop = await run(tabbyStopCommand('win32'), envWith({ PATH: pathWithout('docker.exe') }))
            expect(stop.output.trim()).toBe('Stop command sent to the AI server.')
            expect(await endsWithin(server, 10000)).toBe(true)
            expect(await endsWithin(terminal, 2000)).toBe(false)
        } finally {
            terminal.kill()
            server.kill()
        }
    })

    test('a Docker install: Start, Stop, Restart and model downloads act on its container', async () => {
        const docker = path.join(root, 'fake-docker', 'docker.exe')
        buildFakeTabby(docker)
        const log = path.join(root, 'fake-docker.log')
        const env = envWith({ LOCALAPPDATA: path.join(root, 'empty'), PATH: `${path.dirname(docker)};${pathWithout('docker.exe')}`, FAKE_TABBY_LOG: log })
        for (const command of [tabbyStartCommand(serve), tabbyStopCommand('win32'), tabbyRestartCommand(serve)]) {
            const result = await run(command, env)
            expect(result.code).toBe(0)
            expect(result.output.trim()).toBe(TABBY_DOCKER_MARKER)
        }
        const download = await run(tabbyDownloadCommand('win32', 'StarCoder-1B', DATA), env)
        expect(download.code).toBe(0)
        expect((await logLines(log, 8)).map(line => line.replace(/ \| TABBY_ROOT=.*$/, ''))).toEqual([
            'container inspect tabby', 'start tabby',
            'container inspect tabby', 'stop tabby',
            'container inspect tabby', 'restart tabby',
            'container inspect tabby', 'exec tabby tabby download --model StarCoder-1B',
        ])
    })

    test('Docker probe: finds docker.exe in Docker Desktop\'s folder when it isn\'t on PATH (a folder with a space)', async () => {
        // The per-user install folder: a ProgramFiles set here doesn't reach PowerShell (Windows fills it in again
        // for 64-bit programs), so the Program Files folder is only checked as text in tabby-commands.spec.ts.
        const localAppData = path.join(root, 'Local App Data')
        buildFakeTabby(path.join(localAppData, 'Programs', 'Docker', 'Docker', 'resources', 'bin', 'docker.exe'))
        const log = path.join(root, 'docker-probe.log')
        // Only Windows and PowerShell on PATH, minus any docker there: the runner has a docker of its own.
        const windir = process.env.SystemRoot ?? 'C:\\Windows'
        const bare = [path.join(windir, 'System32'), path.join(windir, 'System32', 'WindowsPowerShell', 'v1.0')]
            .filter(dir => !fs.readdirSync(dir).some(name => /^docker\.(exe|cmd|bat|com|ps1)$/i.test(name)))
            .join(';')
        const env = envWith({ LOCALAPPDATA: localAppData, PATH: bare, FAKE_TABBY_LOG: log })
        // What PowerShell itself calls docker here, shown if the test fails.
        const found = (await run('powershell -NoProfile -Command "Get-Command docker -All -ErrorAction SilentlyContinue | ForEach-Object { [string]$_.CommandType + \' \' + $_.Source }"', env)).output.trim()
        const result = await run(dockerInfoProbeCommand('win32'), env)
        expect({ found, result, log: await logLines(log, 1) }).toEqual({ found, result: { code: 0, output: expect.any(String) }, log: [expect.stringMatching(/^info \| /)] })
    })

    test('Docker Desktop start: finds it where a per-user install puts it', async () => {
        const localAppData = path.join(root, 'per-user')
        const desktop = path.join(localAppData, 'Programs', 'Docker', 'Docker', 'Docker Desktop.exe')
        buildFakeTabby(desktop)
        const log = path.join(root, 'desktop.log')
        const result = await run(dockerDesktopStartCommand('win32') as string, envWith({ ProgramFiles: path.join(root, 'no-program-files'), LOCALAPPDATA: localAppData, PATH: noDocker(), FAKE_TABBY_LOG: log }))
        expect(result.code).toBe(0)
        expect(result.output.trim()).toBe(`Started Docker Desktop: ${desktop}`)
        expect(await logLines(log, 1)).toHaveLength(1)
    })

    test('a failing download passes its exit code on', async () => {
        const localAppData = path.join(root, 'failing')
        buildFakeTabby(path.join(localAppData, 'Tlink', 'Tabby', 'tabby.exe'))
        const env = envWith({ LOCALAPPDATA: localAppData, PATH: noDocker(), FAKE_TABBY_EXIT: '3' })
        const result = await run(tabbyDownloadCommand('win32', 'StarCoder-1B', DATA), env)
        expect(result.code).toBe(3)
        expect(isWindowsTabbyMissing(result.output)).toBe(false)
    })
})
