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
    if (e.errors?.length && !e.message) { return new Error(e.errors[0].message) }
    return e.message ? e : new Error(e.code ?? String(err))
}
