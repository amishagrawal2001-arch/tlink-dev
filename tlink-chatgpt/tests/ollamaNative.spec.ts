import { readEventStream } from '../src/providers/eventStream'
import {
    createOllamaContextMemory,
    fromOllamaChatResponse,
    ollamaChatFetch,
    ollamaNativeRoot,
    ollamaStreamToEventStream,
    openAiErrorText,
    pickOllamaContext,
    toOllamaChatBody,
} from '../src/providers/ollamaNative'
import { createOpenAiStreamAssembler } from '../src/providers/streamAssembly'

/** A body that delivers the given chunks one read() at a time. */
function streamOf (...chunks: string[]): ReadableStream<Uint8Array> {
    const encoder = new TextEncoder()
    let i = 0
    return new ReadableStream<Uint8Array>({
        pull (controller) {
            if (i < chunks.length) {
                controller.enqueue(encoder.encode(chunks[i++]))
            } else {
                controller.close()
            }
        },
    })
}

const TOOLS = [{ type: 'function', 'function': { name: 'run_on_terminals', description: 'Run a command', parameters: { type: 'object', properties: { command: { type: 'string' } } } } }]

describe('ollamaNativeRoot', () => {
    it('finds the server behind an OpenAI-compatible chat URL', () => {
        expect(ollamaNativeRoot('http://localhost:11434/v1/chat/completions')).toBe('http://localhost:11434')
        expect(ollamaNativeRoot('https://gpu.example.test/ollama/v1/chat/completions')).toBe('https://gpu.example.test/ollama')
        expect(ollamaNativeRoot('http://localhost:11434/api/chat')).toBeNull()
        expect(ollamaNativeRoot('http://localhost:11434/v1/models')).toBeNull()
    })
})

describe('pickOllamaContext', () => {
    it('asks for the smallest step that holds the request', () => {
        expect(pickOllamaContext(3000)).toBe(8192)
        expect(pickOllamaContext(9000)).toBe(16384)
        expect(pickOllamaContext(20000, { modelMax: 131072 })).toBe(32768)
    })

    it('never asks for more than the model takes', () => {
        expect(pickOllamaContext(40000, { modelMax: 32768 })).toBe(32768)
        expect(pickOllamaContext(3000, { modelMax: 4096 })).toBe(4096)
    })

    // Each new size reloads the model: keep the bigger one already in use.
    it('keeps a bigger context the session asked for, or the model is loaded with', () => {
        expect(pickOllamaContext(3000, { previous: 16384 })).toBe(16384)
        expect(pickOllamaContext(3000, { loaded: 32768, modelMax: 32768 })).toBe(32768)
        expect(pickOllamaContext(9000, { loaded: 4096 })).toBe(16384)
    })
})

