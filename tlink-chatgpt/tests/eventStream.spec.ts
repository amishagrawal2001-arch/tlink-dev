import { addUsage, describeStreamEnd, readEventStream, usageFromPayload } from '../src/providers/eventStream'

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

const sse = (payload: unknown): string => `data: ${JSON.stringify(payload)}\n\n`
const openaiDelta = (content: string, finish: string | null = null): string => sse({ choices: [{ delta: { content }, finish_reason: finish }] })

describe('readEventStream — OpenAI dialect', () => {
    it('accumulates deltas, reports the finish reason and usage', async () => {
        const seen: string[] = []
        const result = await readEventStream(streamOf(
            openaiDelta('BGP '),
            openaiDelta('is up', 'stop'),
            sse({ choices: [], usage: { prompt_tokens: 120, completion_tokens: 8 } }),
            'data: [DONE]\n\n',
        ), { onText: t => seen.push(t) })
        expect(result).toEqual({ text: 'BGP is up', finishReason: 'stop', usage: { input: 120, output: 8 } })
        expect(seen).toEqual(['BGP ', 'BGP is up'])
    })

    it('reports finish_reason length when the reply was cut off', async () => {
        const result = await readEventStream(streamOf(openaiDelta('Peers: 3 of 4 '), openaiDelta('Established and', 'length'), 'data: [DONE]\n\n'))
        expect(result.finishReason).toBe('length')
        expect(result.text).toBe('Peers: 3 of 4 Established and')
    })

    it('captures an {error} chunk from an OpenAI-compatible server', async () => {
        const result = await readEventStream(streamOf(openaiDelta('Partial '), sse({ error: { message: 'Upstream model crashed', code: 'server_error' } })))
        expect(result.errorMessage).toBe('Upstream model crashed (server_error)')
        expect(result.text).toBe('Partial')
    })

    it('handles an event split across chunk boundaries', async () => {
        const event = openaiDelta('split across reads')
        const result = await readEventStream(streamOf(event.slice(0, 13), event.slice(13, 30), event.slice(30)))
        expect(result.text).toBe('split across reads')
    })

    it('keeps a final event that has no trailing newline', async () => {
        const result = await readEventStream(streamOf(openaiDelta('first '), `data: ${JSON.stringify({ choices: [{ delta: { content: 'last' } }] })}`))
        expect(result.text).toBe('first last')
    })

    it('decodes a multi-byte character split across chunks', async () => {
        const bytes = new TextEncoder().encode(openaiDelta('→ done'))
        const cut = bytes.indexOf(0xe2) + 1
        const body = new ReadableStream<Uint8Array>({
            start (controller) {
                controller.enqueue(bytes.slice(0, cut))
                controller.enqueue(bytes.slice(cut))
                controller.close()
            },
        })
        expect((await readEventStream(body)).text).toBe('→ done')
    })

    it('calls onBytes for every chunk read', async () => {
        let reads = 0
        await readEventStream(streamOf(openaiDelta('a'), openaiDelta('b'), openaiDelta('c')), { onBytes: () => { reads++ } })
        expect(reads).toBe(3)
    })

    it('stops at [DONE] and ignores malformed lines', async () => {
        const result = await readEventStream(streamOf(openaiDelta('ok'), 'data: {not json\n\n', ': keep-alive\n\n', 'data: [DONE]\n\n', openaiDelta('after done')))
        expect(result.text).toBe('ok')
    })
})

describe('readEventStream — Anthropic', () => {
    it('reads content_block_delta text, stop_reason and usage', async () => {
        const result = await readEventStream(streamOf(
            'event: message_start\n' + sse({ type: 'message_start', message: { usage: { input_tokens: 50, output_tokens: 1 } } }),
            'event: content_block_delta\n' + sse({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'All good' } }),
            'event: message_delta\n' + sse({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 3 } }),
        ))
        expect(result).toEqual({ text: 'All good', finishReason: 'end_turn', usage: { input: 50, output: 3 } })
    })

    it('captures an overloaded_error event', async () => {
        const result = await readEventStream(streamOf(
            'event: error\n' + sse({ type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }),
        ))
        expect(result).toEqual({ text: '', errorMessage: 'Overloaded (overloaded_error)' })
    })
})

