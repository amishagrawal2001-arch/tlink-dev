import { app, ipcMain } from 'electron'
import * as fs from 'fs'
import * as path from 'path'
import * as http from 'http'
import { spawn, spawnSync, type ChildProcess } from 'child_process'

function parseBool (value: string | undefined, fallback: boolean): boolean {
    if (value === undefined) {
        return fallback
    }
    const lowered = value.toLowerCase()
    if (['1', 'true', 'yes', 'on'].includes(lowered)) {
        return true
    }
    if (['0', 'false', 'no', 'off'].includes(lowered)) {
        return false
    }
    return fallback
}

function getNumber (value: string | undefined, fallback: number): number {
    if (!value) {
        return fallback
    }
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : fallback
}

// qwen2.5-coder:3b is ~2 GB vs llama3.1:8b's ~4.7 GB. Smaller first-run
// download, strong at terminal/code tasks — NexTerm's audience. Users
// can override via TLINK_OLLAMA_MODEL or pick a bigger model in-app
// after the first pull completes.
const DEFAULT_MODEL = process.env.TLINK_OLLAMA_MODEL ?? 'qwen2.5-coder:3b'
// Ollama's own address, the one every Ollama profile in AI settings and AI Chat
// uses (a setting that moved only this server left the app unable to find it).
const DEFAULT_HOST = '127.0.0.1:11434'
const AUTO_PULL = parseBool(process.env.TLINK_OLLAMA_AUTO_PULL, true)
const START_TIMEOUT_MS = getNumber(process.env.TLINK_OLLAMA_START_TIMEOUT_MS, 15000)

function sleep (ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms))
}

function buildOllamaUrl (pathName: string): URL {
    const base = DEFAULT_HOST.startsWith('http') ? DEFAULT_HOST : `http://${DEFAULT_HOST}`
    return new URL(pathName, base)
}

async function fetchTags (): Promise<{ models?: { name: string }[] } | null> {
    const url = buildOllamaUrl('/api/tags')
    return new Promise(resolve => {
        const req = http.request(url, { method: 'GET' }, res => {
            let data = ''
            res.on('data', chunk => {
                data += chunk
            })
            res.on('end', () => {
                if (res.statusCode && res.statusCode >= 200 && res.statusCode < 300) {
                    try {
                        resolve(JSON.parse(data))
                        return
                    } catch {}
                }
                resolve(null)
            })
        })
        req.on('error', () => resolve(null))
        req.setTimeout(1500, () => {
            req.destroy()
            resolve(null)
        })
        req.end()
    })
}

let started = false
let ollamaProcess: ChildProcess | null = null
let pullInProgress = false

function getBundledOllamaDir (): string | null {
    if (app.isPackaged) {
        const dir = path.join(process.resourcesPath, 'ollama')
        return fs.existsSync(dir) ? dir : null
    }
    const devDir = process.env.TLINK_OLLAMA_DIR ?? path.join(app.getAppPath(), '..', 'extras-ollama')
    return fs.existsSync(devDir) ? devDir : null
}

function getModelDir (): string {
    // Use Ollama's standard location (~/.ollama/models) rather than an
    // app-isolated dir. Two reasons:
    //   1. Nuking the Electron profile shouldn't delete multi-GB model
    //      downloads — users who clear app state to troubleshoot UI
    //      shouldn't lose their models.
    //   2. A system-installed Ollama (Homebrew / Ollama.app / apt) and
    //      the bundled binary share the same cache. One `ollama pull`
    //      from any source benefits both; `ollama list` outside the app
    //      matches what the sidebar sees.
    // Override via TLINK_OLLAMA_MODEL_DIR when a user really wants an
    // app-isolated store.
    const envOverride = process.env.TLINK_OLLAMA_MODEL_DIR
    if (envOverride) {
        return envOverride
    }
    // Where the user keeps their own Ollama's models (OLLAMA_MODELS): the
    // same models, and a pull doesn't fill the wrong disk.
    if (process.env.OLLAMA_MODELS?.trim()) {
        return process.env.OLLAMA_MODELS.trim()
    }
    return path.join(app.getPath('home'), '.ollama', 'models')
}

function buildOllamaEnv (modelDir: string) {
    return {
        ...process.env,
        OLLAMA_HOST: DEFAULT_HOST,
        OLLAMA_MODELS: modelDir,
    }
}

function findBundledOllamaBinary (): string | null {
    const baseDir = getBundledOllamaDir()
    if (!baseDir) {
        return null
    }

    const candidates: string[] = []
    if (process.platform === 'darwin') {
        candidates.push(
            path.join(baseDir, 'mac', 'ollama'),
            path.join(baseDir, 'ollama'),
        )
    } else if (process.platform === 'win32') {
        candidates.push(
            path.join(baseDir, 'windows', 'ollama.exe'),
            path.join(baseDir, 'ollama.exe'),
        )
    } else {
        candidates.push(
            // bin/ + lib/ollama/ (llama-server), the archive's layout: Ollama looks in ../lib/ollama.
            path.join(baseDir, 'linux', 'bin', 'ollama'),
            path.join(baseDir, 'linux', 'ollama'),
            path.join(baseDir, 'ollama'),
        )
    }

    for (const candidate of candidates) {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
            if (process.platform !== 'win32') {
                try {
                    fs.chmodSync(candidate, 0o755)
                } catch {}
            }
            return candidate
        }
    }

    return null
}

function isFile (candidate: string): boolean {
    try {
        return fs.statSync(candidate).isFile()
    } catch {
        return false
    }
}

/**
 * An Ollama installed on this computer (the Ollama app, Homebrew, the
 * Linux install script). It has the GPU backends the bundled copy leaves
 * out (scripts/fetch-ollama.mjs), so it is started in preference when
 * nothing answers yet.
 */
