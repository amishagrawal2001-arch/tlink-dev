/**
 * Plain text from what a terminal prints: escape sequences and other control
 * characters removed, so captured output reads as the command printed it.
 *
 * Shells with terminal integration (fish, zsh/bash with iTerm or VS Code
 * hooks) print more than colours: OSC 133 prompt marks such as
 * `ESC ]133;C;cmdline_url=…BEL`, window titles (`ESC ]0;…BEL`), bracketed
 * paste and cursor modes (`ESC [?2004h`, `ESC [?25h`, `ESC [>4;1m`). Removing
 * only colour codes left those payloads in the output sent to the model.
 */

/** OSC (title, prompt marks, links…): ends at BEL or ST (ESC \), never spans lines. */
const OSC = '\\x1b\\][^\\x07\\x1b\\r\\n]*(?:\\x07|\\x1b\\\\)'
/** DCS, SOS, PM, APC strings: end at ST. */
const STRING = '\\x1b[PX^_][\\s\\S]*?\\x1b\\\\'
/** CSI, including private forms such as ESC [?25h and ESC [>4;1m. */
const CSI = '\\x1b\\[[0-?]*[ -/]*[@-~]'
/** ESC with intermediates, such as the charset switch ESC ( B. */
const NF = '\\x1b[ -/]+[0-~]'
/** Two-character ESC sequences (ESC =, ESC >, ESC 7, ESC M…). */
const SHORT = '\\x1b(?![[\\]PX^_])[0-~]'

const COMPLETE_SEQUENCE = new RegExp(`${OSC}|${STRING}|${CSI}|${NF}|${SHORT}`, 'g')
const COMPLETE_AT_START = new RegExp(`^(?:${OSC}|${STRING}|${CSI}|${NF}|${SHORT})`)
/** An OSC that never ended: its text runs to the end of the line at most. */
const UNTERMINATED_OSC = /\x1b\][^\x07\x1b\r\n]*/g
/** Control characters other than tab, line feed and carriage return (ESC included). */
const CONTROL = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g
/** fish marks output that didn't end in a newline with ⏎ and pads the line with spaces. */
const FISH_MISSING_NEWLINE = /⏎[ \t]*/g

/** Remove terminal escape sequences and control characters (keeps \t, \n, \r). */
export function stripTerminalControls (text: string): string {
    if (!text) {
        return ''
    }
    return text
        .replace(COMPLETE_SEQUENCE, '')
        .replace(UNTERMINATED_OSC, '')
        .replace(CONTROL, '')
        .replace(FISH_MISSING_NEWLINE, '')
}

/** Longest unfinished sequence held back for the next chunk. */
const MAX_PENDING = 8192

/**
 * stripTerminalControls for a stream: a sequence split across two chunks
 * (common for long OSC 133 command marks) is held back until it is complete,
 * instead of leaving its second half in the text.
 */
export class TerminalTextCleaner {
    private pending = ''

    push (chunk: string): string {
        let text = this.pending + chunk
        this.pending = ''
        const lastEsc = text.lastIndexOf('\x1b')
        if (lastEsc >= 0) {
            const tail = text.slice(lastEsc)
            if (!COMPLETE_AT_START.test(tail) && !/^\x1b\][^\x07\x1b]*[\r\n]/.test(tail) && tail.length <= MAX_PENDING) {
                this.pending = tail
                text = text.slice(0, lastEsc)
            }
        }
        return stripTerminalControls(text)
    }

    /** Whatever is still held back, cleaned (for the end of a capture). */
    flush (): string {
        const rest = this.pending
        this.pending = ''
        return stripTerminalControls(rest)
    }
}
