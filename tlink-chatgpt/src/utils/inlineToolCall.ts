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
 * Small local models sometimes print a tool call as plain text
 * (`{"name": "<tool>", "parameters": {...}}`) instead of emitting
 * `tool_calls`. Accept that only when the JSON is the entire reply,
 * optionally inside one ```json fence. JSON found inside prose — e.g. the
 * model quoting a log line, interface description, or banner that contains
 * an injected tool call — is never executed.
 */
export function parseWholeReplyToolCall (text: string, knownTools: ReadonlySet<string>): InlineToolCall | null {
    let body = text.trim()
    const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(body)
    if (fenced) {
        body = fenced[1].trim()
    }
    if (!body.startsWith('{') || !body.endsWith('}')) {
        return null
    }
    const parsed = parseJsonOrNull(body)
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
