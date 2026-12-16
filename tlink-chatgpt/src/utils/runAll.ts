import { isPromptLine } from './deviceDetect'

export type BatchCommandStatus = 'running' | 'done' | 'timeout' | 'failed' | 'skipped' | 'no-response'

export interface CommandCaptureState {
    output: string
    msSinceLastData: number
    msSinceStart: number
    /** The command line sent: its echo doesn't count as the command's output. */
    command?: string
    /**
     * The terminal was at a prompt when the command was sent, so the command
     * has finished only when a prompt is back. Quiet alone isn't enough: a
     * packet capture prints two header lines and then waits, and was taken
     * as done, so the next command was typed into it.
     */
    promptBefore?: boolean
}

/**
 * A shell echoes a typed command at once, even over a slow link. When
 * nothing at all comes back for this long, not even the echo, the session
 * isn't answering (a dropped connection, a sleeping laptop): waiting the
 * full time only leaves the user staring at "running…".
 */
export const NO_RESPONSE_MS = 8000

/** Nothing at all has come back since the command was sent, for NO_RESPONSE_MS. */
export function noResponse (state: CommandCaptureState): boolean {
    return state.msSinceStart >= NO_RESPONSE_MS && !state.output.trim()
}

export interface CommandWaitOptions {
    /** Finished when no output has arrived for this long. */
    idleMs: number
    /** …or sooner, when the output ends at a prompt and has settled this long. */
    promptSettleMs: number
    /** Give up waiting after this long. */
    maxMs: number
}

// A lone carriage return starts the line over, as on screen: zsh writes its
// line-start mark, spaces and `\r` before the prompt, all on one line.
function lastNonEmptyLine (text: string): string {
    const lines = text.split(/\r\n|\r|\n/)
    for (let i = lines.length - 1; i >= 0; i--) {
        if (lines[i].trim()) {
            return lines[i]
        }
    }
    return ''
}

/**
 * What the terminal printed after echoing `command`'s line: empty until the
 * command's own output (or the next prompt) starts. Output with no echo of
 * the command (a device that doesn't echo, a redrawn line) counts in full.
 */
export function outputAfterEcho (output: string, command: string): string {
    const echoed = command.trim()
    const at = echoed ? output.indexOf(echoed) : -1
    if (at < 0) {
        return output
    }
    const lineEnd = output.indexOf('\n', at + echoed.length)
    return lineEnd < 0 ? '' : output.slice(lineEnd + 1)
}

/** Whether a command sent to the terminal has finished producing output. */
export function commandFinished (state: CommandCaptureState, options: CommandWaitOptions): boolean {
    if (state.msSinceStart >= options.maxMs) {
        return true
    }
    // The device echoes the command at once; a slow command can then print
    // nothing for longer than idleMs, so only what follows the echo counts.
    const output = state.command ? outputAfterEcho(state.output, state.command) : state.output
    if (!output.trim()) {
        return false
    }
    if (!state.promptBefore && state.msSinceLastData >= options.idleMs) {
        return true
    }
    return state.msSinceLastData >= options.promptSettleMs && isPromptLine(lastNonEmptyLine(output))
}

/** Drop the echoed command line and the trailing prompt from captured output. */
export function cleanCapturedOutput (output: string, command: string): string {
    // Carriage returns stay until the prompt is found, so zsh's `%<spaces>\r…\ruser@host ~ %` reads as its prompt.
    const lines = output.replace(/\r\n/g, '\n').split('\n')
    while (lines.length && !lines[0].trim()) {
        lines.shift()
    }
    if (lines.length && lines[0].includes(command.trim())) {
        lines.shift()
    }
    while (lines.length && (!lines[lines.length - 1].trim() || isPromptLine(lastNonEmptyLine(lines[lines.length - 1])))) {
        lines.pop()
    }
    return lines.join('\n').replace(/\r/g, '').trim()
}

export interface BatchCommandResult {
    command: string
    output: string
    status: BatchCommandStatus
}

