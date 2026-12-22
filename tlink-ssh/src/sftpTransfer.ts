// SFTP downloads and uploads: the read loop and what the user is told when
// one stops. No russh import, so it can be tested on its own.

/** The part of an SFTP file handle a download reads: a chunk per call, empty at the end. */
export interface ChunkReader {
    read: () => Promise<Uint8Array>
}

/** The part of a FileDownload a download writes to. */
export interface ChunkWriter {
    write: (chunk: Uint8Array) => Promise<void>
    isCancelled: () => boolean
    getSize: () => number
}

/** How far a transfer got: bytes done of `total` (0: size unknown). */
export interface TransferProgress {
    done: number
    total: number
}

/**
 * Copies a remote file into a download until the file ends or the user
 * cancels. Throws when the file ends before the size the listing gave (the
 * server stopped sending it), so a short file isn't kept as the whole one.
 */
export async function copyToDownload (reader: ChunkReader, transfer: ChunkWriter): Promise<void> {
    // Counted here, not with the transfer's own count: a folder's file kept
    // that at 0, so every folder download stopped after its first file (2.1.32)
    let written = 0
    while (!transfer.isCancelled()) {
        const chunk = await reader.read()
        if (!chunk.length) {
            if (!transfer.isCancelled() && written < transfer.getSize()) {
                throw new Error('the server ended the file early')
            }
            return
        }
        await transfer.write(chunk)
        written += chunk.length
    }
}

/** A size as the SFTP panel lists sizes: "309.5 MB", "246.1 kB", "512 B". */
export function transferSize (bytes: number): string {
    if (bytes >= 1e9) {
        return `${(bytes / 1e9).toFixed(2)} GB`
    }
    if (bytes >= 1e6) {
        return `${(bytes / 1e6).toFixed(1)} MB`
    }
    if (bytes >= 1e3) {
        return `${(bytes / 1e3).toFixed(1)} kB`
    }
    return `${bytes} B`
}

/** The SSH library passes Rust's error descriptions through: `custom { kind: Other, error: "Timeout" }` → "Timeout". */
function plainRustError (text: string): string {
    const match = /^\w+\s*\{\s*kind:\s*(\w+)(?:,\s*error:\s*"([^"]*)")?/.exec(text)
    return match ? match[2] || match[1] : text
}

/** What a dropped link looks like from here (a pulled cable, a VPN that went away, a server restart). */
const KNOWN_ERRORS: [RegExp, string][] = [
    [/^(timeout|timedout)$|timed out/i, 'the server stopped answering (timed out)'],
    [/^(connectionreset|connectionaborted|brokenpipe|unexpectedeof|notconnected)$|disconnected|connection (was )?(reset|lost|closed)|(channel|session) closed/i, 'the connection was lost'],
]

/** An error as the message shows it: one line, no "Error: " or trailing full stop, a dropped link in plain words, a leading capital lowered ("No such file" → "no such file"; "SFTP …" stays). */
export function transferErrorText (error: unknown): string {
    const message = error instanceof Error ? error.message : String(error ?? '')
    const line = message.split('\n').map(part => part.trim()).find(Boolean) ?? ''
    const text = plainRustError(line.replace(/^(Error:\s*)+/i, '').replace(/[.\s]+$/, ''))
    if (!text) {
        return 'no reason given'
    }
    const known = KNOWN_ERRORS.find(([pattern]) => pattern.test(text))
    if (known) {
        return known[1]
    }
    return /^[A-Z][a-z]/.test(text) ? text[0].toLowerCase() + text.slice(1) : text
}

function where ({ done, total }: TransferProgress): string {
    return total > 0 ? ` at ${transferSize(done)} of ${transferSize(total)}` : ''
}

/** What the user sees when a download stops (its partial file is removed). */
export function downloadStoppedMessage (name: string, progress: TransferProgress, error: unknown): string {
    return `Downloading ${name} stopped${where(progress)}: ${transferErrorText(error)}. The partial file was removed; download it again to try again.`
}

/** What the user sees when an upload stops. */
/** progress.next: the sentence that ends it, on what to do now. */
export function uploadStoppedMessage (name: string, progress: TransferProgress & { next?: string }, error: unknown): string {
    return `Uploading ${name} stopped${where(progress)}: ${transferErrorText(error)}. ${progress.next ?? 'Upload it again to try again.'}`
}

/**
 * Runs at most `max` jobs at once, in the order given. After a job fails, the
 * jobs not started yet fail with the same error without running (the ones
 * running finish).
 */
export class JobLimit {
    private running = 0
    private waiting: (() => void)[] = []
    private failure: { error: unknown }|null = null

    constructor (private max: number) { }

    get failed (): boolean {
        return this.failure !== null
    }

    async run<T> (job: () => Promise<T>): Promise<T> {
        while (!this.failure && this.running >= this.max) {
            await new Promise<void>(resolve => this.waiting.push(resolve))
        }
        if (this.failure) {
            throw this.failure.error
        }
        this.running++
        try {
            return await job()
        } catch (error) {
            // (failed, not failure: the type check can't see other jobs set it during the await)
            if (!this.failed) {
                this.failure = { error }
                // The waiting jobs end now, with this error
                this.waiting.splice(0).forEach(wake => wake())
            }
            throw error
        } finally {
            this.running--
            this.waiting.shift()?.()
        }
    }
}

/** Time left at a speed, rounded for a progress line: "40 s left", "13 min left", "2 h 5 min left". */
export function timeLeft (bytesLeft: number, bytesPerSecond: number): string|null {
    if (!(bytesPerSecond > 0) || !(bytesLeft > 0)) {
        return null
    }
    const seconds = Math.ceil(bytesLeft / bytesPerSecond)
    if (seconds < 60) {
        return `${seconds} s left`
    }
    const minutes = Math.round(seconds / 60)
    if (minutes < 60) {
        return `${minutes} min left`
    }
    return `${Math.floor(minutes / 60)} h ${minutes % 60} min left`
}

/** A running transfer's line: "69.5 MB of 309.5 MB · 0.3 MB/s · 13 min left" (the parts known so far). */
export function transferDetail ({ done, total }: TransferProgress, bytesPerSecond: number): string {
    const parts = [total > 0 ? `${transferSize(done)} of ${transferSize(total)}` : transferSize(done)]
    if (bytesPerSecond > 0) {
        parts.push(`${transferSize(bytesPerSecond)}/s`)
        const left = total > 0 ? timeLeft(total - done, bytesPerSecond) : null
        if (left) {
            parts.push(left)
        }
    }
    return parts.join(' · ')
}

/** Permissions as `ls -l` writes them: "drwxr-xr-x", "-rw-r--r--", "lrwxrwxrwx", "-rwsr-x--T". */
export function modeString (mode: number, type: 'file'|'directory'|'symlink'): string {
    const bit = (mask: number, char: string) => mode & mask ? char : '-'
    // Execute, or the setuid/setgid/sticky letter in its place (capital when not executable).
    const special = (execute: number, flag: number, char: string) => {
        if (mode & flag) {
            return mode & execute ? char : char.toUpperCase()
        }
        return bit(execute, 'x')
    }
    return [
        type === 'directory' ? 'd' : type === 'symlink' ? 'l' : '-',
        bit(0o400, 'r'), bit(0o200, 'w'), special(0o100, 0o4000, 's'),
        bit(0o040, 'r'), bit(0o020, 'w'), special(0o010, 0o2000, 's'),
        bit(0o004, 'r'), bit(0o002, 'w'), special(0o001, 0o1000, 't'),
    ].join('')
}
