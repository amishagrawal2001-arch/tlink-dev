import { McpCallResult, McpTool } from './types'

/** OpenAI and Anthropic both cap tool names at 64 characters of [a-zA-Z0-9_-]. */
const TOOL_NAME_MAX = 64
export const MCP_TOOL_PREFIX = 'mcp__'
/** OpenAI accepts at most 128 tools per request; leave room for AI Chat's own. */
export const MCP_TOOLS_MAX = 100
/** Upper bound for one tool result's text (the agent loop trims further). */
const RESULT_TEXT_MAX = 60_000

const sanitize = (value: string): string => value.replace(/[^a-zA-Z0-9_-]/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '') || 'x'

function shortHash (value: string): string {
    let hash = 5381
    for (let i = 0; i < value.length; i++) {
        hash = ((hash * 33) ^ value.charCodeAt(i)) >>> 0
    }
    return hash.toString(36)
}

export const MCP_SERVER_SLUG_MAX = 24

/** A server name as it appears in tool names: lower-case letters, digits, `-` and `_`. */
export function mcpServerSlug (name: string): string {
    return sanitize(name.trim().toLowerCase()).slice(0, MCP_SERVER_SLUG_MAX)
}

/**
 * The name the model sees: mcp__<server>__<tool>, cut to 64 characters with
 * a hash suffix when longer, so long names stay unique.
 */
export function mcpToolName (serverSlug: string, toolName: string): string {
    const full = `${MCP_TOOL_PREFIX}${serverSlug}__${sanitize(toolName)}`
    if (full.length <= TOOL_NAME_MAX) {
        return full
    }
    const suffix = `_${shortHash(`${serverSlug}/${toolName}`)}`
    return full.slice(0, TOOL_NAME_MAX - suffix.length) + suffix
}

export function isMcpToolName (name: string): boolean {
    return name.startsWith(MCP_TOOL_PREFIX)
}

/**
 * A tool's input schema as an OpenAI function `parameters` object: always
 * `type: object`, without `$schema` (some APIs reject it).
 */
export function toParametersSchema (schema: Record<string, any> | undefined): Record<string, any> {
    if (!schema || typeof schema !== 'object' || schema.type !== 'object') {
        return { type: 'object', properties: {} }
    }
    const rest: Record<string, any> = { ...schema }
    delete rest.$schema
    return { ...rest, properties: rest.properties && typeof rest.properties === 'object' ? rest.properties : {} }
}

/** The description the model sees, saying which server the tool comes from. */
/**
 * Arguments as the tool's schema wants them: a list or object the model
 * sent as JSON text (`"entities": "[{…}]"`, common with small models) is
 * parsed. Anything else is left as it is, for the server to accept or
 * refuse.
 */
export function coerceMcpArgs (schema: Record<string, any> | undefined, args: Record<string, unknown>): Record<string, unknown> {
    const properties = schema?.properties
    if (!properties || typeof properties !== 'object') {
        return args
    }
    const out: Record<string, unknown> = { ...args }
    for (const [key, value] of Object.entries(args)) {
        const type = (properties as Record<string, { type?: unknown } | undefined>)[key]?.type
        if (typeof value !== 'string' || type !== 'array' && type !== 'object') {
            continue
        }
        try {
            const parsed: unknown = JSON.parse(value)
            if (type === 'array' ? Array.isArray(parsed) : !!parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                out[key] = parsed
            }
        } catch {
            // Not JSON: the server says what's wrong.
        }
    }
    return out
}

/** `note`: what the model must know to use the server, e.g. a ready-made server's folder. */
export function describeMcpTool (serverName: string, tool: McpTool, note = ''): string {
    const text = (tool.description ?? tool.title ?? '').trim()
    return `[MCP server "${serverName}"${note ? `: ${note}` : ''}] ${text || tool.name}`.slice(0, 1024)
}

/**
 * A tools/call result as text for the model: text parts as they are, other
 * parts summarised (images aren't passed on), and the structured result
 * when there's no text.
 */
export function formatMcpResult (result: McpCallResult): string {
    const parts: string[] = []
    for (const item of result.content ?? []) {
        switch (item.type) {
            case 'text':
                parts.push(String(item.text ?? ''))
                break
            case 'image':
            case 'audio':
                parts.push(`[${item.type}: ${item.mimeType ?? 'unknown type'}, not shown]`)
                break
            case 'resource': {
                const resource = item.resource ?? {}
                parts.push(typeof resource.text === 'string'
                    ? `[resource ${resource.uri ?? ''}]\n${resource.text}`
                    : `[resource ${resource.uri ?? ''} (${resource.mimeType ?? 'binary'}), not shown]`)
                break
            }
            case 'resource_link':
                parts.push(`[link: ${item.name ?? item.uri ?? ''} ${item.uri ?? ''}]`.trim())
                break
            default:
                parts.push(`[${String(item.type ?? 'unknown')} content]`)
        }
    }
    let text = parts.join('\n').trim()
    if (!text && result.structuredContent !== undefined) {
        try {
            text = JSON.stringify(result.structuredContent, null, 2)
        } catch {
            text = String(result.structuredContent)
        }
    }
    if (!text) {
        text = result.isError ? 'The tool reported an error without details.' : '(no output)'
    }
    return text.length > RESULT_TEXT_MAX ? `${text.slice(0, RESULT_TEXT_MAX)}\n… (cut at ${RESULT_TEXT_MAX} characters)` : text
}
