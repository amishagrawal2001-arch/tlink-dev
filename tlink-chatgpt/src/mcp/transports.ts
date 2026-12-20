import { ChildProcessWithoutNullStreams, execFile, spawn } from 'child_process'
import * as http from 'http'
import * as https from 'https'
import * as os from 'os'

import { withBundledUv } from './bundledUv'
import { SseParser } from './sse'
import { JsonRpcMessage } from './types'

/** How an MCP client talks to one server. */
export interface McpTransport {
    /** Starts it; server messages go to onMessage, and onClose fires once when it ends. */
    start: (onMessage: (message: JsonRpcMessage) => void, onClose: (reason: string) => void) => Promise<void>
    send: (message: JsonRpcMessage) => Promise<void>
    close: () => Promise<void>
    /** After initialize: the protocol version to announce on later requests (HTTP). */
    setProtocolVersion?: (version: string) => void
    /** Recent diagnostic output (a stdio server's stderr), for error messages. */
    diagnostics: () => string
}

type StopSignal = 'SIGTERM' | 'SIGKILL'

/** The user's shell (an unset or empty SHELL means /bin/sh), and cmd.exe on Windows. */
function userShell (): string {
    if (process.platform === 'win32') {
        return process.env.ComSpec?.trim() ? process.env.ComSpec : 'cmd.exe'
    }
    return process.env.SHELL?.trim() ? process.env.SHELL : '/bin/sh'
}

function readBody (response: http.IncomingMessage, limit: number): Promise<string> {
    return new Promise((resolve, reject) => {
        let text = ''
        response.setEncoding('utf8')
        response.on('data', (chunk: string) => {
            if (text.length < limit) {
                text += chunk
            }
        })
        response.on('end', () => resolve(text.slice(0, limit)))
        response.on('error', reject)
    })
}

const DIAGNOSTIC_LINES = 30

function parseMessages (text: string): JsonRpcMessage[] {
    const parsed = JSON.parse(text)
    return (Array.isArray(parsed) ? parsed : [parsed]).filter(item => item && typeof item === 'object')
}

let loginPathPromise: Promise<string> | null = null

/**
 * Windows: the PATH a new terminal gets (`fresh`: the machine's, then the
 * user's), then the app's own folders it doesn't have; each folder once,
 * compared without case or a trailing backslash.
 */
export function mergeWindowsPath (fresh: string, current: string): string {
    const seen = new Set<string>()
    const folders: string[] = []
    for (const folder of [...fresh.split(';'), ...current.split(';')]) {
        const trimmed = folder.trim()
        const key = trimmed.replace(/[\\/]+$/, '').toLowerCase()
        if (trimmed && !seen.has(key)) {
            seen.add(key)
            folders.push(trimmed)
        }
    }
    return folders.join(';')
}

/**
 * Windows: the machine's and the user's PATH as they are now. The app's own
 * is what it started with, so Node.js or uv installed since were not found
 * until the app restarted.
 */
function resolveWindowsPath (): Promise<string> {
    return new Promise(resolve => {
        const fallback = process.env.PATH ?? ''
        const read = (scope: string) => `[Environment]::GetEnvironmentVariable('Path','${scope}')`
        try {
            execFile('powershell.exe', [
                '-NoProfile', '-NonInteractive', '-Command', `${read('Machine')} + ';' + ${read('User')}`,
            ], { windowsHide: true, timeout: 5000 }, (error, stdout) => {
                resolve(error ? fallback : mergeWindowsPath(String(stdout).trim(), fallback))
            })
        } catch {
            resolve(fallback)
        }
    })
}

/**
 * The PATH of the user's login shell. An app started from the Dock or
 * Finder gets a minimal PATH without Homebrew, nvm or ~/.local/bin, where
 * `npx`, `uvx` and MCP servers usually live. Windows: the PATH from its
 * settings (resolveWindowsPath).
 */
