/**
 * Limits on responses. The API client runs in the same window as the
 * terminals, so a huge response must not use up its memory or freeze it.
 */

/** A larger response isn't loaded: only its status and headers are kept. */
export const MAX_RESPONSE_BYTES = 100 * 1024 * 1024

/** Longer JSON is shown as it came, without indenting it. */
const MAX_FORMATTED_CHARS = 10_000_000

/** Only the start of a longer text is put on screen; copying and saving give all of it. */
export const MAX_SHOWN_CHARS = 2_000_000

export function formatJson (body: string): string {
    if (body.length > MAX_FORMATTED_CHARS) {
        return body
    }
    try {
        return JSON.stringify(JSON.parse(body), null, 2)
    } catch {
        return body
    }
}

function escapeHtml (s: string): string {
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/** `text` as HTML for the response pane, with `<mark>…</mark>` around every match of `query`. */
export function highlightedHtml (text: string, query: string): string {
    const escaped = escapeHtml(text.length > MAX_SHOWN_CHARS ? text.slice(0, MAX_SHOWN_CHARS) : text)
    if (!query) {
        return escaped
    }
    const q = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    return escaped.replace(new RegExp(q, 'gi'), m => `<mark>${m}</mark>`)
}

/**
 * `fn`, remembering its last result: Angular asks for the response text again
 * on every screen update, and formatting it takes long for a large response.
 */
export function rememberLast<A extends unknown[], R> (fn: (...args: A) => R): (...args: A) => R {
    let last: { args: A, result: R } | null = null
    return (...args) => {
        if (!last || args.some((arg, i) => arg !== last!.args[i])) {
            last = { args, result: fn(...args) }
        }
        return last.result
    }
}

/** Reads a fetch response's body, or gives null (and stops the download) once it is over the limit. */
export async function readBody (response: Response, limit = MAX_RESPONSE_BYTES): Promise<Uint8Array | null> {
    const chunks: Uint8Array[] = []
    let size = 0
    const reader = response.body?.getReader()
    while (reader) {
        const { done, value } = await reader.read()
        if (done) {
            break
        }
        size += value.byteLength
        if (size > limit) {
            void reader.cancel().catch(() => null)
            return null
        }
        chunks.push(value)
    }
    const all = new Uint8Array(size)
    let offset = 0
    for (const chunk of chunks) {
        all.set(chunk, offset)
        offset += chunk.byteLength
    }
    return all
}
