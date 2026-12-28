import { EventEmitter } from 'events'

/**
 * A running source. Emits 'sample' (`CollectorSample`), 'error' (`Error`;
 * it goes on trying) and 'good' when a read or write went well.
 */
export interface CollectorHandle extends EventEmitter {
    stop: () => void
}

/** What went wrong, in words. Node leaves the message empty when it tried several addresses. */
export function asError (err: unknown): Error {
    const e = err as Error & { code?: string, errors?: Error[], hostname?: string }
    if (e.code === 'ENOTFOUND' && e.hostname) { return new Error(`There is no address for "${e.hostname}"`) }
    if (e.errors?.length && !e.message) { return asError(e.errors[0]) }
    const at = /^connect (E\w+) (\S+)/.exec(e.message)
    if (at?.[1] === 'ECONNREFUSED') { return new Error(`Nothing answers at ${at[2]}: is the program there running, and is the port right?`) }
    if (at?.[1] === 'ETIMEDOUT' || at?.[1] === 'EHOSTUNREACH' || at?.[1] === 'ENETUNREACH') { return new Error(`${at[2]} can't be reached: is it on, and does the network let this computer through?`) }
    return e.message ? e : new Error(e.code ?? String(err))
}