export function resolveLoginPath (): Promise<string> {
    if (process.platform === 'win32') {
        loginPathPromise ??= resolveWindowsPath()
        return loginPathPromise
    }
    loginPathPromise ??= new Promise(resolve => {
        const fallback = process.env.PATH ?? ''
        const marker = '__TLINK_MCP_PATH__'
        const pattern = new RegExp(`${marker}(.*)${marker}`)
        // stdin closed (an rc file that reads it can't wait for input), its
        // own process group, and a hard 5 s limit with SIGKILL: an
        // interactive zsh ignores SIGTERM, and a hang here would block every
        // agent run.
        let output = ''
        let done = false
        let child: ReturnType<typeof spawn> | null = null
        const finish = (path: string) => {
            if (done) {
                return
            }
            done = true
            // Only with a pid: a shell that didn't start has none, and
            // kill(-0) would have killed the app's own process group.
            const pid = child?.pid
            if (pid) {
                try {
                    process.kill(-pid, 'SIGKILL')
                } catch {
                    // Already gone.
                }
            }
            resolve(path)
        }
        try {
            child = spawn(userShell(), ['-ilc', `printf '${marker}%s${marker}' "$PATH"`], {
                env: process.env,
                detached: true,
                stdio: ['ignore', 'pipe', 'ignore'],
            })
        } catch {
            finish(fallback)
            return
        }
        // finish() ignores repeat calls, so this needn't be cleared. In Node
        // (tests) it's unref'd so it doesn't keep the process alive; the
        // renderer's setTimeout returns a plain number, without unref.
        const timer = setTimeout(() => finish(fallback), 5000) as unknown as { unref?: () => void }
        timer.unref?.()
        child.stdout?.setEncoding('utf8')
        child.stdout?.on('data', (chunk: string) => {
            output += chunk
            const match = pattern.exec(output)
            if (match?.[1]) {
                finish(match[1])
            }
        })
        child.on('error', () => finish(fallback))
        child.on('exit', () => finish(pattern.exec(output)?.[1] ?? fallback))
    })
    return loginPathPromise
}

/**
 * Forget the login shell's PATH, so the next lookup reads it again: after
 * the user installs Node.js or uv, picking a ready-made server finds it
 * without restarting the app. Servers already running keep theirs.
 */
export function forgetLoginPath (): void {
    loginPathPromise = null
}

/** What `--version` prints: "v24.1.0" for node, "uvx 0.13.9 (…)" for uvx. */
const VERSION_OUTPUT: Record<'node' | 'uvx', RegExp> = {
    node: /^v\d+\./,
    uvx: /^\S*uv\S* \d+\.\d+/,
}

/**
 * `node --version` or `uvx --version` on the PATH `npx` and `uvx` servers
 * get (the login shell's, then the app's own uv), its first line, or null
 * when the program isn't there.
 */
export async function findProgramVersion (program: 'node' | 'uvx', path?: string): Promise<string | null> {
    const searchPath = withBundledUv(path ?? await resolveLoginPath())
    return new Promise(resolve => {
        execFile(program, ['--version'], { env: { ...process.env, PATH: searchPath }, timeout: 5000, windowsHide: true }, (error, stdout) => {
            const version = String(stdout).trim().split('\n')[0].trim()
            resolve(!error && VERSION_OUTPUT[program].test(version) ? version : null)
        })
    })
}

/** `node --version` (e.g. "v24.1.0") on the login shell's PATH, or null. */
export function findNodeVersion (path?: string): Promise<string | null> {
    return findProgramVersion('node', path)
}

export interface StdioOptions {
    /** The command line, run by the shell. */
    command: string
    env: Record<string, string>
    cwd?: string
    /** PATH to run it with (default: the login shell's). The app's own uv is added last either way. */
    path?: string
}

/** A local server AI Chat starts; newline-delimited JSON-RPC on stdin/stdout (MCP stdio). */
export class StdioTransport implements McpTransport {
    private child?: ChildProcessWithoutNullStreams
    private stdoutBuffer = ''
    private stderrLines: string[] = []
    private closed = false

    constructor (private options: StdioOptions) { }

