/**
 * Rebuilds a complete chat reply from its server-sent events, so an agent
 * round can stream its text to the screen and still end up with the same
 * message object a non-streamed request returns.
 */

export interface StreamAssembler {
    /** Feed one parsed SSE payload. */
    onEvent: (payload: unknown) => void
    /** A new request attempt started (a retry): forget earlier events. */
    reset: () => void
    /** True once an event of this API's shape has arrived. */
    hasEvents: () => boolean
    /** The reply in the API's non-streamed response shape. */
    result: () => Record<string, unknown>
}

function isRecord (value: unknown): value is Record<string, unknown> {
    return !!value && typeof value === 'object' && !Array.isArray(value)
}

function appendString (target: Record<string, unknown>, key: string, addition: unknown): void {
    if (typeof addition === 'string') {
        target[key] = `${typeof target[key] === 'string' ? target[key] as string : ''}${addition}`
    }
}

/**
 * Anthropic Messages events: message_start, content_block_start / _delta /
 * _stop, message_delta. Blocks are rebuilt exactly (text, thinking with its
 * signature, tool_use input from its JSON fragments) because the agent
 * replays them unchanged on the next request.
 *
 * Tool definitions don't set `eager_input_streaming`, so the API buffers and
 * validates each tool input before streaming it: the fragments always join
 * into valid JSON. (The inputs here are short commands; eager streaming
 * would gain nothing.)
 */
export function createAnthropicStreamAssembler (): StreamAssembler {
    let blocks: Record<string, unknown>[] = []
    let inputJson = new Map<number, string>()
    let stopReason = ''
    let usage: Record<string, unknown> = {}
    let seen = false

    const reset = (): void => {
        blocks = []
        inputJson = new Map()
        stopReason = ''
        usage = {}
        seen = false
    }

    const applyDelta = (index: number, delta: Record<string, unknown>): void => {
        const block = blocks[index] as Record<string, unknown> | undefined
        if (!block) {
            return
        }
        switch (delta.type) {
            case 'text_delta':
                appendString(block, 'text', delta.text)
                break
            case 'thinking_delta':
                appendString(block, 'thinking', delta.thinking)
                break
            case 'signature_delta':
                appendString(block, 'signature', delta.signature)
                break
            case 'input_json_delta':
                if (typeof delta.partial_json === 'string') {
                    inputJson.set(index, `${inputJson.get(index) ?? ''}${delta.partial_json}`)
                }
                break
            case 'citations_delta':
                block.citations = [...Array.isArray(block.citations) ? block.citations : [], delta.citation]
                break
            default:
                break
        }
    }

    const finishBlock = (index: number): void => {
        const block = blocks[index] as Record<string, unknown> | undefined
        const json = inputJson.get(index)
        if (block?.type !== 'tool_use' || !json?.trim()) {
            return
        }
        try {
            block.input = JSON.parse(json)
        } catch {
            // Keep the start block's input ({}); the tool then reports
            // its missing arguments back to the model.
        }
    }

    const onEvent = (payload: unknown): void => {
        if (!isRecord(payload)) {
            return
        }
        const index = typeof payload.index === 'number' ? payload.index : -1
        switch (payload.type) {
            case 'message_start':
                reset()
                seen = true
                if (isRecord(payload.message) && isRecord(payload.message.usage)) {
                    usage = { ...payload.message.usage }
                }
                break
            case 'content_block_start':
                seen = true
                if (index >= 0 && isRecord(payload.content_block)) {
                    blocks[index] = { ...payload.content_block }
                }
                break
            case 'content_block_delta':
                if (index >= 0 && isRecord(payload.delta)) {
                    applyDelta(index, payload.delta)
                }
                break
            case 'content_block_stop':
                if (index >= 0) {
                    finishBlock(index)
                }
                break
            case 'message_delta':
                if (isRecord(payload.delta) && typeof payload.delta.stop_reason === 'string') {
                    stopReason = payload.delta.stop_reason
                }
                if (isRecord(payload.usage)) {
                    usage = { ...usage, ...payload.usage }
                }
                break
            default:
                break
        }
    }

    return {
        onEvent,
        reset,
        hasEvents: () => seen,
        result: () => ({
            content: blocks.filter(isRecord),
            stop_reason: stopReason,
            usage,
        }),
    }
}

interface OpenAiToolCallAccumulator {
    id: string
    type: 'function'
    'function': { name: string, arguments: string }
}

/**
 * OpenAI chat-completions chunks: `choices[0].delta` carries text and tool
 * call fragments (by `index`; the name and id come first, the arguments
 * string in pieces). Some servers send a whole call, or a whole `message`,
 * in one chunk instead; both are handled.
 */
export function createOpenAiStreamAssembler (): StreamAssembler {
    let content = ''
    let toolCalls: OpenAiToolCallAccumulator[] = []
    let finishReason = ''
    let seen = false

    const reset = (): void => {
        content = ''
        toolCalls = []
        finishReason = ''
        seen = false
    }

    const addToolCallFragment = (fragment: Record<string, unknown>): void => {
        const index = typeof fragment.index === 'number' ? fragment.index : toolCalls.length
        toolCalls[index] ??= { id: '', type: 'function', 'function': { name: '', arguments: '' } }
        const entry = toolCalls[index]
        if (typeof fragment.id === 'string' && fragment.id) {
            entry.id = fragment.id
        }
        const fn = fragment.function
        if (!isRecord(fn)) {
            return
        }
        if (typeof fn.name === 'string' && fn.name) {
            entry.function.name = fn.name
        }
        if (typeof fn.arguments === 'string') {
            entry.function.arguments += fn.arguments
        } else if (isRecord(fn.arguments)) {
            entry.function.arguments = JSON.stringify(fn.arguments)
        }
    }

    const onEvent = (payload: unknown): void => {
        if (!isRecord(payload) || !Array.isArray(payload.choices)) {
            return
        }
        const choice: unknown = payload.choices[0]
        if (!isRecord(choice)) {
            return
        }
        seen = true
        const part = isRecord(choice.delta) ? choice.delta : choice.message
        if (isRecord(part)) {
            if (typeof part.content === 'string') {
                content += part.content
            }
            if (Array.isArray(part.tool_calls)) {
                for (const fragment of part.tool_calls) {
                    if (isRecord(fragment)) {
                        addToolCallFragment(fragment)
                    }
                }
            }
        }
        if (typeof choice.finish_reason === 'string' && choice.finish_reason) {
            finishReason = choice.finish_reason
        }
    }

    return {
        onEvent,
        reset,
        hasEvents: () => seen,
        result: () => {
            const calls = toolCalls.filter(call => call.function.name)
            return {
                choices: [{
                    message: {
                        role: 'assistant',
                        content,
                        ...calls.length ? { tool_calls: calls } : {},
                    },
                    finish_reason: finishReason,
                }],
            }
        },
    }
}
