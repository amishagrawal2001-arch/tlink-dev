import type { EventEmitter } from 'events'
import * as path from 'path'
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

/** OpenSSL provider modules shipped next to the bundled FreeRDP (lib/ossl-modules/legacy.dylib). */
export function bundledOpenSSLModulesDir (freerdpPath: string): string {
    return path.join(path.dirname(freerdpPath), 'lib', 'ossl-modules')
}

/**
 * Environment for the FreeRDP shipped with the app (macOS).
 *
 * - OPENSSL_MODULES points its OpenSSL at the bundled legacy provider. Without
 *   it OpenSSL looks in the build machine's Homebrew folder (a versioned Cellar
 *   path), finds nothing, and has no MD4. NTLM needs MD4, so NLA sign-in fails
 *   with ERRCONNECT_CONNECT_TRANSPORT_FAILED ("Cannot reach the server").
 * - No DYLD_LIBRARY_PATH: the binary is self-contained (@executable_path/lib).
 *   Homebrew folders there made it load Homebrew's copies of its libraries next
 *   to its own (two OpenSSLs in one process).
 */
export function bundledFreeRDPEnv (
    freerdpPath: string,
    baseEnv: Record<string, string | undefined>,
    { audioDisabled, exists }: { audioDisabled: boolean, exists: (p: string) => boolean },
): Record<string, string | undefined> {
    const env = { ...baseEnv }
    delete env.DYLD_LIBRARY_PATH
    const modules = bundledOpenSSLModulesDir(freerdpPath)
    if (exists(path.join(modules, 'legacy.dylib'))) {
        env.OPENSSL_MODULES = modules
    }
    if (audioDisabled) {
        env.FREERDP_AUDIO_DISABLE = '1'
    }
    return env
}

/** FreeRDP output that says more than "the connection failed". */
const SPECIFIC_FAILURE_MARKERS = [
    'NTLM support not available',
    'LEGACY provider failed to load',
    'LOGON_FAILURE',
    'WRONG_PASSWORD',
    'ACCOUNT_',
    'PASSWORD_',
    'AUTHENTICATION_FAILED',
    'INSUFFICIENT_PRIVILEGES',
    'DNS_NAME_NOT_RESOLVED',
    'DNS_ERROR',
]

/**
 * The failure to report after trying several security modes (NLA first, then
 * auto, TLS and legacy RDP). The last one is usually legacy RDP security, which
 * Windows servers refuse with a bland transport error, hiding why NLA failed. So:
 * the first attempt whose output names a specific cause, else the first attempt.
 */
export function mostInformativeFailure<T extends { message?: string }> (failures: readonly T[]): T | undefined {
    return failures.find(f => SPECIFIC_FAILURE_MARKERS.some(m => f.message?.includes(m))) ?? failures[0]
}

/** FreeRDP output for "Copy error", without a password that FreeRDP 2 got on its command line. */
export function scrubFreeRDPOutput (output: string, password?: string): string {
    let text = output.replace(/\/p:\S*/g, '/p:***')
    if (password) {
        text = text.split(password).join('***')
    }
    return text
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