    async start (onMessage: (message: JsonRpcMessage) => void, onClose: (reason: string) => void): Promise<void> {
        const windows = process.platform === 'win32'
        const path = withBundledUv(this.options.path ?? await resolveLoginPath())
        const child = spawn(userShell(), windows ? ['/d', '/s', '/c', `"${this.options.command}"`] : ['-c', this.options.command], {
            cwd: this.options.cwd ?? os.homedir(),
            env: { ...process.env, ...path ? { PATH: path } : {}, ...this.options.env },
            // Its own process group, so closing it also stops what the shell started (npx → node).
            detached: !windows,
            windowsHide: true,
            windowsVerbatimArguments: windows,
            stdio: ['pipe', 'pipe', 'pipe'],
        })
        this.child = child
        child.stdout.setEncoding('utf8')
        child.stderr.setEncoding('utf8')
        child.stdout.on('data', (chunk: string) => {
            this.stdoutBuffer += chunk
            let newline = this.stdoutBuffer.indexOf('\n')
            while (newline >= 0) {
                const line = this.stdoutBuffer.slice(0, newline).trim()
                this.stdoutBuffer = this.stdoutBuffer.slice(newline + 1)
                if (line) {
                    try {
                        parseMessages(line).forEach(onMessage)
                    } catch {
                        // Not JSON-RPC: a server logging to stdout. Keep it for diagnostics.
                        this.note(line)
                    }
                }
                newline = this.stdoutBuffer.indexOf('\n')
            }
        })
        child.stderr.on('data', (chunk: string) => chunk.split(/\r?\n/).forEach(line => this.note(line)))
        // A server that exits while a write is pending raises EPIPE here.
        child.stdin.on('error', () => null)
        const finish = (reason: string) => {
            if (!this.closed) {
                this.closed = true
                onClose(reason)
            }
        }
        child.on('exit', (code, signal) => finish(signal ? `stopped (${signal})` : `exited with code ${code ?? '?'}`))
        await new Promise<void>((resolve, reject) => {
            child.once('spawn', () => resolve())
            child.once('error', error => {
                finish(`couldn't start: ${error.message}`)
                reject(error)
            })
        })
    }

    async send (message: JsonRpcMessage): Promise<void> {
        if (!this.child || this.closed) {
            throw new Error('The server is not running.')
        }
        this.child.stdin.write(`${JSON.stringify(message)}\n`)
    }

    /** Close stdin, then SIGTERM, then SIGKILL (the MCP stdio shutdown order). */
    async close (): Promise<void> {
        const { child } = this
        if (!child || this.closed) {
            return
        }
        child.stdin.end()
        const exited = new Promise<void>(resolve => child.once('exit', () => resolve()))
        // True once it has exited, false after `ms`; the timer doesn't outlive the wait.
        const wait = (ms: number) => new Promise<boolean>(resolve => {
            const timer = setTimeout(() => resolve(false), ms)
            void exited.then(() => {
                clearTimeout(timer)
                resolve(true)
            })
        })
        if (await wait(1500)) {
            return
        }
        this.kill('SIGTERM')
        if (!await wait(3000)) {
            this.kill('SIGKILL')
        }
    }

    /** Synchronous stop, for the window closing. */
    killNow (): void {
        if (this.child && !this.closed) {
            this.kill('SIGTERM')
        }
    }

    diagnostics (): string {
        return this.stderrLines.join('\n')
    }

    private kill (signal: StopSignal): void {
        const pid = this.child?.pid
        if (!pid) {
            return
        }
        try {
            if (process.platform === 'win32') {
                // Without a listener, a taskkill that can't start would throw in the app.
                spawn('taskkill', ['/pid', String(pid), '/t', '/f'], { windowsHide: true })
                    .on('error', () => this.child?.kill(signal))
            } else {
                process.kill(-pid, signal)
            }
        } catch {
            this.child?.kill(signal)
        }
    }

    private note (line: string): void {
        if (line.trim()) {
            this.stderrLines.push(line.trimEnd())
            this.stderrLines = this.stderrLines.slice(-DIAGNOSTIC_LINES)
        }
    }
}