function escapeRegExp (text: string): string {
    return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * The terminal is a computer's shell, and it rejected the command's first
 * word as unknown: a device command (`show …`) typed into a local shell
 * instead of the device's terminal. Covers fish, zsh, bash/sh, cmd.exe and
 * PowerShell messages.
 */
export function shellRejectedCommand (command: string, output: string): boolean {
    const word = command.trim().split(/\s+/)[0] ?? ''
    if (!word || !output.trim()) {
        return false
    }
    const w = escapeRegExp(word)
    return [
        new RegExp(`fish: Unknown command:? ['"]?${w}['"]?`),
        new RegExp(`(?:^|\\n|\\s)(?:-?(?:ba|z|k|da|)sh:\\s*(?:\\d+:\\s*)?)?(?:line \\d+:\\s*)?${w}: (?:command )?not found`),
        new RegExp(`zsh: command not found: ${w}\\b`),
        new RegExp(`'${w}' is not recognized as an internal or external command`),
        new RegExp(`The term '${w}' is not recognized as (?:the|a) name of a cmdlet`),
    ].some(pattern => pattern.test(output))
}

/**
 * Every command that was sent was rejected by a computer's shell: nothing
 * reached a device, so there is nothing for the model to analyse.
 */
export function batchRejectedByShell (results: BatchCommandResult[]): boolean {
    const sent = results.filter(result => result.status !== 'skipped' && result.status !== 'failed')
    return sent.length > 0 && sent.every(result => shellRejectedCommand(result.command, result.output))
}

/**
 * Where a Run-all batch ran, for the analysis prompt: the terminal it was
 * typed into, not the Network Context "Device label", which can name another
 * device. (A local tab isn't called a local shell here: the user may have
 * typed ssh in it; commands a shell rejects are caught by batchRejectedByShell.)
 */
export function describeRunTarget (title: string): string {
    return `on ${title.trim() || 'the terminal'}`
}

/**
 * One analysis prompt for a whole Run-all batch, instead of one model call
 * per command (each of which re-sent the full context). Per-command output
 * is trimmed to fit `maxTotalChars`, keeping each command's tail.
 */
/** Whether any command that was sent printed something: otherwise there is nothing to analyse. */
export function batchHasOutput (results: BatchCommandResult[]): boolean {
    return results.some(result => result.status !== 'skipped' && result.output.trim())
}

export function buildBatchAnalysisPrompt (results: BatchCommandResult[], options: { maxCharsPerCommand: number, maxTotalChars: number, where?: string }): string {
    const ran = results.filter(r => r.status !== 'skipped')
    const budget = Math.max(200, Math.min(options.maxCharsPerCommand, Math.floor(options.maxTotalChars / Math.max(1, ran.length))))
    const where = options.where ? ` ${options.where}` : ''
    const parts = [
        `I ran ${ran.length === 1 ? 'this command' : `these ${ran.length} commands`}${where}. Analyse the output together: summarise what is healthy, flag anything abnormal with the evidence, and suggest read-only next steps if needed.`,
    ]
    ran.forEach((result, index) => {
        const note = result.status === 'timeout' ? ' (still running when captured — output may be incomplete)'
            : result.status === 'failed' ? ' (could not be sent)'
                : result.status === 'no-response' ? ' (no response: nothing came back, not even the echo)'
                    : shellRejectedCommand(result.command, result.output) ? ' (the shell did not recognise this command: it did not run on a device)' : ''
        let body = result.output.trim()
        if (body.length > budget) {
            body = `…\n${body.slice(-budget)}`
        }
        parts.push(`### ${index + 1}. \`${result.command}\`${note}\n\`\`\`\n${body || '(no output captured)'}\n\`\`\``)
    })
    // Skipped with a reason: not sent because the terminal was still busy.
    const notSent = results.filter(r => r.status === 'skipped' && r.output.trim())
    if (notSent.length) {
        parts.push(['Not run:', ...notSent.map(r => `- \`${r.command}\`: ${r.output.trim()}`)].join('\n'))
    }
    return parts.join('\n\n')
}
