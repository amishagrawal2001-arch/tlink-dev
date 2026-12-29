import { Injectable } from '@angular/core'
import { EventEmitter } from 'events'
import * as childProcess from 'child_process'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { isEncryptedSecret, LogService, Logger } from 'tlink-core'
import {
    GnmiCapabilities,
    GnmiNotification,
    GnmiProfile,
    GnmiSetChange,
    GnmiSetResult,
    GnmiStreamMode,
} from '../api/interfaces'
import { GnmicDiscoveryService } from './gnmicDiscovery.service'
import { gnmicEnv } from './gnmicCredentials'
import { explainProblem, problemFromLog } from './problems'
import { GnmiChangeLogService, GnmiValueBefore } from './changeLog.service'
import { GnmiLoginService } from './login.service'
import {
    describeSetError,
    GnmiGetDataType,
    getArgs,
    notificationsFromEvent,
    parseGetResponse,
    parseSetResponse,
    setArgs,
    setEncoding,
    streamsConfig,
    validateSetChanges,
} from './gnmicOutput'

/** How long gnmic may take to end before it is made to. */
const KILL_AFTER_MS = 3000

/**
 * Top-level façade over `gnmic` for the four gNMI RPCs the plugin
 * exposes: Capabilities, Get, Set, Subscribe.
 *
 * Design note — why child-process wrapping instead of pure JS gRPC:
 *   We ship gnmic (Apache-2.0) bundled per-platform under extras/gnmic/.
 *   gnmic already handles TLS/mTLS, JSON_IETF vs PROTO encoding
 *   quirks per vendor, reconnect/backoff, and target management.
 *   Reimplementing those in pure JS is ~5x the code with no user-
 *   visible benefit. See docs/code-graph.md for the deploy plan.
 *
 * Set only runs for targets whose profile allows changes, and every
 * Set is written to the change log (./changeLog.service). Reading
 * gnmic's JSON output lives in ./gnmicOutput.
 */
@Injectable({ providedIn: 'root' })
export class GnmiService {
    private logger: Logger

    // eslint-disable-next-line @typescript-eslint/max-params
    constructor (
        log: LogService,
        private discovery: GnmicDiscoveryService,
        private changeLog: GnmiChangeLogService,
        private login: GnmiLoginService,
    ) {
        this.logger = log.create('gnmi')
    }

    /**
     * Fetch the target's Capabilities response — supported YANG models,
     * encodings, and gNMI version. Used by the "Test connection" button
     * in the target-profile dialog and by the M2.2 path-autocomplete.
     *
     * The RPC is short-lived: we spawn `gnmic capabilities --format json`,
     * accumulate one JSON blob on stdout, and return once the process
     * exits. Timeout applied via the target's timeoutMs so a
     * mid-handshake TLS hang doesn't wedge the UI forever.
     */
    async capabilities (target: GnmiProfile): Promise<GnmiCapabilities> {
        this.assertGnmicAvailable()
        target = await this.login.withLogin(target)
        const args = [
            ...this.commonArgs(target),
            'capabilities',
            '--format', 'json',
        ]
        // Capabilities RPCs can be slow on a device that's busy
        // serving many subscribe streams — devices with slow control
        // planes routinely take 5-15s under load. Give it ~3x the
        // profile timeout (min 30s) so a stalled Capabilities doesn't
        // fail while the device is otherwise healthy.
        const timeout = Math.max(30_000, (target.options.timeoutMs ?? 10_000) * 3)
        const raw = await this.runOneShot(args, timeout, gnmicEnv(target.options.password))
        return this.parseCapabilities(raw)
    }

