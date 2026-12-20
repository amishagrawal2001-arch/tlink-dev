import { parseWholeReplyToolCalls, trailingTextToolCall } from './inlineToolCall'

/*
 * The notes the agent loop puts under a reply when a turn went wrong
 * ("_The model wrote a run_terminal_command call as text instead of making
 * it, so it wasn't run._"). They are for the user. Sent back with the
 * conversation, they taught qwen2.5-coder 3B to write its tool call as text
 * again and add a copy of the note after it, which made the call
 * unrecoverable (it was no longer the whole reply). So they are never
 * replayed (replayedAssistantContent), and a copy in a reply is dropped
 * (withoutAgentNotes).
 */

export function writtenCallNote (tool: string): string {
    return `The model wrote a ${tool} call as text instead of making it, so it wasn't run.`
}

export function incompleteCallNote (tools: string[]): string {
    return `A tool call (${tools.join(', ')}) arrived incomplete, so nothing from this turn was run. The reply was probably cut off; resend to try again.`
}

export const NO_FINAL_ANSWER_NOTE = 'The model ended without a final answer; what the tools returned is in the steps above.'

export function roundLimitNote (maxRounds: number, notRun: string[] = []): string {
    const before = notRun.length ? `, before running ${notRun.join(', ')}` : ''
    return `Stopped at the ${maxRounds}-round limit${before}. Raise **Max rounds** in Settings → Agent mode to let it check further.`
}

export function repeatedCallNote (tool: string, advice: string): string {
    return `Agent stopped: model repeated the same tool call (${tool}). ${advice}`
}

// How each note starts, the providers' stop notices (agentStops.ts,
// anthropicAgent.ts) included. tests/agentNotes.spec.ts checks every note
// the app writes is here.
const NOTE_STARTS: RegExp[] = [
    /^The model wrote an? [\w.:-]+ call as text instead of making it, so it wasn't run\./,
    /^A tool call \(.*\) arrived incomplete, so nothing from this turn was run\./,
    /^The model ended without a final answer;/,
    /^Stopped at the \d+-round limit\b/,
    /^Agent stopped: model repeated the same tool call\b/,
    /^The reply was cut off at the Max Tokens limit\b/,
    /^The provider's content filter stopped the reply\b/,
    /^Claude's reply was cut off at \d+ tokens\b/,
    /^Claude's reply ended before it finished\b/,
    /^Claude declined to continue this request\./,
    /^Claude stopped \(.*\) before finishing\b/,
    /^The conversation no longer fits in this model's context window\./,
]

/** The note's text without the italics or bold it is shown in. */
function unwrapped (line: string): string {
    return line.trim().replace(/^[_*]+|[_*]+$/g, '').trim()
}

export function isAgentNote (text: string): boolean {
    const plain = unwrapped(text)
    return !!plain && NOTE_STARTS.some(start => start.test(plain))
}

/**
 * Text without the agent's notes: the ones the app added under a stored
 * reply, and copies a model wrote into its own reply, on a line of their
 * own or in a code block. A code block left empty goes too.
 */
export function withoutAgentNotes (text: string): string {
    const lines = text.split('\n')
    const kept = lines.filter(line => !isAgentNote(line))
    if (kept.length === lines.length) {
        return text
    }
    return kept.join('\n')
        .replace(/^[ \t]*```[^\n`]*\n(?:[ \t]*\n)*[ \t]*```[ \t]*$/gm, '')
        .replace(/\n{3,}/g, '\n\n')
        .trim()
}

/**
 * An earlier reply as it is sent back to the model: without the agent's
 * notes, and without a tool call it wrote as text (nothing ran; replaying
 * it shows the model a call written as text as its own way of working).
 * A reply that was only such a call becomes empty, and is left out.
 */
export function replayedAssistantContent (content: string, knownTools: ReadonlySet<string>): string {
    const text = withoutAgentNotes(content)
    if (parseWholeReplyToolCalls(text, knownTools)) {
        return ''
    }
    return trailingTextToolCall(text, knownTools)?.prose ?? text
}

/**
 * A conversation without a question asked again right after itself: once
 * the replies that failed are left out (replayedAssistantContent), a retry
 * leaves the same question two or three times in a row, and qwen2.5-coder
 * 3B answered with the question. A different follow-up stays.
 */
export function withoutRetriedQuestions<T extends { role: string, content: string }> (messages: T[]): T[] {
    return messages.filter((message, i) => {
        if (message.role !== 'user' || i + 1 >= messages.length) {
            return true
        }
        const next = messages[i + 1]
        return !(next.role === 'user' && next.content.trim() === message.content.trim())
    })
}
