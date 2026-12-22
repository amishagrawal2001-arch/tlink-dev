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
    getCompletedBytes: () => number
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
    while (!transfer.isCancelled()) {
        const chunk = await reader.read()
        if (!chunk.length) {
            if (!transfer.isCancelled() && transfer.getCompletedBytes() < transfer.getSize()) {
                throw new Error('the server ended the file early')
            }
            return
        }
        await transfer.write(chunk)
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

/** An error as the message shows it: one line, no "Error: " or trailing full stop, a leading capital lowered ("Timeout" → "timeout"; "SFTP …" stays). */
export function transferErrorText (error: unknown): string {
    const message = error instanceof Error ? error.message : String(error ?? '')
    const line = message.split('\n').map(part => part.trim()).find(Boolean) ?? ''
    const text = line.replace(/^(Error:\s*)+/i, '').replace(/[.\s]+$/, '')
    if (!text) {
        return 'no reason given'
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
export function uploadStoppedMessage (name: string, progress: TransferProgress, error: unknown): string {
    return `Uploading ${name} stopped${where(progress)}: ${transferErrorText(error)}. Upload it again to try again.`
}
