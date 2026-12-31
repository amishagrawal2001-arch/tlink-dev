// Ollama chat through its own endpoint, with a context window that fits the
// request.
//
// Ollama's OpenAI-compatible endpoint (/v1/chat/completions) has no setting
// for the context size, so every request ran in the server's default (4096
// tokens). An agent request is bigger than that (instructions, tool
// descriptions, the conversation): Ollama cut it by dropping its start, and
// a model that never saw how to use the terminals called made-up tools.
// /api/chat takes `options.num_ctx`. Requests and replies are translated
// here, so the rest of AI Chat keeps speaking the OpenAI format.

/** Context sizes asked for: a few steps, so the model isn't reloaded for every request. */
export const OLLAMA_CONTEXT_STEPS = [8192, 16384, 32768, 65536, 131072]
/** The model's own limit when the server doesn't say. */
const FALLBACK_MODEL_CONTEXT = 32768
/** Room left for the answer when the request sets no limit. */
const OUTPUT_RESERVE_TOKENS = 2048

type FetchLike = (url: string, init: RequestInit) => Promise<Response>

/**
 * `http://host:11434` for an Ollama OpenAI-compatible chat URL
 * (`…/v1/chat/completions`); null for anything else.
 */
export function ollamaNativeRoot (url: string): string | null {
    const match = /^(.*)\/v1\/chat\/completions\/?$/.exec(url.trim())
    return match ? match[1].replace(/\/$/, '') : null
}

/** A high estimate of a text's tokens (about three characters each; JSON escaping only adds characters). */
export function estimateTokens (text: string): number {
    return Math.ceil(text.length / 3)
}

/**
 * The context to ask for: a step that holds `needed`, at least what this
 * session already asked for (`previous`) or what the model is loaded with
 * (`loaded`), so it isn't reloaded smaller; never more than the model can
 * take (`modelMax`).
 */
export function pickOllamaContext (needed: number, options: { modelMax?: number, previous?: number, loaded?: number } = {}): number {
    const modelMax = options.modelMax && options.modelMax > 0 ? options.modelMax : FALLBACK_MODEL_CONTEXT
    if (options.loaded && options.loaded >= needed && options.loaded <= modelMax) {
        return options.loaded
    }
    const step = OLLAMA_CONTEXT_STEPS.find(size => size >= needed) ?? OLLAMA_CONTEXT_STEPS[OLLAMA_CONTEXT_STEPS.length - 1]
    return Math.min(Math.max(step, options.previous ?? 0), modelMax)
}

const isRecord = (value: unknown): value is Record<string, any> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** A JSON object from text, or null. */
function parseObject (text: string): Record<string, any> | null {
    try {
        const parsed = JSON.parse(text)
        return isRecord(parsed) ? parsed : null
    } catch {
        return null
    }
}

/** Tool-call arguments as the object Ollama wants (OpenAI sends a JSON string). */
function argumentsObject (value: unknown): Record<string, unknown> {
    if (typeof value === 'string') {
        if (!value.trim()) {
            return {}
        }
        try {
            const parsed = JSON.parse(value)
            return isRecord(parsed) ? parsed : { input: parsed }
        } catch {
            return { input: value }
        }
    }
    return isRecord(value) ? value : {}
}

/** Base64 of a `data:` image URL; Ollama takes images as plain base64. */
function dataUrlBase64 (url: unknown): string | null {
    const match = typeof url === 'string' ? /^data:[^;,]+;base64,([\s\S]+)$/.exec(url) : null
    return match ? match[1] : null
}

function nativeMessage (message: Record<string, any>, toolNames: Map<string, string>): Record<string, any> {
    const parts: any[] = Array.isArray(message.content) ? message.content : []
    const content = typeof message.content === 'string'
        ? message.content
        : parts.filter(part => part?.type === 'text' && typeof part.text === 'string').map(part => part.text).join('\n')
    const out: Record<string, any> = { role: message.role, content }
    const images = parts.filter(part => part?.type === 'image_url').map(part => dataUrlBase64(part.image_url?.url)).filter((image): image is string => !!image)
    if (images.length) {
        out.images = images
    }
    if (message.role === 'assistant' && Array.isArray(message.tool_calls) && message.tool_calls.length) {
        out.tool_calls = message.tool_calls.map((call: any) => {
            if (typeof call?.id === 'string' && typeof call.function?.name === 'string') {
                toolNames.set(call.id, call.function.name)
            }
            return { 'function': { name: call?.function?.name ?? '', arguments: argumentsObject(call?.function?.arguments) } }
        })
    }
    if (message.role === 'tool' && typeof message.tool_call_id === 'string' && toolNames.has(message.tool_call_id)) {
        out.tool_name = toolNames.get(message.tool_call_id)
    }
    return out
}

