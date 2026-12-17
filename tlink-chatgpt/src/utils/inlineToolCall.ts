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
    let body = text.trim()
    const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(body)
    if (fenced) {
        body = fenced[1].trim()
    }
    if (body.startsWith('{')) {
        body = onceIfRepeated(body) ?? body
    }
    if (!body.startsWith('{') || !body.endsWith('}')) {
        return null
    }
    const parsed = parseJsonOrNull(body) ?? parseJsonOrNull(pythonLiteralsToJson(body))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return null
    }
    const record = parsed as Record<string, unknown>
    const name = typeof record.name === 'string' ? record.name.trim() : ''
    if (!name || !knownTools.has(name)) {
        return null
    }
    // `??` also maps an explicit null to {} — fine for no-arg tools.
    const rawArgs = record.parameters ?? record.arguments ?? {}
    if (typeof rawArgs !== 'object' || Array.isArray(rawArgs)) {
        return null
    }
    return { name, args: rawArgs as Record<string, unknown> }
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
    const fenced = /```(?:json)?\s*\{[\s\S]*\}\s*```$/i.exec(trimmed)
    if (fenced) {
        const call = parseWholeReplyToolCall(fenced[0], knownTools)
        return call ? { prose: trimmed.slice(0, fenced.index).trim(), name: call.name } : null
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
