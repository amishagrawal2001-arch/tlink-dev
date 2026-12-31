import { toolCallSignature } from './agentProgress'

const RUN_TERMINAL_COMMAND = 'run_terminal_command'

export interface InlineToolCall {
    name: string
    args: Record<string, unknown>
}

function parseJsonOrNull (text: string): unknown {
    try {
        return JSON.parse(text)
    } catch {
        return null
    }
}

/**
 * Python's True, False and None, outside strings, as JSON's true, false
 * and null. Small models (an 8B Llama) write tool calls that way:
 * `{"name": "fetch", "parameters": {"raw": False}}`.
 */
function pythonLiteralsToJson (text: string): string {
    const literals: Record<string, string> = { True: 'true', False: 'false', None: 'null' }
    // Sticky: matches only at lastIndex.
    const literal = /(True|False|None)\b/y
    let out = ''
    let inString = false
    for (let i = 0; i < text.length; i++) {
        const char = text[i]
        if (inString) {
            out += char
            if (char === '\\') {
                out += text[++i] ?? ''
            } else if (char === '"') {
                inString = false
            }
            continue
        }
        if (char === '"') {
            inString = true
            out += char
            continue
        }
        literal.lastIndex = i
        const word = literal.exec(text)
        if (word && !/[\w$]/.test(text[i - 1] ?? '')) {
            out += literals[word[1]]
            i += word[1].length - 1
            continue
        }
        out += char
    }
    return out
}

/** The JSON object that starts at `start` (a `{`), by brace depth outside strings, or null. */
function objectAt (text: string, start: number): string | null {
    let depth = 0
    let inString = false
    for (let i = start; i < text.length; i++) {
        const char = text[i]
        if (inString) {
            if (char === '\\') {
                i++
            } else if (char === '"') {
                inString = false
            }
        } else if (char === '"') {
            inString = true
        } else if (char === '{') {
            depth++
        } else if (char === '}' && --depth === 0) {
            return text.slice(start, i + 1)
        }
    }
    return null
}

/**
 * One JSON object written several times and nothing else, as that object:
 * a 3B model repeated one tool call until it ran out of tokens, so the last
 * copy may be cut off. Anything else: null.
 */
function onceIfRepeated (body: string): string | null {
    const first = objectAt(body, 0)
    if (!first) {
        return null
    }
    let rest = body.slice(first.length).trimStart()
    let copies = 1
    while (rest.startsWith(first)) {
        rest = rest.slice(first.length).trimStart()
        copies++
    }
    return copies > 1 && (!rest || first.startsWith(rest)) ? first : null
}

/** The text inside one ```json fence around the whole of it, or the text. */
function withoutFence (text: string): string {
    const fenced = text.length >= 6 && text.startsWith('```') && text.endsWith('```')
    return fenced ? text.slice(3, -3).replace(/^json/i, '').trim() : text
}

/** The call one JSON object (`{"name": …, "parameters"|"arguments": {…}}`) makes, with a known tool name and object args. */
function toolCallIn (json: string, knownTools: ReadonlySet<string>): InlineToolCall | null {
    const parsed = parseJsonOrNull(json) ?? parseJsonOrNull(pythonLiteralsToJson(json))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return null
    }
    const record = parsed as Record<string, unknown>
    const name = typeof record.name === 'string' ? record.name.trim() : ''
    // `??` also maps an explicit null to {} — fine for no-arg tools.
    const rawArgs = record.parameters ?? record.arguments ?? {}
    if (!name || typeof rawArgs !== 'object' || Array.isArray(rawArgs)) {
        return null
    }
    const args = rawArgs as Record<string, unknown>
    if (knownTools.has(name)) {
        return { name, args }
    }
    // qwen2.5-coder 3B named a tool after the command it wanted to run:
    // {"name": "show", "arguments": {"command": "show lldp neighbors"}}.
    // A call to a tool that doesn't exist, with a command to run, is a
    // run_terminal_command call (checked and approved like any other).
    const command = typeof args.command === 'string' ? args.command.trim() : ''
    if (!command || !knownTools.has(RUN_TERMINAL_COMMAND)) {
        return null
    }
    return { name: RUN_TERMINAL_COMMAND, args: typeof args.note === 'string' ? { command, note: args.note } : { command } }
}

/**
 * Small local models sometimes print a tool call as plain text
 * (`{"name": "<tool>", "parameters": {...}}`) instead of emitting
 * `tool_calls`. Accept that only when the JSON is the entire reply,
 * optionally inside one ```json fence (or the same call repeated, see
 * onceIfRepeated). JSON found inside prose — e.g. the
 * model quoting a log line, interface description, or banner that contains
 * an injected tool call — is never executed.
 */
export function parseWholeReplyToolCall (text: string, knownTools: ReadonlySet<string>): InlineToolCall | null {
    let body = withoutFence(text.trim())
    if (body.startsWith('{')) {
        body = onceIfRepeated(body) ?? body
    }
    if (!body.startsWith('{') || !body.endsWith('}')) {
        return null
    }
    return toolCallIn(body, knownTools)
}

/**
 * Tool calls written as text that make up the entire reply: one (see
 * parseWholeReplyToolCall) or several, one after another. qwen2.5-coder 3B
 * wrote update_plan and then run_terminal_command, and one command twice
 * with two notes (that is one call, see toolCallSignature). Anything else
 * in the reply, or one object that isn't a known tool's call: null.
 */