/** An OpenAI chat request as an Ollama /api/chat request with context `numCtx`. */
export function toOllamaChatBody (body: Record<string, any>, numCtx: number): Record<string, any> {
    const toolNames = new Map<string, string>()
    const native: Record<string, any> = {
        model: body.model,
        messages: (Array.isArray(body.messages) ? body.messages : []).filter(isRecord).map(message => nativeMessage(message, toolNames)),
        stream: body.stream === true,
    }
    // Ollama has no tool_choice: "none" (the last round) is no tools offered.
    if (Array.isArray(body.tools) && body.tools.length && body.tool_choice !== 'none') {
        native.tools = body.tools
    }
    const options: Record<string, unknown> = { num_ctx: numCtx }
    const maxTokens = body.max_tokens ?? body.max_completion_tokens
    if (typeof maxTokens === 'number' && maxTokens > 0) {
        options.num_predict = maxTokens
    }
    for (const [from, to] of [['temperature', 'temperature'], ['top_p', 'top_p'], ['seed', 'seed'], ['frequency_penalty', 'frequency_penalty'], ['presence_penalty', 'presence_penalty']]) {
        if (typeof body[from] === 'number') {
            options[to] = body[from]
        }
    }
    if (typeof body.stop === 'string' || Array.isArray(body.stop)) {
        options.stop = Array.isArray(body.stop) ? body.stop : [body.stop]
    }
    native.options = options
    if (body.response_format?.type === 'json_object') {
        native.format = 'json'
    } else if (body.response_format?.type === 'json_schema' && isRecord(body.response_format.json_schema?.schema)) {
        native.format = body.response_format.json_schema.schema
    }
    // As the OpenAI-compatible endpoint maps it.
    if (typeof body.reasoning_effort === 'string') {
        native.think = body.reasoning_effort === 'none' ? false : body.reasoning_effort
    }
    return native
}

function openAiToolCalls (calls: unknown, start: number): any[] {
    return (Array.isArray(calls) ? calls : []).map((call: any, i: number) => ({
        index: start + i,
        id: `call_${start + i}_${Math.random().toString(36).slice(2, 10)}`,
        type: 'function',
        'function': { name: call?.function?.name ?? '', arguments: JSON.stringify(argumentsObject(call?.function?.arguments)) },
    }))
}

function finishReason (native: Record<string, any>, sawToolCalls: boolean): string {
    if (sawToolCalls) {
        return 'tool_calls'
    }
    return native.done_reason === 'length' ? 'length' : 'stop'
}

function usageOf (native: Record<string, any>): { prompt_tokens: number, completion_tokens: number, total_tokens: number } {
    const prompt = typeof native.prompt_eval_count === 'number' ? native.prompt_eval_count : 0
    const completion = typeof native.eval_count === 'number' ? native.eval_count : 0
    return { prompt_tokens: prompt, completion_tokens: completion, total_tokens: prompt + completion }
}

/** An Ollama /api/chat reply (not streamed) as an OpenAI chat completion. */
export function fromOllamaChatResponse (native: Record<string, any>, model: string): Record<string, any> {
    const message = isRecord(native.message) ? native.message : {}
    const toolCalls = openAiToolCalls(message.tool_calls, 0).map(({ index: _index, ...call }) => call)
    return {
        id: `chatcmpl-ollama-${Date.now()}`,
        object: 'chat.completion',
        created: Math.floor(Date.now() / 1000),
        model: native.model ?? model,
        choices: [{
            index: 0,
            message: { role: 'assistant', content: typeof message.content === 'string' ? message.content : '', ...toolCalls.length ? { tool_calls: toolCalls } : {} },
            finish_reason: finishReason(native, toolCalls.length > 0),
        }],
        usage: usageOf(native),
    }
}

/** Ollama's error (`{ error: "…" }`) in the OpenAI shape AI Chat reads (`{ error: { message } }`). */
export function openAiErrorText (text: string, status: number): string {
    let message = text.trim() || `HTTP ${status}`
    try {
        const parsed = JSON.parse(text)
        if (typeof parsed?.error === 'string') {
            message = parsed.error
        } else if (typeof parsed?.error?.message === 'string') {
            return text
        }
    } catch {
        // Not JSON: the text is the message.
    }
    return JSON.stringify({ error: { message, type: 'api_error' } })
}

