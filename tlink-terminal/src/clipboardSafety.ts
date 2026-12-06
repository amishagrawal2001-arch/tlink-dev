// Pure helpers for paste and server clipboard writes (no Angular). This package has no
// jest setup, so they are kept free of dependencies to make them easy to test later.

const PASTE_START = '\x1b[200~'
const PASTE_END = '\x1b[201~'
const PASTE_MARKER_REGEX = /\x1b\[20[01]~/g

/**
 * Removes bracketed-paste markers from pasted text. Repeats until none are left, because
 * removing one can join the pieces around it into a new marker.
 */
export function stripBracketedPasteMarkers (text: string): string {
    let result = text
    while (true) {
        const next = result.replace(PASTE_MARKER_REGEX, '')
        if (next === result) {
            return result
        }
        result = next
    }
}

/**
 * Wraps text for a bracketed paste, so the shell treats it as typed text and doesn't run
 * each line. Markers inside the text are removed first: an end marker would let the rest
 * of the text out of the bracket and run as commands.
 */
export function wrapBracketedPaste (text: string): string {
    return PASTE_START + stripBracketedPasteMarkers(text) + PASTE_END
}

// C0/C1 controls, DEL, and invisible characters that can disguise text (bidi overrides, line separators)
const HIDDEN_CHARS_REGEX = /[\x00-\x1f\x7f-\x9f\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g
const NAMED_ESCAPES = new Map([
    ['\n', '\\n'],
    ['\r', '\\r'],
    ['\t', '\\t'],
    ['\x1b', '\\x1b'],
])

/** One-line preview of untrusted text: the first `maxChars` characters, control characters escaped. */
export function clipboardPreview (text: string, maxChars = 200): string {
    const chars = Array.from(text)
    const escaped = chars.slice(0, maxChars).join('').replace(HIDDEN_CHARS_REGEX, c => {
        const code = c.charCodeAt(0)
        return NAMED_ESCAPES.get(c) ?? (code < 0x100 ? '\\x' + code.toString(16).padStart(2, '0') : '\\u' + code.toString(16).padStart(4, '0'))
    })
    return chars.length > maxChars ? escaped + '…' : escaped
}