    /**
     * Build the CLI flags every RPC needs — target address, credentials,
     * TLS mode, encoding, timeout. Kept centralized so a Set / Get /
     * Subscribe call in later milestones can't accidentally forget one.
     *
     * `includeEncoding=false` for Subscribe: some vendors advertise
     * JSON_IETF in Capabilities but silently emit nothing when you
     * actually ask for it on Subscribe (observed on Junos). Letting
     * gnmic + the device negotiate their default sidesteps the trap.
     * Capabilities and Get can safely honor the profile's encoding.
     */
    private commonArgs (target: GnmiProfile, includeEncoding = true): string[] {
        const o = target.options
        const args: string[] = []
        const port = o.port ? `:${o.port}` : ''
        args.push('-a', `${o.host}${port}`)
        if (o.username) { args.push('-u', o.username) }
        if (isEncryptedSecret(o.password)) {
            throw new Error('The saved password can\'t be read on this computer (it was saved on another one, or the keychain refused access). Enter it again in the profile.')
        }
        // The password isn't an argument: spawnGnmic passes it in gnmic's
        // environment (gnmicEnv), where other users can't see it.
        if (includeEncoding) { args.push('-e', o.encoding ?? 'JSON_IETF') }
        args.push('--timeout', `${Math.max(1, Math.round((o.timeoutMs ?? 10_000) / 1000))}s`)

        switch (o.security) {
            case 'insecure':
                args.push('--insecure')
                break
            case 'skip-verify':
                args.push('--skip-verify')
                break
            case 'mtls':
                if (o.clientCertPath) { args.push('--cert', o.clientCertPath) }
                if (o.clientKeyPath) { args.push('--key', o.clientKeyPath) }
                if (o.caCertPath) { args.push('--tls-ca', o.caCertPath) }
                break
            case 'tls':
            default:
                if (o.caCertPath) { args.push('--tls-ca', o.caCertPath) }
                break
        }
        if (o.tlsServerName) { args.push('--tls-server-name', o.tlsServerName) }
        return args
    }

    /**
     * Run gnmic to completion and return whatever it wrote to stdout.
     * Used for one-shot RPCs (Capabilities, Get). Reject on non-zero
     * exit with the stderr tail so the UI can show the actual
     * reason (bad auth, cert mismatch, etc.) instead of "failed".
     */
    // eslint-disable-next-line no-undef
    private runOneShot (args: string[], timeoutMs: number, env: NodeJS.ProcessEnv): Promise<string> {
        return new Promise((resolve, reject) => {
            let stdout = ''
            let stderr = ''
            const proc = this.spawnGnmic(args, {
                stdout: line => { stdout += line + '\n' },
                stderr: line => { stderr += line + '\n' },
            }, env)
            const timer = setTimeout(() => {
                proc.kill('SIGTERM')
                reject(new Error(`gnmic timed out after ${timeoutMs}ms`))
            }, timeoutMs)
            // Not 'exit': its last output may still be on the way then.
            proc.on('close', code => {
                clearTimeout(timer)
                if (code === 0) {
                    resolve(stdout.trim())
                } else {
                    const tail = stderr.trim().split('\n').slice(-4).join('\n')
                    reject(new Error(tail || `gnmic exited with code ${code}`))
                }
            })
            proc.on('error', err => {
                clearTimeout(timer)
                reject(err)
            })
        })
    }

    /**
     * Reshape gnmic's Capabilities JSON into GnmiCapabilities.
     *
     * gnmic hands out `--format json` with HYPHENATED keys per JSON
     * convention (`supported-models`, `supported-encodings`). Older
     * builds and other formats used underscored snake_case. We accept
     * every spelling we've seen in the wild — hyphenated first, then
     * underscored, then camelCase — because a "0 models" panel with a
     * healthy device would be actively misleading.
     */
    private parseCapabilities (raw: string): GnmiCapabilities {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        let parsed: any = null
        try {
            parsed = JSON.parse(raw)
        } catch {
            throw new Error(`Capabilities response was not JSON: ${raw.slice(0, 200)}`)
        }
        // Some gnmic versions return a top-level array with one entry,
        // others return an object — accept both.
        const cap = Array.isArray(parsed) ? parsed[0] : parsed
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const pick = (obj: any, ...keys: string[]): any => {
            for (const k of keys) {
                if (obj?.[k] !== undefined) { return obj[k] }
            }
            return undefined
        }
        return {
            gnmiVersion: pick(cap, 'version', 'gnmi-version', 'gnmi_version', 'gNMI_version') ?? 'unknown',
            supportedModels: (pick(cap, 'supported-models', 'supported_models', 'supportedModels') ?? [])
                .map((m: { name?: string; organization?: string; version?: string }) => ({
                    name: m.name ?? '',
                    organization: m.organization ?? '',
                    version: m.version ?? '',
                })),
            supportedEncodings: pick(cap, 'encodings', 'supported-encodings', 'supported_encodings', 'supportedEncodings') ?? [],
        }
    }

