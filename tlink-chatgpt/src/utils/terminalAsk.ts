/**
 * The "Generate command" and "Explain command" hotkeys (Ctrl+Shift+G /
 * Ctrl/⌘+Shift+X by default): build a request about the terminal the user is
 * in from its selection, its last command or its recent output.
 */

export type TerminalAskKind = 'generate' | 'explain'

export interface TerminalAskContext {
    /** Text selected in the terminal ('' when none). */
    selection: string
    /** The last prompt-looking line's command ('' when none was found). */
    lastCommand: string
    /** The terminal's last lines of output ('' when empty). */
    recentOutput: string
}

/** The xterm.js parts read here (a terminal tab's `frontend`). */
interface XtermLike {
    xterm?: {
        buffer?: {
            active?: {
                length: number
                getLine: (index: number) => { translateToString: (trimRight?: boolean) => string } | undefined
            }
        }
    }
}

/** How far back past blank rows to look before giving up. */
const MAX_SCANNED_ROWS = 2000

/**
 * The last `lines` non-empty lines of a terminal's scrollback. Read from the
 * terminal itself, so it works in a chat tab that was only just opened and
 * hasn't seen any of that output. Scans up from the bottom: the buffer is at
 * least a screen tall, so on a mostly empty screen its last rows are blank
 * and the prompt sits near the top.
 */
export function readTerminalTail (frontend: unknown, lines: number): string {
    const buffer = (frontend as XtermLike | null | undefined)?.xterm?.buffer?.active
    if (!buffer || lines <= 0) {
        return ''
    }
    const out: string[] = []
    const stop = Math.max(0, buffer.length - MAX_SCANNED_ROWS)
    for (let i = buffer.length - 1; i >= stop && out.length < lines; i--) {
        const text = buffer.getLine(i)?.translateToString(true) ?? ''
        if (text.trim()) {
            out.push(text)
        }
    }
    return out.reverse().join('\n')
}

/** The command on the last line that looks like a shell prompt (`$`, `#`, `>`, `%`, `PS …>`). */
export function extractLastCommand (output: string): string {
    const lines = output.split('\n').filter(line => line.trim())
    for (let i = lines.length - 1; i >= 0; i--) {
        const match = /(?:[$>%#]|PS [^>]+>)\s*(.+)/.exec(lines[i])
        const command = match?.[1]?.trim() ?? ''
        if (command && !command.startsWith('[')) {
            return command
        }
    }
    return ''
}

const fence = (text: string): string => `\`\`\`\n${text}\n\`\`\``

/**
 * The request for a hotkey, preferring the selection, then the last
 * command, then the recent output; '' when the terminal has nothing.
 */
export function buildTerminalAskPrompt (kind: TerminalAskKind, context: TerminalAskContext): string {
    const selection = context.selection.trim()
    const lastCommand = context.lastCommand.trim()
    const recentOutput = context.recentOutput.trim()
    if (kind === 'generate') {
        if (selection) {
            return `Please help me optimize or improve this command:\n${fence(selection)}`
        }
        if (lastCommand) {
            return `Based on the current terminal state, please help me generate the next command needed.\n\nRecently executed command: ${lastCommand}\n\nTerminal context:\n${fence(recentOutput)}`
        }
        return recentOutput
            ? `Please generate the command needed based on the current terminal state.\n\nTerminal context:\n${fence(recentOutput)}`
            : ''
    }
    if (selection) {
        return `Please explain in detail what this command does and what each parameter means:\n${fence(selection)}`
    }
    if (lastCommand) {
        return `Please explain in detail what this command does and what each parameter means:\n${fence(lastCommand)}`
    }
    return recentOutput ? `Please explain the recent terminal output:\n${fence(recentOutput)}` : ''
}