function findInstalledOllamaBinary (): string | null {
    const home = app.getPath('home')
    const localAppData = process.env.LOCALAPPDATA ?? path.join(home, 'AppData', 'Local')
    const candidates: Record<string, string[]> = {
        win32: [path.join(localAppData, 'Programs', 'Ollama', 'ollama.exe')],
        darwin: [
            '/Applications/Ollama.app/Contents/Resources/ollama',
            path.join(home, 'Applications', 'Ollama.app', 'Contents', 'Resources', 'ollama'),
            '/opt/homebrew/bin/ollama',
            '/usr/local/bin/ollama',
        ],
        linux: ['/usr/local/bin/ollama', '/usr/bin/ollama'],
    }
    return (candidates[process.platform] ?? candidates.linux).find(isFile) ?? null
}

/**
 * End the Ollama this app started. On Windows with the model runner it
 * started (llama-server.exe), which Windows doesn't end with its parent
 * and which keeps the app's files locked for an update. Elsewhere Ollama
 * ends its runners itself on SIGTERM.
 */
function stopOllama (): void {
    const child = ollamaProcess
    if (!child || child.exitCode !== null || child.signalCode !== null) {
        return
    }
    if (process.platform === 'win32' && child.pid) {
        try {
            const result = spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true, timeout: 5000 })
            if (result.status === 0) {
                return
            }
        } catch {}
    }
    try {
        child.kill()
    } catch {}
}

let stopRegistered = false

function stopWithApp (): void {
    if (stopRegistered) {
        return
    }
    stopRegistered = true
    // After every window has closed: a quit cancelled at a "still running,
    // close?" prompt leaves the app, and so its Ollama, running.
    app.on('will-quit', stopOllama)
    // app.exit() (Restart the app, the vault's Quit) skips the quit events;
    // without this its Ollama ran on, orphaned, until the computer restarted.
    process.on('exit', stopOllama)
}

function startOllama (binary: string, modelDir: string): void {
    console.log('[ollama] starting', binary)
    const env = buildOllamaEnv(modelDir)
    // Keep stderr piped so a crash shows up in the main-process log instead
    // of failing silently. The first real symptom of a silent failure is the
    // renderer getting ECONNREFUSED on localhost:11434 with no server-side
    // explanation — not helpful for anyone debugging on a user box.
    ollamaProcess = spawn(binary, ['serve'], {
        env,
        stdio: ['ignore', 'ignore', 'pipe'],
        // Windows: no console window for ollama.exe (closing it ended the server).
        windowsHide: true,
    })

    ollamaProcess.stderr?.on('data', (chunk: Buffer) => {
        const text = chunk.toString().trim()
        if (text) {
            console.warn('[ollama]', text)
        }
    })

    ollamaProcess.on('error', (err: Error) => {
        console.warn('[ollama] spawn error:', err.message)
    })

    ollamaProcess.on('exit', (code, signal) => {
        if (code !== null && code !== 0) {
            console.warn(`[ollama] exited with code ${code}`)
        } else if (signal) {
            console.warn(`[ollama] killed by signal ${signal}`)
        }
        ollamaProcess = null
    })

    stopWithApp()
}

async function ensureModelAvailable (model: string, binary: string, modelDir: string): Promise<void> {
    if (pullInProgress) {
        return
    }
    pullInProgress = true
    try {
        const tags = await fetchTags()
        if (tags?.models?.some(entry => entry.name === model)) {
            return
        }
        const env = buildOllamaEnv(modelDir)
        const pull = spawn(binary, ['pull', model], { env, stdio: 'ignore', windowsHide: true })
        await new Promise<void>(resolve => {
            pull.on('exit', () => resolve())
            pull.on('error', () => resolve())
        })
    } finally {
        pullInProgress = false
    }
}

async function probeOllama (): Promise<boolean> {
    const tags = await fetchTags()
    return !!tags
}

async function waitForOllama (timeoutMs: number): Promise<boolean> {
    const start = Date.now()
    while (Date.now() - start < timeoutMs) {
        if (await probeOllama()) {
            return true
        }
        await sleep(500)
    }
    return false
}

async function startBundledOllama (): Promise<void> {
    // Only builds that bundle Ollama start one (the lean installer leaves Ollama to the user).
    const bundled = findBundledOllamaBinary()
    if (!bundled) {
        return
    }
    const binary = findInstalledOllamaBinary() ?? bundled

    const modelDir = getModelDir()
    fs.mkdirSync(modelDir, { recursive: true })

    const running = await probeOllama()
    if (!running) {
        startOllama(binary, modelDir)
    }

    const ready = await waitForOllama(START_TIMEOUT_MS)
    if (!ready || !AUTO_PULL) {
        return
    }

    void ensureModelAvailable(DEFAULT_MODEL, binary, modelDir)
}

export function ensureBundledOllama (): void {
    if (started) {
        return
    }
    started = true
    void startBundledOllama().catch(err => {
        console.warn('Ollama init failed', err)
    })
}

/**
 * AI settings → Ollama → Start: in a build with Ollama, start it the way the
 * app does at launch (an installed Ollama first, else the built-in one), so it
 * stops with the app. `bundled: false` (the lean build) leaves Start to look
 * for an installed Ollama itself.
 */
export function registerOllamaIpc (): void {
    ipcMain.handle('ollama:start-bundled', () => {
        if (!findBundledOllamaBinary()) {
            return { bundled: false }
        }
        void startBundledOllama().catch(err => {
            console.warn('Ollama start failed', err)
        })
        return { bundled: true }
    })
}