    /**
     * Snapshot one or more paths with a Get RPC (read-only): the
     * notifications the target returns, no streaming. `dataType` picks
     * config, state, operational or all data. Uses the profile's encoding,
     * like Capabilities, and the same timeout allowance.
     */
    async get (target: GnmiProfile, paths: string[], dataType: GnmiGetDataType = 'ALL'): Promise<GnmiNotification[]> {
        this.assertGnmicAvailable()
        const wanted = paths.map(p => p.trim()).filter(Boolean)
        if (!wanted.length) {
            throw new Error('Enter a path to get.')
        }
        target = await this.login.withLogin(target)
        const timeout = Math.max(30_000, (target.options.timeoutMs ?? 10_000) * 3)
        let raw = ''
        try {
            raw = await this.runOneShot([...this.commonArgs(target), ...getArgs(wanted, dataType)], timeout, gnmicEnv(target.options.password))
        } catch (err) {
            throw new Error(explainProblem((err as Error).message))
        }
        return parseGetResponse(raw, target.name)
    }

    /**
     * Change the target's configuration with one Set RPC: the updates,
     * replaces and deletes in `changes`, which the target applies all
     * together or not at all. Refused unless the profile allows changes
     * (`writesEnabled`); checked here, before anything is spawned. The
     * caller shows the change for review first and passes the values it
     * read (`before`), which go into the change log with the outcome.
     */
    async set (target: GnmiProfile, changes: GnmiSetChange[], before?: GnmiValueBefore[]): Promise<GnmiSetResult> {
        if (!target.options.writesEnabled) {
            throw new Error(`Changes are turned off for ${target.name}. Turn on "Allow changes" in its profile first.`)
        }
        this.assertGnmicAvailable()
        const wanted = validateSetChanges(changes)
        target = await this.login.withLogin(target)
        const args = [...this.commonArgs(target, false), '-e', setEncoding(target.options.encoding), ...setArgs(wanted)]
        const timeout = Math.max(30_000, (target.options.timeoutMs ?? 10_000) * 3)
        const id = this.changeLog.begin(target, wanted, before)
        try {
            const result = parseSetResponse(await this.runOneShot(args, timeout, gnmicEnv(target.options.password)))
            this.changeLog.finish(target, id, { applied: result.results })
            return result
        } catch (err) {
            const message = describeSetError((err as Error).message)
            this.changeLog.finish(target, id, { error: message })
            throw new Error(message)
        }
    }

    /**
     * Ask once for everything below a path (a Subscribe RPC of mode ONCE).
     * The handle emits what `stream()`'s does, and 'close' after the last value.
     */
    once (target: GnmiProfile, wanted: string): GnmiSubscribeHandle {
        return this.watch(target, [
            ...this.commonArgs(target, false),
            '--log', '--retry', '5s',
            'sub', '--format', 'json', '--mode', 'once', '--path', wanted,
        ], true)
    }

