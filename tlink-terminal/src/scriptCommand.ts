import { wrapBracketedPaste } from './clipboardSafety'

export type ScriptType = 'python' | 'bash' | 'sh'

/** A single quote and a backslash, each in double quotes between two single-quoted parts. */
const IN_DOUBLE_QUOTES: Record<string, string> = {
    '\'': `'"'"'`,
    '\\': `'"\\\\"'`,
}

/**
 * Text in quotes that every shell reads the same way. In single quotes, fish takes a backslash in front
 * of a quote or another backslash for an escape and the others don't, so neither stays in there.
 */
function quoted (text: string): string {
    return `'${text.replace(/['\\]/g, c => IN_DOUBLE_QUOTES[c])}'`
}

/** The command line that runs a script in the terminal's shell. Not a heredoc: fish has none. */
export function scriptCommand (script: string, type: ScriptType, args = ''): string {
    const text = quoted(script.replace(/\r\n?/g, '\n').replace(/\n$/, ''))
    const command = type === 'python' ? `python3 -c ${text}` : `${type} -c ${text}`
    if (!args.trim()) {
        return command
    }
    // After -c, a shell takes the first argument for the script's name ($0).
    return `${command} ${type === 'python' ? '' : `${type} `}${args.trim()}`
}

/** What to type to run a command of several lines: as one paste, where the shell takes those. */
export function typedCommand (command: string, bracketedPaste: boolean): string {
    const text = command.replace(/\n/g, '\r')
    return (bracketedPaste ? wrapBracketedPaste(text) : text) + '\r'
}