describe('describeStreamEnd', () => {
    it('is silent for a normal finish', () => {
        expect(describeStreamEnd({ text: 'ok', finishReason: 'stop' })).toEqual({})
        expect(describeStreamEnd({ text: 'ok', finishReason: 'end_turn' })).toEqual({})
        expect(describeStreamEnd({ text: 'ok' })).toEqual({})
    })

    it('adds a notice to a partial answer cut off at Max tokens', () => {
        expect(describeStreamEnd({ text: 'partial', finishReason: 'length' }).notice).toMatch(/Max tokens/)
        expect(describeStreamEnd({ text: 'partial', finishReason: 'max_tokens' }).notice).toMatch(/Max tokens/)
    })

    it('turns an empty Max-tokens stream into a failure, not a blank reply', () => {
        expect(describeStreamEnd({ text: '', finishReason: 'length' }).failure).toMatch(/before any text was produced/)
    })

    it('reports an in-stream provider error instead of the reasoning-budget hint', () => {
        expect(describeStreamEnd({ text: '', errorMessage: 'Overloaded (overloaded_error)' }))
            .toEqual({ failure: 'Provider error: Overloaded (overloaded_error)' })
        expect(describeStreamEnd({ text: 'half an answer', errorMessage: 'Overloaded' }).notice).toMatch(/provider error: Overloaded/)
    })

    it('handles the content filter', () => {
        expect(describeStreamEnd({ text: 'x', finishReason: 'content_filter' }).notice).toMatch(/content filter/)
        expect(describeStreamEnd({ text: '', finishReason: 'content_filter' }).failure).toMatch(/content filter/)
    })
})

describe('usageFromPayload — non-streamed replies (agent mode, Gemini)', () => {
    it('reads OpenAI-dialect usage', () => {
        expect(usageFromPayload(JSON.stringify({ choices: [], usage: { prompt_tokens: 900, completion_tokens: 40 } }))).toEqual({ input: 900, output: 40 })
    })

    it('reads Anthropic usage', () => {
        expect(usageFromPayload(JSON.stringify({ type: 'message', content: [], usage: { input_tokens: 70, output_tokens: 12 } }))).toEqual({ input: 70, output: 12 })
    })

    it('reads Gemini usageMetadata', () => {
        expect(usageFromPayload(JSON.stringify({ candidates: [], usageMetadata: { promptTokenCount: 300, candidatesTokenCount: 25, totalTokenCount: 325 } }))).toEqual({ input: 300, output: 25 })
    })

    it('returns undefined for streamed text or a body without usage', () => {
        expect(usageFromPayload('plain streamed answer')).toBeUndefined()
        expect(usageFromPayload(JSON.stringify({ choices: [] }))).toBeUndefined()
    })
})

describe('addUsage', () => {
    it('sums the rounds of an agent turn', () => {
        const rounds = [{ input: 1000, output: 50 }, { input: 1400, output: 80 }, { input: 1900, output: 300 }]
        expect(rounds.reduce<ReturnType<typeof addUsage>>((total, u) => addUsage(total, u), undefined)).toEqual({ input: 4300, output: 430 })
    })

    it('handles missing sides', () => {
        expect(addUsage(undefined, { input: 5 })).toEqual({ input: 5 })
        expect(addUsage({ output: 3 }, undefined)).toEqual({ output: 3 })
        expect(addUsage({ input: 1 }, { output: 2 })).toEqual({ input: 1, output: 2 })
        expect(addUsage(undefined, undefined)).toBeUndefined()
    })
})