export interface HttpOptions {
    url: string
    headers: Record<string, string>
}

/**
 * A running server's URL, over MCP Streamable HTTP: each message is a POST,
 * answered with JSON or an event stream. Node's http(s) rather than fetch,
 * so a local server without CORS headers still works.
 */
export class HttpTransport implements McpTransport {
    private sessionId?: string
    private protocolVersion?: string
    private onMessage?: (message: JsonRpcMessage) => void
    private onClose?: (reason: string) => void
    private lastError = ''

    constructor (private options: HttpOptions) { }

    async start (onMessage: (message: JsonRpcMessage) => void, onClose: (reason: string) => void): Promise<void> {
        new URL(this.options.url)
        this.onMessage = onMessage
        this.onClose = onClose
    }

    setProtocolVersion (version: string): void {
        this.protocolVersion = version
    }

    async send (message: JsonRpcMessage): Promise<void> {
        let response: http.IncomingMessage | null = null
        try {
            response = await this.request('POST', JSON.stringify(message), {
                'Content-Type': 'application/json',
                Accept: 'application/json, text/event-stream',
            })
        } catch (error) {
            // Server unreachable: end this connection, so the next use opens
            // a new one (and a new session) instead of reusing a dead one.
            this.lastError = error instanceof Error ? error.message : String(error)
            this.onClose?.(`unreachable: ${this.lastError}`)
            throw error
        }
        const sessionId = response.headers['mcp-session-id']
        if (typeof sessionId === 'string' && sessionId) {
            this.sessionId = sessionId
        }
        const status = response.statusCode ?? 0
        if (status >= 400) {
            const text = (await readBody(response, 2000)).trim()
            this.lastError = `HTTP ${status}${text ? `: ${text}` : ''}`
            // The session ended on the server (it restarted, or expired it):
            // the spec says to start a new one.
            if (status === 404 && this.sessionId) {
                this.onClose?.('the server ended the session')
            }
            throw new Error(this.lastError)
        }
        if (status === 202 || status === 204) {
            response.resume()
            return
        }
        const type = String(response.headers['content-type'] ?? '')
        if (type.includes('text/event-stream')) {
            // Read the stream in the background; the reply arrives as an event.
            const parser = new SseParser()
            response.setEncoding('utf8')
            const deliver = (events: { data: string }[]) => events.forEach(event => {
                try {
                    parseMessages(event.data).forEach(item => this.onMessage?.(item))
                } catch {
                    // Not JSON (keep-alive data etc.).
                }
            })
            response.on('data', (chunk: string) => deliver(parser.feed(chunk)))
            response.on('end', () => deliver(parser.end()))
            response.on('error', error => {
                this.lastError = error.message
            })
            return
        }
        const text = await readBody(response, 50_000_000)
        if (text.trim()) {
            parseMessages(text).forEach(item => this.onMessage?.(item))
        }
    }

    async close (): Promise<void> {
        if (this.sessionId) {
            try {
                (await this.request('DELETE')).resume()
            } catch {
                // Best effort: the server ends idle sessions anyway.
            }
        }
    }

    diagnostics (): string {
        return this.lastError
    }

    private request (method: string, body?: string, extra: Record<string, string> = {}): Promise<http.IncomingMessage> {
        const url = new URL(this.options.url)
        const lib = url.protocol === 'https:' ? https : http
        const headers: Record<string, string> = { ...this.options.headers, ...extra }
        if (this.sessionId) {
            headers['Mcp-Session-Id'] = this.sessionId
        }
        if (this.protocolVersion) {
            headers['MCP-Protocol-Version'] = this.protocolVersion
        }
        return new Promise((resolve, reject) => {
            const request = lib.request(url, { method, headers }, resolve)
            request.on('error', reject)
            // No bytes for this long: the server is gone (tool calls have their own, longer limit).
            request.setTimeout(300_000, () => request.destroy(new Error('No response from the server.')))
            if (body !== undefined) {
                request.write(body)
            }
            request.end()
        })
    }
}