export function parseWholeReplyToolCalls (text: string, knownTools: ReadonlySet<string>): InlineToolCall[] | null {
    const one = parseWholeReplyToolCall(text, knownTools)
    if (one) {
        return [one]
    }
    let rest = withoutFence(text.trim())
    const calls: InlineToolCall[] = []
    const seen = new Set<string>()
    while (rest.startsWith('{')) {
        const object = objectAt(rest, 0)
        const call = object ? toolCallIn(object, knownTools) : null
        if (!object || !call) {
            return null
        }
        const signature = toolCallSignature(call.name, call.args)
        if (!seen.has(signature)) {
            seen.add(signature)
            calls.push(call)
        }
        rest = rest.slice(object.length).trimStart()
    }
    return !rest && calls.length ? calls : null
}

// How far back from the end a written tool call may start.
const TRAILING_CALL_MAX_CHARS = 4000

/**
 * A tool call written as text at the END of a reply, after some prose:
 * "Let me check the logs. {"name": "run_terminal_command", ...}". It is
 * never run (the JSON could be quoted device output); the caller shows the
 * prose and asks the model to make the call properly.
 */
export function trailingTextToolCall (text: string, knownTools: ReadonlySet<string>): { prose: string, name: string } | null {
    const trimmed = text.trimEnd()
    const fence = trimmed.endsWith('```') && trimmed.slice(0, -3).trimEnd().endsWith('}') ? trimmed.search(/```(?:json)?\s*\{/i) : -1
    if (fence >= 0) {
        const call = parseWholeReplyToolCall(trimmed.slice(fence), knownTools)
        return call ? { prose: trimmed.slice(0, fence).trim(), name: call.name } : null
    }
    if (!trimmed.endsWith('}')) {
        return null
    }
    const from = Math.max(0, trimmed.length - TRAILING_CALL_MAX_CHARS)
    for (let start = trimmed.indexOf('{', from); start !== -1; start = trimmed.indexOf('{', start + 1)) {
        const call = parseWholeReplyToolCall(trimmed.slice(start), knownTools)
        if (call) {
            return { prose: trimmed.slice(0, start).trim(), name: call.name }
        }
    }
    return null
}

/**
 * A reply that starts with a tool call written as text (inside a ```json
 * fence or not), whatever follows: qwen2.5-coder 3B wrote calls, each
 * command longer than the last, until the token limit cut it off.
 */
export function startsWithToolCall (text: string, knownTools: ReadonlySet<string>): boolean {
    const body = text.trim().replace(/^```(?:json)?\s*/i, '')
    const object = body.startsWith('{') ? objectAt(body, 0) : null
    return !!object && !!toolCallIn(object, knownTools)
}

/**
 * True when a reply is nothing but tool calls written as text, one per line,
 * in a code fence or not (qwen2.5-coder:3b ended a run with eleven).
 */
export function onlyWrittenToolCalls (text: string, knownTools: ReadonlySet<string>): boolean {
    if (parseWholeReplyToolCalls(text, knownTools)) {
        return true
    }
    const rows = text.split('\n').map(row => row.trim()).filter(row => row && !row.startsWith('```'))
    return rows.length > 0 && rows.every(row => startsWithToolCall(row, knownTools))
}

// How much of a reply to search for tool calls written as text.
const WRITTEN_CALL_SCAN_CHARS = 20000


/**
 * Names of tool calls written as text anywhere in a reply, e.g. a plan with
 * each call in a code block between sentences. Only ever used to ask the
 * model to make the calls properly; nothing found here is run.
 */
export function writtenToolCallNames (text: string, knownTools: ReadonlySet<string>): string[] {
    const body = text.slice(0, WRITTEN_CALL_SCAN_CHARS)
    const names: string[] = []
    for (let start = body.indexOf('{'); start !== -1; start = body.indexOf('{', start + 1)) {
        const object = objectAt(body, start)
        const call = object ? parseWholeReplyToolCall(object, knownTools) : null
        if (call && object) {
            names.push(call.name)
            start += object.length - 1
        }
    }
    return names
}


/**
 * The answer without the sentences that name the agent's own tools: those are
 * for the model to call, not for the user (llama3.1:8b ended a health report
 * with "The user can use run_terminal_command to investigate each problem").
 * Code blocks stay as they are, and so does the answer when the user asked
 * about tools or when nothing else would be left.
 */
export function withoutToolNames (answer: string, knownTools: ReadonlySet<string>, userText = ''): string {
    if (!knownTools.size || /\btools?\b/i.test(userText)) {
        return answer
    }
    const names = [...knownTools].map(name => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')
    const named = new RegExp(`(?<![\\w-])(?:${names})(?![\\w-])`)
    if (named.test(userText)) {
        return answer
    }
    const out: string[] = []
    let inFence = false
    for (const line of answer.split('\n')) {
        if (/^\s*```/.test(line)) {
            inFence = !inFence
            out.push(line)
            continue
        }
        if (inFence || !named.test(line)) {
            out.push(line)
            continue
        }
        const kept = line.split(/(?<=[.!?])\s+/).filter(sentence => !named.test(sentence)).join(' ')
        if (kept.trim() && !/^\s*(?:[-*]|\d+\.)\s*$/.test(kept)) {
            out.push(kept)
        }
    }
    const result = out.join('\n').replace(/\n{3,}/g, '\n\n')
    return result.trim() ? result : answer
}