describe('toOllamaChatBody', () => {
    it('sets the context and moves sampling settings into options', () => {
        const native = toOllamaChatBody({ model: 'qwen2.5-coder:3b', stream: true, messages: [{ role: 'user', content: 'hi' }], tools: TOOLS, tool_choice: 'auto', max_tokens: 1024, temperature: 0.2, stop: 'END' }, 16384)
        expect(native).toEqual({
            model: 'qwen2.5-coder:3b',
            stream: true,
            messages: [{ role: 'user', content: 'hi' }],
            tools: TOOLS,
            options: { num_ctx: 16384, num_predict: 1024, temperature: 0.2, stop: ['END'] },
        })
    })

    it('sends tool calls with object arguments, and names each tool result', () => {
        const native = toOllamaChatBody({
            model: 'm',
            messages: [
                { role: 'assistant', content: '', tool_calls: [{ id: 'call_1', type: 'function', 'function': { name: 'run_on_terminals', arguments: '{"command":"show bgp summary"}' } }] },
                { role: 'tool', tool_call_id: 'call_1', content: 'Peer 192.0.2.1 Establ' },
                { role: 'assistant', content: '', tool_calls: [{ id: 'call_2', type: 'function', 'function': { name: 'x', arguments: 'not json' } }] },
            ],
        }, 8192)
        expect(native.messages).toEqual([
            { role: 'assistant', content: '', tool_calls: [{ 'function': { name: 'run_on_terminals', arguments: { command: 'show bgp summary' } } }] },
            { role: 'tool', content: 'Peer 192.0.2.1 Establ', tool_name: 'run_on_terminals' },
            { role: 'assistant', content: '', tool_calls: [{ 'function': { name: 'x', arguments: { input: 'not json' } } }] },
        ])
    })

    it('offers no tools on a round that asks for none, and keeps text and images of a multi-part message', () => {
        const native = toOllamaChatBody({ model: 'm', messages: [{ role: 'user', content: [{ type: 'text', text: 'what is this' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,iVBORw0KGgo=' } }] }], tools: TOOLS, tool_choice: 'none' }, 8192)
        expect(native.tools).toBeUndefined()
        expect(native.messages).toEqual([{ role: 'user', content: 'what is this', images: ['iVBORw0KGgo='] }])
    })

    it('maps reasoning effort and JSON output as the OpenAI-compatible endpoint does', () => {
        expect(toOllamaChatBody({ model: 'm', messages: [], reasoning_effort: 'low' }, 8192).think).toBe('low')
        expect(toOllamaChatBody({ model: 'm', messages: [], reasoning_effort: 'none' }, 8192).think).toBe(false)
        expect(toOllamaChatBody({ model: 'm', messages: [], response_format: { type: 'json_object' } }, 8192).format).toBe('json')
    })
})

describe('fromOllamaChatResponse', () => {
    it('gives the reply, its tool calls with string arguments, the finish reason and usage', () => {
        const reply = fromOllamaChatResponse({
            model: 'qwen2.5-coder:3b',
            message: { role: 'assistant', content: '', tool_calls: [{ 'function': { name: 'run_on_terminals', arguments: { command: 'show bgp summary', targets: ['all'] } } }] },
            done: true,
            done_reason: 'stop',
            prompt_eval_count: 7311,
            eval_count: 40,
        }, 'qwen2.5-coder:3b')
        const choice = reply.choices[0]
        expect(choice.finish_reason).toBe('tool_calls')
        expect(choice.message.tool_calls).toHaveLength(1)
        expect(choice.message.tool_calls[0]).toMatchObject({ type: 'function', 'function': { name: 'run_on_terminals', arguments: '{"command":"show bgp summary","targets":["all"]}' } })
        expect(typeof choice.message.tool_calls[0].id).toBe('string')
        expect(reply.usage).toEqual({ prompt_tokens: 7311, completion_tokens: 40, total_tokens: 7351 })
    })

    it('says when the answer hit the length limit', () => {
        expect(fromOllamaChatResponse({ message: { role: 'assistant', content: 'partial' }, done: true, done_reason: 'length' }, 'm').choices[0]).toMatchObject({ finish_reason: 'length', message: { content: 'partial' } })
    })
})

describe('openAiErrorText', () => {
    // AI Chat offers to download a missing model when the message says so.
    it('puts Ollama\'s error where AI Chat reads it', () => {
        expect(JSON.parse(openAiErrorText('{"error":"model \'qwen9:1b\' not found"}', 404))).toEqual({ error: { message: 'model \'qwen9:1b\' not found', type: 'api_error' } })
        expect(JSON.parse(openAiErrorText('upstream down', 502)).error.message).toBe('upstream down')
    })
})

describe('ollamaStreamToEventStream', () => {
    it('reads as an OpenAI stream: text, tool calls, finish reason and usage', async () => {
        const lines = [
            { model: 'm', message: { role: 'assistant', content: 'Checking ' }, done: false },
            { model: 'm', message: { role: 'assistant', content: 'BGP.' }, done: false },
            { model: 'm', message: { role: 'assistant', content: '', tool_calls: [{ 'function': { name: 'run_on_terminals', arguments: { command: 'show bgp summary' } } }] }, done: false },
            { model: 'm', message: { role: 'assistant', content: '' }, done: true, done_reason: 'stop', prompt_eval_count: 7311, eval_count: 25 },
        ].map(line => JSON.stringify(line) + '\n').join('')
        // Split mid-line, as a network read can.
        const body = ollamaStreamToEventStream(streamOf(lines.slice(0, 50), lines.slice(50, 230), lines.slice(230)), 'm') as unknown as ReadableStream<Uint8Array>
        const assembler = createOpenAiStreamAssembler()
        const texts: string[] = []
        const result = await readEventStream(body, { onEvent: assembler.onEvent, onText: text => texts.push(text) })
        expect(result.text).toBe('Checking BGP.')
        expect(texts).toEqual(['Checking ', 'Checking BGP.'])
        expect(result.finishReason).toBe('tool_calls')
        expect(result.usage).toMatchObject({ input: 7311, output: 25 })
        const message = (assembler.result() as any).choices[0].message
        expect(message.tool_calls[0].function).toEqual({ name: 'run_on_terminals', arguments: '{"command":"show bgp summary"}' })
    })

    it('passes an error in the stream on', async () => {
        const result = await readEventStream(ollamaStreamToEventStream(streamOf('{"error":"out of memory"}\n'), 'm') as unknown as ReadableStream<Uint8Array>)
        expect(result.errorMessage).toBe('out of memory')
    })
})

describe('ollamaChatFetch', () => {
    const openAiBody = (extra: Record<string, unknown> = {}) => JSON.stringify({ model: 'qwen2.5-coder:3b', stream: false, messages: [{ role: 'system', content: 'x'.repeat(21000) }, { role: 'user', content: 'Check BGP summary' }], tools: TOOLS, max_tokens: 2048, ...extra })

    function fakeOllama (chat: (body: any) => Response, loaded?: number) {
        const calls: { url: string, body?: any }[] = []
        const fetchImpl = async (url: string, init: RequestInit): Promise<Response> => {
            const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined
            calls.push({ url, body })
            if (url.endsWith('/api/show')) {
                return new Response(JSON.stringify({ model_info: { 'general.architecture': 'qwen2', 'qwen2.context_length': 32768 } }))
            }
            if (url.endsWith('/api/ps')) {
                return new Response(JSON.stringify({ models: loaded ? [{ name: 'qwen2.5-coder:3b', model: 'qwen2.5-coder:3b', context_length: loaded }] : [] }))
            }
            return chat(body)
        }
        return { calls, fetchImpl }
    }

    // Seen with Ollama's default 4096: a 7,300-token agent request was cut, and the model never saw the terminal tools.
    it('sends the request to /api/chat with a context that holds it, and answers in the OpenAI shape', async () => {
        const server = fakeOllama(() => new Response(JSON.stringify({ model: 'qwen2.5-coder:3b', message: { role: 'assistant', content: 'All peers up.' }, done: true, done_reason: 'stop', prompt_eval_count: 7100, eval_count: 5 })))
        const memory = createOllamaContextMemory()
        const response = await ollamaChatFetch('http://localhost:11434/v1/chat/completions', { method: 'POST', body: openAiBody() }, { memory, fetchImpl: server.fetchImpl })
        const chat = server.calls.find(call => call.url === 'http://localhost:11434/api/chat')
        expect(chat?.body.options.num_ctx).toBe(16384)
        expect(chat?.body.tools).toEqual(TOOLS)
        const reply = await response.json()
        expect(reply.choices[0].message.content).toBe('All peers up.')
        expect(reply.usage.prompt_tokens).toBe(7100)

        // A smaller request later keeps the size already loaded: no reload.
        await ollamaChatFetch('http://localhost:11434/v1/chat/completions', { method: 'POST', body: JSON.stringify({ model: 'qwen2.5-coder:3b', messages: [{ role: 'user', content: 'hi' }] }) }, { memory, fetchImpl: server.fetchImpl })
        expect(server.calls.filter(call => call.url.endsWith('/api/chat')).map(call => call.body.options.num_ctx)).toEqual([16384, 16384])
    })

    const ndjson = '{"message":{"role":"assistant","content":"ok"},"done":false}\n{"message":{"role":"assistant","content":""},"done":true,"done_reason":"stop"}\n'

    it('streams as OpenAI events', async () => {
        const server = fakeOllama(() => new Response(streamOf(ndjson), { headers: { 'content-type': 'application/x-ndjson' } }))
        const response = await ollamaChatFetch('http://localhost:11434/v1/chat/completions', { method: 'POST', body: openAiBody({ stream: true }) }, { memory: createOllamaContextMemory(), fetchImpl: server.fetchImpl })
        expect(response.ok).toBe(true)
        expect(response.headers.get('content-type')).toBe('text/event-stream')
        expect((await readEventStream(response.body!)).text).toBe('ok')
    })

    // In AI Chat's window ReadableStream is Node's and Response is Chromium's:
    // a Response built around the converted stream read as "[object ReadableStream]".
    it('builds the streamed reply without the global ReadableStream or Response', async () => {
        const server = fakeOllama(() => new Response(streamOf(ndjson), { headers: { 'content-type': 'application/x-ndjson' } }))
        const saved = { ReadableStream: globalThis.ReadableStream, Response: globalThis.Response }
        const refuse = function () { throw new Error('not usable here') } as any
        try {
            const response = await ollamaChatFetch('http://localhost:11434/v1/chat/completions', { method: 'POST', body: openAiBody({ stream: true }) }, {
                memory: createOllamaContextMemory(),
                fetchImpl: async (url, init) => {
                    const real = await server.fetchImpl(url, init)
                    if (url.endsWith('/api/chat')) {
                        globalThis.ReadableStream = refuse
                        globalThis.Response = refuse
                    }
                    return real
                },
            })
            expect(await response.text()).toContain('"content":"ok"')
        } finally {
            globalThis.ReadableStream = saved.ReadableStream
            globalThis.Response = saved.Response
        }
    })

    it('reports a missing model as AI Chat expects', async () => {
        const server = fakeOllama(() => new Response('{"error":"model \'qwen2.5-coder:3b\' not found"}', { status: 404 }))
        const response = await ollamaChatFetch('http://localhost:11434/v1/chat/completions', { method: 'POST', body: openAiBody() }, { memory: createOllamaContextMemory(), fetchImpl: server.fetchImpl })
        expect(response.status).toBe(404)
        expect((await response.json()).error.message).toContain('not found')
    })

    it('falls back to the OpenAI endpoint on a server without /api/chat', async () => {
        const server = fakeOllama(() => new Response('404 page not found', { status: 404 }))
        const wrapped = async (url: string, init: RequestInit): Promise<Response> => url.endsWith('/v1/chat/completions') ? new Response('{"choices":[{"message":{"content":"from v1"}}]}') : server.fetchImpl(url, init)
        const response = await ollamaChatFetch('http://localhost:1234/v1/chat/completions', { method: 'POST', body: openAiBody() }, { memory: createOllamaContextMemory(), fetchImpl: wrapped })
        expect((await response.json()).choices[0].message.content).toBe('from v1')
    })

    it('leaves other requests alone', async () => {
        const seen: string[] = []
        const fetchImpl = async (url: string): Promise<Response> => { seen.push(url); return new Response('{}') }
        await ollamaChatFetch('http://localhost:11434/v1/models', { method: 'GET' }, { memory: createOllamaContextMemory(), fetchImpl })
        expect(seen).toEqual(['http://localhost:11434/v1/models'])
    })
})
