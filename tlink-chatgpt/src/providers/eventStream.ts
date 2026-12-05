export interface StreamUsage {
    input?: number
    output?: number
}

export interface EventStreamResult {
    text: string
    usage?: StreamUsage
    /** Last finish_reason (OpenAI dialect) or stop_reason (Anthropic) seen. */
    finishReason?: string
    /** An error delivered inside the stream (Anthropic `type: error`, an OpenAI-compatible `{error}` chunk). */
    errorMessage?: string
}

export interface EventStreamHooks {
    /** Called with the accumulated text after every text delta. */
    onText?: (text: string) => void
    /** Called whenever bytes arrive — used to reset a stall timer. */
    onBytes?: () => void
    /** Called with every parsed event (agent rounds rebuild the full reply from them). */
    onEvent?: (payload: unknown) => void
}

function captureUsage (payload: any, current: StreamUsage | undefined): StreamUsage | undefined {
    // OpenAI: { usage: { prompt_tokens, completion_tokens } }
    // Anthropic: { usage: { input_tokens, output_tokens } } (also nested in message_start.message)
    const u = payload?.usage
    if (!u) {
        return current
    }
    const input = typeof u.prompt_tokens === 'number' ? u.prompt_tokens
        : typeof u.input_tokens === 'number' ? u.input_tokens : undefined
    const output = typeof u.completion_tokens === 'number' ? u.completion_tokens
        : typeof u.output_tokens === 'number' ? u.output_tokens : undefined
    if (input === undefined && output === undefined) {
        return current
    }
    // Anthropic sends output_tokens again in each message_delta — the last one wins.
    return { input: input ?? current?.input, output: output ?? current?.output }
}

function streamErrorMessage (payload: any): string | undefined {
    const error = payload?.type === 'error' || payload?.error ? payload.error : undefined
    if (!error) {
        return undefined
    }
    if (typeof error === 'string') {
        return error
    }
    const message = typeof error.message === 'string' ? error.message : 'Unknown stream error'
    const kind = typeof error.type === 'string' ? error.type : typeof error.code === 'string' ? error.code : ''
    return kind && !message.includes(kind) ? `${message} (${kind})` : message
}

/**
 * Read a server-sent-events chat stream (OpenAI-dialect or Anthropic) into
 * its text, usage, finish reason, and any in-stream error.
 */
export async function readEventStream (body: ReadableStream<Uint8Array>, hooks: EventStreamHooks = {}): Promise<EventStreamResult> {
    const reader = body.getReader()
    const decoder = new TextDecoder()
    const result: EventStreamResult = { text: '' }
    let output = ''
    let buffer = ''
    let done = false

    /** Handles one SSE line; returns true at the `[DONE]` terminator. */
    const handleLine = (rawLine: string): boolean => {
        const line = rawLine.trim()
        if (!line.startsWith('data:')) {
            return false
        }
        const data = line.slice(5).trim()
        if (data === '[DONE]') {
            return true
        }
        let payload: any = null
        try {
            payload = JSON.parse(data)
        } catch {
            return false
        }
        hooks.onEvent?.(payload)
        const choice = payload?.choices?.[0]
        const delta = choice?.delta?.content
            ?? choice?.message?.content
            ?? choice?.text
            ?? payload?.delta?.text
        if (typeof delta === 'string' && delta.length) {
            output += delta
            hooks.onText?.(output)
        }
        const finish = choice?.finish_reason ?? payload?.delta?.stop_reason
        if (typeof finish === 'string' && finish) {
            result.finishReason = finish
        }
        const error = streamErrorMessage(payload)
        if (error) {
            result.errorMessage = error
        }
        result.usage = captureUsage(payload, result.usage)
        if (payload?.message) {
            result.usage = captureUsage(payload.message, result.usage)
        }
        return false
    }

    while (!done) {
        const { done: streamDone, value } = await reader.read()
        if (streamDone) {
            break
        }
        hooks.onBytes?.()
        buffer += decoder.decode(value, { stream: true })
        let lineBreak = buffer.indexOf('\n')
        while (lineBreak !== -1 && !done) {
            done = handleLine(buffer.slice(0, lineBreak))
            buffer = buffer.slice(lineBreak + 1)
            lineBreak = buffer.indexOf('\n')
        }
    }
    if (!done) {
        // A final event without a trailing newline, plus any bytes the decoder still holds.
        buffer += decoder.decode()
        if (buffer.trim()) {
            handleLine(buffer)
        }
    } else {
        void reader.cancel().catch(() => undefined)
    }

    result.text = output.trim()
    return result
}

/**
 * How a stream that ended abnormally should be shown. `notice` is appended
 * to a partial answer; `failure` replaces an empty one as an error message.
 */
export function describeStreamEnd (result: EventStreamResult): { notice?: string, failure?: string } {
    const hasText = result.text.length > 0
    if (result.errorMessage) {
        return hasText
            ? { notice: `stream ended with a provider error: ${result.errorMessage}` }
            : { failure: `Provider error: ${result.errorMessage}` }
    }
    if (result.finishReason === 'length' || result.finishReason === 'max_tokens') {
        return hasText
            ? { notice: 'cut off at the Max tokens limit — raise Max tokens for the full answer' }
            : { failure: 'The response hit the Max tokens limit before any text was produced (reasoning models can spend it all thinking). Raise Max tokens and retry.' }
    }
    if (result.finishReason === 'content_filter') {
        return hasText
            ? { notice: 'stopped by the provider\'s content filter' }
            : { failure: 'The provider\'s content filter blocked this response.' }
    }
    return {}
}

/** Usage from a non-streamed JSON response: OpenAI/Anthropic `usage`, Gemini `usageMetadata`. */
export function usageFromPayload (payloadText: string): StreamUsage | undefined {
    let payload: any = null
    try {
        payload = JSON.parse(payloadText)
    } catch {
        return undefined
    }
    const fromUsage = captureUsage(payload, undefined)
    if (fromUsage) {
        return fromUsage
    }
    const meta = payload?.usageMetadata
    const input = typeof meta?.promptTokenCount === 'number' ? meta.promptTokenCount : undefined
    const output = typeof meta?.candidatesTokenCount === 'number' ? meta.candidatesTokenCount : undefined
    return input === undefined && output === undefined ? undefined : { input, output }
}

/** Sum two usage records (agent mode makes several requests per turn). */
export function addUsage (a: StreamUsage | undefined, b: StreamUsage | undefined): StreamUsage | undefined {
    if (!a) {
        return b
    }
    if (!b) {
        return a
    }
    const sum = (x?: number, y?: number): number | undefined => x === undefined && y === undefined ? undefined : (x ?? 0) + (y ?? 0)
    return { input: sum(a.input, b.input), output: sum(a.output, b.output) }
}