/** What AI Chat reads a response body with: a reader's read() and cancel(). */
export interface ByteReader {
    read: () => Promise<{ done: boolean, value?: Uint8Array }>
    cancel: (reason?: unknown) => Promise<void>
    releaseLock: () => void
}

/**
 * A response body made here. Not a ReadableStream: in AI Chat's window the
 * global ReadableStream is Node's, and Chromium's Response took one as the
 * text "[object ReadableStream]", so the reply came back empty.
 */
export interface ByteStream {
    getReader: () => ByteReader
}

/**
 * An Ollama /api/chat stream (one JSON object per line) as an OpenAI event
 * stream: text deltas, tool calls (Ollama sends each one whole), the finish
 * reason, then usage and `[DONE]`.
 */
export function ollamaStreamToEventStream (body: { getReader: () => { read: () => Promise<{ done: boolean, value?: Uint8Array }>, cancel: (reason?: unknown) => Promise<void> } }, model: string): ByteStream {
    const source = body.getReader()
    const decoder = new TextDecoder()
    const encoder = new TextEncoder()
    const id = `chatcmpl-ollama-${Date.now()}`
    const created = Math.floor(Date.now() / 1000)
    let buffer = ''
    let toolIndex = 0
    let finished = false
    let ended = false
    let queue: Uint8Array[] = []
    const chunk = (choice: Record<string, any> | null, extra: Record<string, any> = {}): string =>
        `data: ${JSON.stringify({ id, object: 'chat.completion.chunk', created, model, choices: choice ? [{ index: 0, ...choice }] : [], ...extra })}\n\n`
    const convert = (line: string): string => {
        if (!line.trim() || finished) {
            return ''
        }
        const native = parseObject(line)
        if (!native) {
            return ''
        }
        if (typeof native.error === 'string') {
            finished = true
            return `data: ${JSON.stringify({ error: { message: native.error } })}\n\ndata: [DONE]\n\n`
        }
        let out = ''
        const message = isRecord(native.message) ? native.message : {}
        if (typeof message.content === 'string' && message.content) {
            out += chunk({ delta: { role: 'assistant', content: message.content }, finish_reason: null })
        }
        if (Array.isArray(message.tool_calls) && message.tool_calls.length) {
            const calls = openAiToolCalls(message.tool_calls, toolIndex)
            toolIndex += calls.length
            out += chunk({ delta: { role: 'assistant', tool_calls: calls }, finish_reason: null })
        }
        if (native.done === true) {
            finished = true
            out += chunk({ delta: {}, finish_reason: finishReason(native, toolIndex > 0) })
            out += chunk(null, { usage: usageOf(native) })
            out += 'data: [DONE]\n\n'
        }
        return out
    }
    /** Converts what has arrived; at the end, whatever is left. */
    const take = (text: string, last: boolean): void => {
        buffer += text
        let out = ''
        let lineBreak = buffer.indexOf('\n')
        while (lineBreak !== -1) {
            out += convert(buffer.slice(0, lineBreak))
            buffer = buffer.slice(lineBreak + 1)
            lineBreak = buffer.indexOf('\n')
        }
        if (last) {
            out += convert(buffer)
            buffer = ''
        }
        if (out) {
            queue.push(encoder.encode(out))
        }
    }
    const reader: ByteReader = {
        async read () {
            for (;;) {
                const next = queue.shift()
                if (next) {
                    return { done: false, value: next }
                }
                if (ended) {
                    return { done: true }
                }
                const { done, value } = await source.read()
                if (done) {
                    ended = true
                    take(decoder.decode(), true)
                } else if (value) {
                    take(decoder.decode(value, { stream: true }), false)
                }
            }
        },
        async cancel (reason) {
            ended = true
            queue = []
            await source.cancel(reason)
        },
        releaseLock () {
            // Nothing is locked.
        },
    }
    return { getReader: () => reader }
}

/** A streamed reply as fetch() would give it (see ByteStream for why it isn't a Response). */
function eventStreamResponse (stream: ByteStream): Response {
    const readAll = async (): Promise<string> => {
        const reader = stream.getReader()
        const decoder = new TextDecoder()
        let text = ''
        for (let part = await reader.read(); !part.done; part = await reader.read()) {
            text += decoder.decode(part.value, { stream: true })
        }
        return text + decoder.decode()
    }
    return { ok: true, status: 200, statusText: 'OK', headers: new Headers({ 'content-type': 'text/event-stream' }), body: stream, text: readAll } as unknown as Response
}

