import { createAnthropicStreamAssembler, createOpenAiStreamAssembler } from '../src/providers/streamAssembly'
import { readEventStream } from '../src/providers/eventStream'
import { parseAnthropicAgentReply } from '../src/providers/anthropicAgent'

function feed (assembler: { onEvent: (payload: unknown) => void }, events: unknown[]): void {
    for (const event of events) {
        assembler.onEvent(event)
    }
}

const anthropicToolRound = [
    { type: 'message_start', message: { id: 'msg_1', type: 'message', role: 'assistant', content: [], model: 'claude-opus-5-5', stop_reason: null, usage: { input_tokens: 1200, output_tokens: 1 } } },
    { type: 'ping' },
    { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'EqQBCkYIAxgCIkB' } },
    { type: 'content_block_stop', index: 0 },
    { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Checking BGP ' } },
    { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'on all three routers.' } },
    { type: 'content_block_stop', index: 1 },
    { type: 'content_block_start', index: 2, content_block: { type: 'tool_use', id: 'toolu_01', name: 'run_on_terminals', input: {} } },
    { type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: '' } },
    { type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: '{"command": "show bgp sum' } },
    { type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: 'mary", "targets": ["core-r1", "core-r2"]}' } },
    { type: 'content_block_stop', index: 2 },
    { type: 'message_delta', delta: { stop_reason: 'tool_use', stop_sequence: null }, usage: { output_tokens: 87 } },
    { type: 'message_stop' },
]

describe('createAnthropicStreamAssembler', () => {
    it('rebuilds the message a non-streamed request returns, thinking signature included', () => {
        const assembler = createAnthropicStreamAssembler()
        expect(assembler.hasEvents()).toBe(false)
        feed(assembler, anthropicToolRound)
        expect(assembler.hasEvents()).toBe(true)
        expect(assembler.result()).toEqual({
            content: [
                { type: 'thinking', thinking: '', signature: 'EqQBCkYIAxgCIkB' },
                { type: 'text', text: 'Checking BGP on all three routers.' },
                { type: 'tool_use', id: 'toolu_01', name: 'run_on_terminals', input: { command: 'show bgp summary', targets: ['core-r1', 'core-r2'] } },
            ],
            stop_reason: 'tool_use',
            usage: { input_tokens: 1200, output_tokens: 87 },
        })
    })

    it('feeds the agent reply parser directly', () => {
        const assembler = createAnthropicStreamAssembler()
        feed(assembler, anthropicToolRound)
        const reply = parseAnthropicAgentReply(assembler.result())
        expect(reply?.text).toBe('Checking BGP on all three routers.')
        expect(reply?.toolCalls[0].function).toEqual({ name: 'run_on_terminals', arguments: { command: 'show bgp summary', targets: ['core-r1', 'core-r2'] } })
    })

    it('keeps a tool call with no input fragments as {}', () => {
        const assembler = createAnthropicStreamAssembler()
        feed(assembler, [
            { type: 'message_start', message: { usage: { input_tokens: 5 } } },
            { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'toolu_2', name: 'list_terminal_targets', input: {} } },
            { type: 'content_block_stop', index: 0 },
            { type: 'message_delta', delta: { stop_reason: 'tool_use' } },
        ])
        expect((assembler.result().content as unknown[])[0]).toEqual({ type: 'tool_use', id: 'toolu_2', name: 'list_terminal_targets', input: {} })
    })

    it('starts over on a retry', () => {
        const assembler = createAnthropicStreamAssembler()
        feed(assembler, anthropicToolRound.slice(0, 8))
        assembler.reset()
        expect(assembler.hasEvents()).toBe(false)
        feed(assembler, anthropicToolRound)
        expect((assembler.result().content as unknown[])).toHaveLength(3)
    })

    it('a second message_start (new attempt) discards the partial one', () => {
        const assembler = createAnthropicStreamAssembler()
        feed(assembler, anthropicToolRound.slice(0, 9))
        feed(assembler, anthropicToolRound)
        expect((assembler.result().content as unknown[])).toHaveLength(3)
    })
})

describe('createOpenAiStreamAssembler', () => {
    it('joins text and tool-call fragments by index', () => {
        const assembler = createOpenAiStreamAssembler()
        feed(assembler, [
            { id: 'c1', choices: [{ index: 0, delta: { role: 'assistant', content: null, tool_calls: [{ index: 0, id: 'call_a', type: 'function', function: { name: 'run_terminal_command', arguments: '' } }] } }] },
            { id: 'c1', choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: '{"comm' } }] } }] },
            { id: 'c1', choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: 'and":"show version"}' } }] } }] },
            { id: 'c1', choices: [{ index: 0, delta: { tool_calls: [{ index: 1, id: 'call_b', type: 'function', function: { name: 'update_plan', arguments: '{"steps":[]}' } }] } }] },
            { id: 'c1', choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] },
            { id: 'c1', choices: [], usage: { prompt_tokens: 10, completion_tokens: 4 } },
        ])
        expect(assembler.result()).toEqual({
            choices: [{
                message: {
                    role: 'assistant',
                    content: '',
                    tool_calls: [
                        { id: 'call_a', type: 'function', 'function': { name: 'run_terminal_command', arguments: '{"command":"show version"}' } },
                        { id: 'call_b', type: 'function', 'function': { name: 'update_plan', arguments: '{"steps":[]}' } },
                    ],
                },
                finish_reason: 'tool_calls',
            }],
        })
    })

    it('handles whole tool calls in one chunk with object arguments (Ollama style)', () => {
        const assembler = createOpenAiStreamAssembler()
        feed(assembler, [
            { choices: [{ delta: { role: 'assistant', content: '', tool_calls: [{ id: 'call_x', function: { name: 'list_terminal_targets', arguments: {} } }] } }] },
            { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
        ])
        const message = (assembler.result().choices as any[])[0].message
        expect(message.tool_calls).toEqual([{ id: 'call_x', type: 'function', 'function': { name: 'list_terminal_targets', arguments: '{}' } }])
    })

    it('collects a plain text answer with no tool calls', () => {
        const assembler = createOpenAiStreamAssembler()
        feed(assembler, [
            { choices: [{ delta: { content: 'All peers ' } }] },
            { choices: [{ delta: { content: 'are up.' }, finish_reason: 'stop' }] },
        ])
        expect((assembler.result().choices as any[])[0].message).toEqual({ role: 'assistant', content: 'All peers are up.' })
    })

    it('ignores events of another API', () => {
        const assembler = createOpenAiStreamAssembler()
        feed(assembler, anthropicToolRound)
        expect(assembler.hasEvents()).toBe(false)
    })
})

describe('readEventStream onEvent hook', () => {
    it('passes every parsed event through, and still collects the text', async () => {
        const sse = anthropicToolRound.map(event => `event: ${(event as { type: string }).type}\ndata: ${JSON.stringify(event)}\n\n`).join('')
        const body = new ReadableStream<Uint8Array>({
            start (controller) {
                // Split mid-event to exercise line buffering.
                const bytes = new TextEncoder().encode(sse)
                controller.enqueue(bytes.slice(0, 700))
                controller.enqueue(bytes.slice(700))
                controller.close()
            },
        })
        const assembler = createAnthropicStreamAssembler()
        const result = await readEventStream(body, { onEvent: assembler.onEvent })
        expect(result.text).toBe('Checking BGP on all three routers.')
        expect(result.finishReason).toBe('tool_use')
        expect((assembler.result().content as unknown[])).toHaveLength(3)
    })
})
