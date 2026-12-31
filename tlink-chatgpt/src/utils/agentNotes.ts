import { parseWholeReplyToolCalls, trailingTextToolCall } from './inlineToolCall'
import { trimBothOf, trimEndOf } from './textEnds'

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
    return trimBothOf(line.trim(), /[_*]/).trim()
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

/*
 * The notes the app writes under an answer from what the run found (a change
 * not confirmed yet, health findings the answer left out, nothing checked).
 * They stay in the conversation, and llama3.1:8b copied them into a later
 * answer with another switch's name: "The change on san-2 is committed but
 * not confirmed…" and "Also found by the health check:" with its alarms, when
 * nothing had been run on it. A copy in a model's reply is dropped; the app
 * adds the real ones from the run's own results.
 */
/** The app's line under an answer for a change committed in the run and not confirmed yet. */
export function pendingChangeNote (terminal: string, at: string): string {
    return `The change on ${terminal} is committed but not confirmed: it rolls back by itself at ${at} unless you click Keep change on its card.`
}

const PENDING_CHANGE_NOTE = ['The change on ', ' is committed but not confirmed: it rolls back by itself at ', ' unless you click Keep change on its card.']
// A heading the app writes over a list of its own: the list goes with it.
const NOTE_LIST_HEADINGS = /^(?:Also found by the health check:|Underlay as applied \(from the plan\):)$/
// One-line notes the app writes from the run's results.
/**
 * Under an answer: changes the devices rolled back by themselves because no
 * one kept them in time. On the real switches two of three underlay changes
 * timed out while the screen was locked, and the next answer only said the
 * third switch's BGP peers were down.
 */
export function expiredChangesNote (changes: { terminal: string, at?: string }[]): string {
    if (!changes.length) {
        return ''
    }
    if (changes.length === 1) {
        const [{ terminal, at }] = changes
        return `The change on ${terminal} wasn't kept in time, so the device rolled it back by itself${at ? ` at ${at}` : ''}: its configuration is as it was before the change.`
    }
    const named = changes.map(({ terminal, at }) => at ? `${terminal} (${at})` : terminal)
    return `The changes on ${named.slice(0, -1).join(', ')} and ${named[named.length - 1]} weren't kept in time, so the devices rolled them back by themselves: their configuration is as it was before the change.`
}

function names (items: string[]): string {
    return items.length > 1 ? `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}` : items[0] ?? ''
}

/**
 * Under an answer that ends with the underlay plan applied on some planned
 * devices only. llama3.1:8b applied the first of three switches, checked it
 * (BGP down: the other ends weren't configured yet) and answered.
 */
export function planLeftNote (applied: string[], left: string[]): string {
    if (!applied.length || !left.length) {
        return ''
    }
    return `The underlay plan is applied on ${names(applied)} but not yet on ${names(left)}: BGP on the links between them comes up only once both ends are configured. Ask to apply the rest of the plan to finish it.`
}

const DATA_NOTE_STARTS: RegExp[] = [
    /^The underlay plan is applied on .+ but not yet on .+: BGP on the links between them comes up only once both ends are configured\./,
    /^Nothing was run on the devices for this answer\b/,
    /^No command succeeded on a device in this run\b/,
    /^No configuration was changed: (?:the change steps above failed|each change above came back with nothing to change)\./,
    /^Nothing was run on .+ for this answer, so what it says about (?:it|them) isn't from this run\./,
    /^The changes? on .+ (?:wasn't|weren't) kept in time, so the devices? rolled (?:it|them) back by (?:itself|themselves)\b/,
]

/** A line without the app's note on a change not confirmed yet. */
function withoutPendingNoteInLine (line: string): string {
    const [first, middle, last] = PENDING_CHANGE_NOTE
    let kept = '', from = 0
    for (;;) {
        const start = line.indexOf(first, from)
        // At least one character of the device's name in between
        const then = start < 0 ? -1 : line.indexOf(middle, start + first.length + 1)
        const end = then < 0 ? -1 : line.indexOf(last, then + middle.length)
        if (end < 0) {
            return kept + line.slice(from)
        }
        kept += line.slice(from, start > from && line[start - 1] === '_' ? start - 1 : start)
        from = end + last.length
        from += line[from] === '_' ? 1 : 0
    }
}

/** The model's reply without copies of the notes the app writes under answers (see above). */
export function withoutCopiedAppNotes (text: string): string {
    const lines = text.split('\n').map(withoutPendingNoteInLine)
    const kept: string[] = []
    let inList = false
    for (const line of lines) {
        const plain = unwrapped(line)
        if (NOTE_LIST_HEADINGS.test(plain)) {
            inList = true
            continue
        }
        if (inList && /^\s*[-*]\s/.test(line)) {
            continue
        }
        inList = false
        if (plain && DATA_NOTE_STARTS.some(start => start.test(plain))) {
            continue
        }
        kept.push(line)
    }
    const out = kept.map(line => trimEndOf(line, /[ \t]/)).join('\n').replace(/\n{3,}/g, '\n\n').trim()
    return out === text.trim() ? text : out
}

/** Text without the app's note on a change not confirmed yet: in an earlier reply it is out of date. */
export function withoutPendingChangeNote (text: string): string {
    const out = text.split('\n')
        .map(withoutPendingNoteInLine)
        // Lines with only the italics' underscores left
        .map(line => /[^ \t_]/.test(line) || line.split('_').length > 3 ? line : '')
        .join('\n').replace(/\n{3,}/g, '\n\n').trim()
    return out === text.trim() ? text : out
}

/**
 * An earlier reply as it is sent back to the model: without the agent's
 * notes, and without a tool call it wrote as text (nothing ran; replaying
 * it shows the model a call written as text as its own way of working).
 * A reply that was only such a call becomes empty, and is left out.
 */
export function replayedAssistantContent (content: string, knownTools: ReadonlySet<string>): string {
    // A change "not confirmed" then may be kept or rolled back by now: the cards say how it stands.
    const text = withoutPendingChangeNote(withoutAgentNotes(content))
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