    /**
     * Subscribe to several paths over one connection. A device takes only a
     * few (Junos: 5), and other collectors want some too. The handle emits:
     *   - 'notification' (GnmiNotification, name) — one per Update/Delete
     *   - 'error' (GnmiStreamError, name?)        — what is wrong, for one or for all
     *   - 'close' (code: number|null)             — gnmic exited by itself
     *
     * gnmic connects again by itself when the connection drops. It says what
     * is wrong only in its log (--log), which comes on stderr. The caller
     * must `kill()` the handle when the login is refused (`login`): trying it again every
     * few seconds could lock the account.
     */
    stream (target: GnmiProfile, streams: GnmiStream[]): GnmiSubscribeHandle {
        // Only a config file can give each path its own mode and interval. It holds no login.
        const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'nexterm-gnmi-'))
        const forget = () => fs.rmSync(folder, { recursive: true, force: true })
        try {
            const file = path.join(folder, 'subscriptions.json')
            fs.writeFileSync(file, JSON.stringify(streamsConfig(streams)), { mode: 0o600 })
            const handle = this.watch(target, [
                '--config', file,
                ...this.commonArgs(target, false),
                '--log', '--retry', '5s',
                'sub', '--format', 'json',
            ])
            // gnmic has read it long before the device answers.
            handle.once('notification', forget)
            void handle.ended.then(forget)
            return handle
        } catch (err) {
            forget()
            throw err
        }
    }

    /** Runs a Subscribe RPC and turns what gnmic prints into events. With `once` it ends by itself. */
    private watch (target: GnmiProfile, args: string[], once = false): GnmiSubscribeHandle {
        this.assertGnmicAvailable()
        const handle = new EventEmitter() as GnmiSubscribeHandle
        let killed = false
        // Junos ends a ONCE as cancelled after its last value. That is only an error when nothing came.
        let answered = false
        let cancelled: GnmiStreamError | null = null
        handle.once('notification', () => { answered = true })
        handle.once('sync', () => { answered = true })

        // gnmic prints one JSON document of several lines per notification.
        // They can't be parsed line by line: this follows the depth of the
        // brackets, outside strings, and hands over a document when it is 0 again.
        let docBuf = ''
        let depth = 0
        let inString = false
        let escaping = false

        const feedChar = (ch: string): void => {
            // Skip leading whitespace when we're outside any document.
            if (depth === 0 && !docBuf.length && (ch === ' ' || ch === '\n' || ch === '\r' || ch === '\t')) {
                return
            }
            docBuf += ch
            if (escaping) { escaping = false; return }
            if (inString) {
                if (ch === '\\') {
                    escaping = true
                } else if (ch === '"') {
                    inString = false
                }
                return
            }
            if (ch === '"') { inString = true; return }
            if (ch === '{' || ch === '[') {
                depth += 1
            } else if (ch === '}' || ch === ']') {
                depth -= 1
                if (depth === 0) {
                    const doc = docBuf.trim()
                    docBuf = ''
                    if (doc) { this.handleSubscribeDoc(doc, handle, target.name) }
                }
                if (depth < 0) {
                    // Recover from a malformed prefix (e.g. gnmic banner
                    // text that included a stray closing brace). Reset
                    // so we don't lose subsequent good documents.
                    depth = 0
                    docBuf = ''
                }
            }
        }

        const proc = this.spawnGnmic(args, {
            stdout: line => {
                // pipeLines strips \n; add a separator character back so
                // JSON that has `"key":\n"value"` still parses.
                for (const ch of line + '\n') { feedChar(ch) }
            },
            stderr: line => {
                const problem = killed ? null : problemFromLog(line)
                if (!problem) { return }
                const { message, subscription, login, badPath, lost } = problem
                const error = Object.assign(new Error(message), { 'transient': !problem.final, login, badPath, lost })
                // It can come before the last values do, which have a pipe of their own.
                if (once && problem.cancelled) { cancelled = error } else { handle.emit('error', error, subscription) }
            },
        }, gnmicEnv(target.options.password))

        handle.ended = new Promise(resolve => {
            // Not 'exit': its last output (all of it, for ONCE) may still be on the way then.
            proc.on('close', code => {
                resolve()
                if (killed) { return }
                if (cancelled && !answered) { handle.emit('error', cancelled) }
                handle.emit('close', code)
            })
            proc.on('error', err => {
                resolve()
                if (!killed) { handle.emit('error', err) }
            })
        })

        handle.kill = () => {
            if (killed) { return }
            killed = true
            proc.kill('SIGTERM')
            const timer = setTimeout(() => proc.kill('SIGKILL'), KILL_AFTER_MS)
            void handle.ended.then(() => clearTimeout(timer))
        }

        return handle
    }

    /**
     * Parse one complete JSON document from gnmic --format json.
     * Handles both:
     *   1. `--format json` — one object per document:
     *      { source, subscription-name, timestamp, time, prefix,
     *        updates: [{Path, values: {…}}], deletes: [ "path", … ] }
     *   2. `--format event` fallback — an array of event objects, each
     *      with { timestamp, tags, values: {"/full/path": val}, deletes }.
     *      We keep this path because gnmic may still emit array-wrapped
     *      output when multiple events collapse into one snapshot, and
     *      external configs may set --format event anyway.
     *
     * Each Update becomes one 'notification' event (one row in the
     * UI's stream table). Each delete path becomes a 'notification'
     * with kind='delete'. sync_response tags emit a 'sync' event.
     *
     * The name of the subscription goes with each: several share a connection.
     */
    private handleSubscribeDoc (doc: string, handle: GnmiSubscribeHandle, targetName: string): void {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        let parsed: any = null
        try {
            parsed = JSON.parse(doc)
        } catch {
            return
        }
        if (!parsed) { return }
        const events = Array.isArray(parsed) ? parsed : [parsed]
        for (const event of events) {
            this.emitEventNotifications(event, handle, targetName)
        }
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    private emitEventNotifications (event: any, handle: GnmiSubscribeHandle, targetName: string): void {
        const { sync, notifications } = notificationsFromEvent(event, targetName)
        if (sync) {
            handle.emit('sync')
            return
        }
        for (const notification of notifications) {
            handle.emit('notification', notification, event['subscription-name'])
        }
    }

    /**
     * Spawn `gnmic` with the given args, streaming stdout/stderr to
     * the provided callbacks. Kept as a protected utility so the
     * RPC-specific wrappers (capabilities/get/set/subscribe) added in
     * M2/M3 share one subprocess plumbing point instead of each
     * re-implementing spawn + line-buffered stdout.
     *
     * Not called from within GnmiService itself yet, but exposed to
     * subclasses / M2 implementations. Public for the same reason.
     */
    spawnGnmic (
        args: string[],
        output: { stdout: (line: string) => void, stderr: (line: string) => void },
        // eslint-disable-next-line no-undef
        env: NodeJS.ProcessEnv = process.env,
    ): childProcess.ChildProcess {
        const bin = this.discovery.getGnmicPath()
        if (!bin) {
            throw new Error('gnmic binary not found. Reinstall NexTerm or `brew install gnmic`.')
        }
        this.logger.debug(`spawn ${bin} ${args.join(' ')}`)
        const proc = childProcess.spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'], env })
        this.pipeLines(proc.stdout, output.stdout)
        this.pipeLines(proc.stderr, output.stderr)
        return proc
    }

    // eslint-disable-next-line no-undef
    private pipeLines (stream: NodeJS.ReadableStream, onLine: (line: string) => void): void {
        let buffer = ''
        // A letter outside ASCII can be cut in two between chunks.
        stream.setEncoding('utf8')
        stream.on('data', (chunk: string) => {
            buffer += chunk
            let idx = buffer.indexOf('\n')
            while (idx >= 0) {
                onLine(buffer.slice(0, idx))
                buffer = buffer.slice(idx + 1)
                idx = buffer.indexOf('\n')
            }
        })
        stream.on('end', () => {
            if (buffer) { onLine(buffer) }
        })
    }

    private assertGnmicAvailable (): void {
        if (!this.discovery.getGnmicPath()) {
            throw new Error('gnmic binary not found. Reinstall NexTerm or `brew install gnmic`.')
        }
    }
}

/** One path of `GnmiService.stream()`. */
export interface GnmiStream {
    name: string
    path: string
    streamMode: GnmiStreamMode
    sampleIntervalSec: number
}

export interface GnmiStreamError extends Error {
    /** gnmic tries again by itself. */
    transient?: boolean
    /** The login was refused. */
    login?: boolean
    /** The device doesn't want this path. */
    badPath?: boolean
    /** There is no connection to the device now. */
    lost?: boolean
}

/** A running Subscribe RPC. */
export interface GnmiSubscribeHandle extends EventEmitter {
    kill: () => void
    /** When gnmic is gone, and with it its connection. */
    ended: Promise<void>
}
