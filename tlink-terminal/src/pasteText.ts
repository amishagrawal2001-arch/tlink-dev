/** Line breaks as the Enter key sends them. */
export function toEnterKeys (text: string, isWindows: boolean): string {
    text = text.replaceAll('\r\n', '\r')
    return isWindows ? text : text.replaceAll('\n', '\r')
}

/** Without the line break at the end, when it is the only one: one copied line is not several. */
export function withoutFinalLineBreak (text: string): string {
    return /^[^\r\n]*[\r\n]$/.test(text) ? text.slice(0, -1) : text
}
