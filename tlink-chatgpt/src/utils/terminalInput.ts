/**
 * Text to type into a terminal, then Enter. Windows: line breaks become
 * `\r`, the Enter key. A local PowerShell (ConPTY, PSReadLine) takes a bare
 * `\n` as Ctrl+Enter, "insert line above", so a multi-line block arrived
 * with its lines in reverse order. Elsewhere it's sent as before.
 */
export function terminalInput (text: string, platform: string): string {
    return `${platform === 'win32' ? text.replace(/\r?\n/g, '\r') : text}\r`
}