/** Per server and model: the most this session asked for, and the model's own limit. */
export interface OllamaContextMemory {
    asked: Map<string, number>
    modelMax: Map<string, number | null>
}

export function createOllamaContextMemory (): OllamaContextMemory {
    return { asked: new Map(), modelMax: new Map() }
}

/** JSON from an Ollama API call, or null when it fails (the chat request still goes ahead). */
async function ollamaJson (fetchImpl: FetchLike, url: string, init: RequestInit): Promise<any> {
    try {
        const response = await fetchImpl(url, init)
        return response.ok ? await response.json() : null
    } catch {
        return null
    }
}

/** An Ollama server, the model a request is for, and how to reach it. */
interface OllamaTarget {
    root: string
    model: string
    fetchImpl: FetchLike
    signal?: AbortSignal | null
}

/** The model's own context limit (`<architecture>.context_length` in /api/show), cached. */
async function modelContextLimit (target: OllamaTarget, memory: OllamaContextMemory): Promise<number | undefined> {
    const { root, model, fetchImpl, signal } = target
    const key = `${root}|${model}`
    if (!memory.modelMax.has(key)) {
        const shown = await ollamaJson(fetchImpl, `${root}/api/show`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model }), ...signal ? { signal } : {} })
        const info = isRecord(shown?.model_info) ? shown.model_info : {}
        const entry = Object.entries(info).find(([name, value]) => name.endsWith('.context_length') && typeof value === 'number')
        memory.modelMax.set(key, entry ? entry[1] as number : null)
    }
    return memory.modelMax.get(key) ?? undefined
}

/** The context the model is loaded with now (/api/ps), if it is loaded. */
async function loadedContext (target: OllamaTarget): Promise<number | undefined> {
    const { root, model, fetchImpl, signal } = target
    const running = await ollamaJson(fetchImpl, `${root}/api/ps`, { method: 'GET', ...signal ? { signal } : {} })
    const names = [model, model.includes(':') ? model : `${model}:latest`]
    const entry = (Array.isArray(running?.models) ? running.models : []).find((item: any) => names.includes(item?.name) || names.includes(item?.model))
    return typeof entry?.context_length === 'number' ? entry.context_length : undefined
}

/**
 * fetch() for an Ollama OpenAI-compatible chat request, sent to /api/chat
 * with a context that fits it; the response looks like the OpenAI one.
 * Anything else, and a server without /api/chat (not Ollama after all),
 * goes to the original URL unchanged.
 */
export async function ollamaChatFetch (url: string, init: RequestInit, using: { memory: OllamaContextMemory, fetchImpl?: FetchLike }): Promise<Response> {
    const { memory, fetchImpl = fetch } = using
    const root = ollamaNativeRoot(url)
    const body = typeof init.body === 'string' ? parseObject(init.body) : null
    if (!root || !body || !Array.isArray(body.messages) || typeof body.model !== 'string') {
        return fetchImpl(url, init)
    }
    const { model } = body
    const target: OllamaTarget = { root, model, fetchImpl, signal: init.signal }
    const key = `${root}|${model}`
    const maxTokens = body.max_tokens ?? body.max_completion_tokens
    const needed = estimateTokens(JSON.stringify({ messages: body.messages, tools: body.tools ?? [] })) + (typeof maxTokens === 'number' && maxTokens > 0 ? maxTokens : OUTPUT_RESERVE_TOKENS)
    const [modelMax, loaded] = await Promise.all([modelContextLimit(target, memory), loadedContext(target)])
    const numCtx = pickOllamaContext(needed, { modelMax, previous: memory.asked.get(key), loaded })
    memory.asked.set(key, Math.max(numCtx, memory.asked.get(key) ?? 0))

    const response = await fetchImpl(`${root}/api/chat`, { ...init, body: JSON.stringify(toOllamaChatBody(body, numCtx)) })
    if (!response.ok) {
        const text = await response.text()
        // No /api/chat here (a 404 that isn't Ollama's "model not found"): not Ollama.
        if (response.status === 404 && !/model/i.test(text)) {
            return fetchImpl(url, init)
        }
        return new Response(openAiErrorText(text, response.status), { status: response.status, statusText: response.statusText, headers: { 'content-type': 'application/json' } })
    }
    if (body.stream === true && response.body) {
        return eventStreamResponse(ollamaStreamToEventStream(response.body, model))
    }
    const text = await response.text()
    const native = parseObject(text)
    return new Response(native ? JSON.stringify(fromOllamaChatResponse(native, model)) : text, { status: 200, headers: { 'content-type': 'application/json' } })
}
