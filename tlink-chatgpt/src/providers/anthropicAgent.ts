/**
 * Agent mode on Anthropic's Messages API (/v1/messages).
 *
 * The chat component's agent loop is written around OpenAI's tool-calling
 * shape. These helpers translate to and from Anthropic's:
 *   - tools are `{name, description, input_schema}`, not
 *     `{type: 'function', function: {name, parameters}}`
 *   - calls come back as `tool_use` content blocks whose `input` is already
 *     an object, with `stop_reason: "tool_use"`
 *   - results go back as ONE user message holding a `tool_result` block per
 *     call, keyed by `tool_use_id` (not one `role: 'tool'` message per call)
 *
 * Each assistant turn is replayed with its full `content` unchanged,
 * thinking blocks included. Current Claude models (Opus 5.5 etc.) always
 * think and bind that reasoning to the conversation: a turn that is edited
 * or stripped invalidates later thinking blocks, so within one agent run
 * the system prompt and tools stay fixed and messages are only appended.
 */

export interface OpenAiToolDefinition {
    type?: string
    function: {
        name: string
        description?: string
        parameters?: Record<string, unknown>
    }
}

export interface AnthropicToolDefinition {
    name: string
    description: string
    input_schema: Record<string, unknown>
}

/** A tool call in the OpenAI shape the component's tool executor reads. */
export interface AgentToolCall {
    id: string
    type: 'function'
    function: { name: string, arguments: Record<string, unknown> }
}

export interface AnthropicAssistantMessage {
    role: 'assistant'
    /** The response's content blocks, replayed verbatim. */
    content: unknown[]
}

export interface AnthropicAgentReply {
    text: string
    toolCalls: AgentToolCall[]
    assistantMessage: AnthropicAssistantMessage
    stopReason: string
}

export interface AgentToolOutcome {
    /** The `tool_use` block's id. */
    id: string
    content: string
    isError: boolean
}

export interface AnthropicChatTurn {
    role: 'user' | 'assistant'
    content: string
}

/**
 * Current Claude models think before every reply, and an agent round needs
 * room for that plus the tool call; a low Max Tokens setting (fine for
 * short chat answers) cuts the round off before the call is written.
 */
export const ANTHROPIC_AGENT_MIN_MAX_TOKENS = 8192

export function toAnthropicTools (tools: OpenAiToolDefinition[]): AnthropicToolDefinition[] {
    return tools.map(tool => ({
        name: tool.function.name,
        description: tool.function.description ?? '',
        input_schema: tool.function.parameters ?? { type: 'object', properties: {} },
    }))
}

/**
 * Chat history as Anthropic messages: user and assistant turns with text,
 * starting at the first user turn (the API rejects a leading assistant turn).
 */
export function toAnthropicMessages (history: { role: string, content: string }[]): AnthropicChatTurn[] {
    const turns: AnthropicChatTurn[] = []
    for (const message of history) {
        if ((message.role === 'user' || message.role === 'assistant') && message.content.trim().length) {
            turns.push({ role: message.role, content: message.content })
        }
    }
    const firstUser = turns.findIndex(turn => turn.role === 'user')
    return firstUser < 0 ? [] : turns.slice(firstUser)
}

export function buildAnthropicAgentBody (
    request: { model: string, maxTokens: number, system: string, stream?: boolean, noToolCalls?: boolean },
    tools: AnthropicToolDefinition[],
    messages: unknown[],
): Record<string, unknown> {
    // No temperature (the API rejects it) and no `thinking` field: models
    // that always think do so by default, older ones run as configured.
    return {
        model: request.model,
        max_tokens: Math.max(request.maxTokens, ANTHROPIC_AGENT_MIN_MAX_TOKENS),
        ...request.stream ? { stream: true } : {},
        ...request.system ? { system: request.system } : {},
        tools,
        // The tools stay defined (earlier turns used them); none may be called now.
        ...request.noToolCalls ? { tool_choice: { type: 'none' } } : {},
        messages,
    }
}

function isRecord (value: unknown): value is Record<string, unknown> {
    return !!value && typeof value === 'object' && !Array.isArray(value)
}

/** Read one /v1/messages response. Returns null for anything that isn't a message. */
export function parseAnthropicAgentReply (payload: unknown): AnthropicAgentReply | null {
    if (!isRecord(payload) || !Array.isArray(payload.content)) {
        return null
    }
    const content: unknown[] = payload.content
    const texts: string[] = []
    const toolCalls: AgentToolCall[] = []
    for (const block of content) {
        if (!isRecord(block)) {
            continue
        }
        if (block.type === 'text' && typeof block.text === 'string') {
            texts.push(block.text)
        } else if (block.type === 'tool_use' && typeof block.id === 'string' && typeof block.name === 'string') {
            toolCalls.push({
                id: block.id,
                type: 'function',
                'function': { name: block.name, arguments: isRecord(block.input) ? block.input : {} },
            })
        }
    }
    return {
        text: texts.join('\n').trim(),
        toolCalls,
        assistantMessage: { role: 'assistant', content },
        stopReason: typeof payload.stop_reason === 'string' ? payload.stop_reason : '',
    }
}

/** Stop reasons after which a turn is complete, so its tool calls may run. */
const ANTHROPIC_COMPLETE_STOPS = new Set(['tool_use', 'end_turn', 'stop_sequence'])

/**
 * Why this turn must not run its tool calls, or undefined when it may.
 * Only a turn that finished normally runs: one cut off at max_tokens, by a
 * refusal, or by a stream that ended early (no stop reason; e.g. an
 * overloaded_error mid-reply) can hold a half-written call, which would
 * otherwise run with empty input.
 */
export function anthropicStopNotice (stopReason: string, maxTokens: number): string | undefined {
    if (ANTHROPIC_COMPLETE_STOPS.has(stopReason)) {
        return undefined
    }
    if (stopReason === 'max_tokens') {
        return `Claude's reply was cut off at ${maxTokens} tokens before it finished. Set **Max Tokens** above ${maxTokens} in Settings → Generation and resend.`
    }
    if (stopReason === 'refusal') {
        return 'Claude declined to continue this request.'
    }
    if (stopReason === 'model_context_window_exceeded') {
        return 'The conversation no longer fits in this model\'s context window. Start a new conversation, or clear part of this one, and resend.'
    }
    if (!stopReason) {
        return 'Claude\'s reply ended before it finished (the stream was cut off), so nothing from it was run. Resend to try again.'
    }
    return `Claude stopped (${stopReason}) before finishing, so nothing from this turn was run.`
}

/** All of a turn's tool results, in one user message. */
export function anthropicToolResultsMessage (results: AgentToolOutcome[]): { role: 'user', content: unknown[] } {
    return {
        role: 'user',
        content: results.map(result => ({
            type: 'tool_result',
            tool_use_id: result.id,
            content: result.content,
            ...(result.isError ? { is_error: true } : {}),
        })),
    }
}

/**
 * Add a user instruction after the last turn. Right after tool results it
 * joins their user message (a text block after the tool_result blocks), so
 * user and assistant turns keep alternating.
 */
export function appendAnthropicUserText (messages: Record<string, any>[], text: string): void {
    const last = messages.length ? messages[messages.length - 1] : undefined
    if (last?.role === 'user' && Array.isArray(last.content)) {
        last.content.push({ type: 'text', text })
        return
    }
    messages.push({ role: 'user', content: [{ type: 'text', text }] })
}
