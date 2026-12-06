import type { EventEmitter } from 'events'
import type { Readable } from 'stream'

/** FreeRDP log tag/level that prints `STATE_A --> STATE_B` connection transitions (stdout). */
export const FREERDP_STATE_LOG_FILTER = '/log-filters:com.freerdp.core.rdp:DEBUG'

/**
 * FreeRDP 3 reads its whole command line from stdin when this is its only
 * argument. The password then isn't in the process's arguments, which any
 * user on this computer can list (`ps`).
 */
export const FREERDP_ARGS_FROM_STDIN = '/args-from:stdin'

/** Whether a FreeRDP build's `/help` lists `/args-from` (FreeRDP 3; FreeRDP 2 has no such option). */
export function helpListsArgsFrom (helpText: string): boolean {
    return helpText.includes('/args-from')
}

/**
 * What to write to FreeRDP's stdin for `/args-from:stdin`: one argument per
 * line. FreeRDP stops at the first empty line and drops a trailing CR, so an
 * argument that is empty or holds a line break can't be passed this way.
 */
export function argsFromStdinInput (args: readonly string[]): string {
    for (const arg of args) {
        if (!arg || /[\r\n]/.test(arg)) {
            throw new Error('A connection setting (host, user, domain or password) is empty or contains a line break, which FreeRDP can\'t read. Check the profile.')
        }
    }
    return args.join('\n') + '\n'
}

const SESSION_ACTIVE_MARKER = '--> CONNECTION_STATE_ACTIVE'

const FATAL_MARKERS = [
    'LOGON_FAILURE',
    'CONNECT_FAILED',
    'DNS_NAME_NOT_RESOLVED',
    'DNS_ERROR',
    'CONNECT_TRANSPORT_FAILED',
    'SECURITY_NEGO_CONNECT_FAILED',
    'TLS_CONNECT_FAILED',
    'AUTHENTICATION_FAILED',
    'ACCOUNT_LOCKED_OUT',
    'ACCOUNT_DISABLED',
    'ACCOUNT_EXPIRED',
    'PASSWORD_EXPIRED',
    'PASSWORD_MUST_CHANGE',
    'WRONG_PASSWORD',
    'INSUFFICIENT_PRIVILEGES',
    'failed to open display',
    'X server not available',
]

const MAX_CAPTURED_OUTPUT = 16 * 1024

export interface FreeRDPChild extends EventEmitter {
    stdout: Readable | null
    stderr: Readable | null
    kill: () => boolean
    unref: () => void
}

export interface WaitForSessionOptions {
    /** Resolve as "running" if the process is still alive this long without a verdict. */
    settleTimeoutMs?: number
    /** Grace period after a fatal marker to collect the rest of the error output. */
    fatalGraceMs?: number
}

export type SessionOutcome = 'active' | 'still-running'

/**
 * Wait until a spawned FreeRDP client either reaches CONNECTION_STATE_ACTIVE
 * (resolve 'active'), is still alive after `settleTimeoutMs` — e.g. sitting
 * in its own credential dialog — (resolve 'still-running'), or fails: a fatal
 * ERRCONNECT code, an exit, or a spawn error (reject with captured output).
 *
 * After settling, both pipes keep draining so FreeRDP never blocks writing logs.
 */
export function waitForFreeRDPSession (child: FreeRDPChild, options: WaitForSessionOptions = {}): Promise<SessionOutcome> {
    const settleTimeoutMs = options.settleTimeoutMs ?? 30000
    const fatalGraceMs = options.fatalGraceMs ?? 500

    return new Promise<SessionOutcome>((resolve, reject) => {
        let output = ''
        let settled = false
        let fatalSeen = false
        let settleTimer: ReturnType<typeof setTimeout> | null = null

        const finish = (fn: () => void) => {
            if (settled) {
                return
            }
            settled = true
            if (settleTimer) {
                clearTimeout(settleTimer)
            }
            for (const stream of [child.stdout, child.stderr]) {
                stream?.removeAllListeners('data')
                stream?.resume()
            }
            fn()
        }

        const fail = (summary: string) => finish(() => {
            const trimmed = output.trim()
            reject(new Error(trimmed ? `${summary}:\n${trimmed}` : summary))
        })

        const onData = (data: Buffer | string) => {
            const text = data.toString()
            output = (output + text).slice(-MAX_CAPTURED_OUTPUT)

            if (output.includes(SESSION_ACTIVE_MARKER)) {
                finish(() => {
                    try { child.unref() } catch { /* ignore */ }
                    resolve('active')
                })
                return
            }

            if (!fatalSeen && FATAL_MARKERS.some(marker => text.includes(marker))) {
                fatalSeen = true
                setTimeout(() => {
                    if (settled) {
                        return
                    }
                    try { child.kill() } catch { /* ignore */ }
                    fail('FreeRDP connection failed')
                }, fatalGraceMs)
            }
        }

        child.stdout?.on('data', onData)
        child.stderr?.on('data', onData)

        // 'close' (not 'exit') so the final ERRCONNECT line is in `output` before we report.
        child.on('close', (code: number | null, signal: string | null) => {
            if (signal) {
                fail(`FreeRDP was terminated by ${signal} before the session started`)
            } else {
                fail(`FreeRDP exited with code ${code} before the session started`)
            }
        })

        child.on('error', (err: Error) => {
            finish(() => reject(err))
        })

        settleTimer = setTimeout(() => {
            finish(() => {
                try { child.unref() } catch { /* ignore */ }
                resolve('still-running')
            })
        }, settleTimeoutMs)
    })
}
