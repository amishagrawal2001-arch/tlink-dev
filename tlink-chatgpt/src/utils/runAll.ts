import { isPromptLine } from './deviceDetect'

export type BatchCommandStatus = 'running' | 'done' | 'timeout' | 'failed' | 'skipped'

export interface CommandCaptureState {
    output: string
    msSinceLastData: number
    msSinceStart: number
}

export interface CommandWaitOptions {
    /** Finished when no output has arrived for this long. */
    idleMs: number
    /** …or sooner, when the output ends at a prompt and has settled this long. */
    promptSettleMs: number
    /** Give up waiting after this long. */
    maxMs: number
}

function lastNonEmptyLine (text: string): string {
    const lines = text.split(/\r?\n/)
    for (let i = lines.length - 1; i >= 0; i--) {
        if (lines[i].trim()) {
            return lines[i]
        }
    }
    return ''
}

/** Whether a command sent to the terminal has finished producing output. */
export function commandFinished (state: CommandCaptureState, options: CommandWaitOptions): boolean {
    if (state.msSinceStart >= options.maxMs) {
        return true
    }
    if (!state.output.trim()) {
        return false
    }
    if (state.msSinceLastData >= options.idleMs) {
        return true
    }
    return state.msSinceLastData >= options.promptSettleMs && isPromptLine(lastNonEmptyLine(state.output))
}

/** Drop the echoed command line and the trailing prompt from captured output. */
export function cleanCapturedOutput (output: string, command: string): string {
    const lines = output.replace(/\r/g, '').split('\n')
    while (lines.length && !lines[0].trim()) {
        lines.shift()
    }
    if (lines.length && lines[0].includes(command.trim())) {
        lines.shift()
    }
    while (lines.length && (!lines[lines.length - 1].trim() || isPromptLine(lines[lines.length - 1]))) {
        lines.pop()
    }
    return lines.join('\n').trim()
}

export interface BatchCommandResult {
    command: string
    output: string
    status: BatchCommandStatus
}

/**
 * One analysis prompt for a whole Run-all batch, instead of one model call
 * per command (each of which re-sent the full context). Per-command output
 * is trimmed to fit `maxTotalChars`, keeping each command's tail.
 */
export function buildBatchAnalysisPrompt (results: BatchCommandResult[], options: { maxCharsPerCommand: number, maxTotalChars: number, device?: string }): string {
    const ran = results.filter(r => r.status !== 'skipped')
    const budget = Math.max(200, Math.min(options.maxCharsPerCommand, Math.floor(options.maxTotalChars / Math.max(1, ran.length))))
    const where = options.device ? ` on ${options.device}` : ''
    const parts = [
        `I ran these ${ran.length} commands${where}. Analyse the output together: summarise what is healthy, flag anything abnormal with the evidence, and suggest read-only next steps if needed.`,
    ]
    ran.forEach((result, index) => {
        const note = result.status === 'timeout' ? ' (still running when captured — output may be incomplete)'
            : result.status === 'failed' ? ' (could not be sent)' : ''
        let body = result.output.trim()
        if (body.length > budget) {
            body = `…\n${body.slice(-budget)}`
        }
        parts.push(`### ${index + 1}. \`${result.command}\`${note}\n\`\`\`\n${body || '(no output captured)'}\n\`\`\``)
    })
    return parts.join('\n\n')
}
