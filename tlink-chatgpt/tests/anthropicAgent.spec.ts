import {
    ANTHROPIC_AGENT_MIN_MAX_TOKENS,
    anthropicStopNotice,
    anthropicToolResultsMessage,
    appendAnthropicUserText,
    buildAnthropicAgentBody,
    parseAnthropicAgentReply,
    toAnthropicMessages,
    toAnthropicTools,
} from '../src/providers/anthropicAgent'

describe('toAnthropicTools', () => {
    it('maps OpenAI function tools to name/description/input_schema', () => {
        const schema = { type: 'object', properties: { command: { type: 'string' } }, required: ['command'], additionalProperties: false }
        expect(toAnthropicTools([
            { type: 'function', function: { name: 'run_terminal_command', description: 'Run a command', parameters: schema } },
            { type: 'function', function: { name: 'list_terminal_targets' } },
        ])).toEqual([
            { name: 'run_terminal_command', description: 'Run a command', input_schema: schema },
            { name: 'list_terminal_targets', description: '', input_schema: { type: 'object', properties: {} } },
        ])
    })
})

describe('toAnthropicMessages', () => {
    it('keeps user/assistant text turns from the first user turn on', () => {
        expect(toAnthropicMessages([
            { role: 'assistant', content: 'Welcome! Ask me anything.' },
            { role: 'user', content: 'check bgp' },
            { role: 'error', content: 'HTTP 500' },
            { role: 'assistant', content: '   ' },
            { role: 'assistant', content: 'All peers up.' },
            { role: 'user', content: 'and ospf?' },
        ])).toEqual([
            { role: 'user', content: 'check bgp' },
            { role: 'assistant', content: 'All peers up.' },
            { role: 'user', content: 'and ospf?' },
        ])
    })

    it('returns nothing when there is no user turn', () => {
        expect(toAnthropicMessages([{ role: 'assistant', content: 'hi' }])).toEqual([])
    })
})

describe('buildAnthropicAgentBody', () => {
    it('offers no tool calls on the last round, keeping the tools defined', () => {
        const tools = [{ name: 'run_terminal_command', description: 'Run', input_schema: { type: 'object', properties: {} } }]
        const last = buildAnthropicAgentBody({ model: 'claude-opus-5-5', maxTokens: 2048, system: '', noToolCalls: true }, tools, [{ role: 'user', content: 'hi' }])
        expect(last.tool_choice).toEqual({ type: 'none' })
        expect(last.tools).toEqual(tools)
        const usual = buildAnthropicAgentBody({ model: 'claude-opus-5-5', maxTokens: 2048, system: '' }, tools, [{ role: 'user', content: 'hi' }])
        expect(usual).not.toHaveProperty('tool_choice')
    })

    const tools = [{ name: 't', description: '', input_schema: { type: 'object' } }]

    it('raises a low max_tokens to the agent minimum and sends no temperature or thinking', () => {
        const body = buildAnthropicAgentBody({ model: 'claude-opus-5-5', maxTokens: 2048, system: 'You are a network assistant.' }, tools, [{ role: 'user', content: 'hi' }])
        expect(body).toEqual({
            model: 'claude-opus-5-5',
            max_tokens: ANTHROPIC_AGENT_MIN_MAX_TOKENS,
            system: 'You are a network assistant.',
            tools,
            messages: [{ role: 'user', content: 'hi' }],
        })
    })

    it('asks for a stream when told to', () => {
        expect(buildAnthropicAgentBody({ model: 'm', maxTokens: 2048, system: '', stream: true }, tools, []).stream).toBe(true)
        expect('stream' in buildAnthropicAgentBody({ model: 'm', maxTokens: 2048, system: '' }, tools, [])).toBe(false)
    })

    it('keeps a larger max_tokens and omits an empty system prompt', () => {
        const body = buildAnthropicAgentBody({ model: 'm', maxTokens: 32_000, system: '' }, tools, [])
        expect(body.max_tokens).toBe(32_000)
        expect('system' in body).toBe(false)
    })
})

describe('parseAnthropicAgentReply', () => {
    const thinking = { type: 'thinking', thinking: '', signature: 'sig-abc' }

    it('reads text and tool_use blocks and keeps the content verbatim for replay', () => {
        const payload = {
            id: 'msg_1',
            stop_reason: 'tool_use',
            content: [
                thinking,
                { type: 'text', text: 'Checking the BGP summary.' },
                { type: 'tool_use', id: 'toolu_1', name: 'run_terminal_command', input: { command: 'show bgp summary' } },
                { type: 'tool_use', id: 'toolu_2', name: 'get_terminal_output', input: { lines: 50 } },
            ],
        }
        const reply = parseAnthropicAgentReply(payload)
        expect(reply?.text).toBe('Checking the BGP summary.')
        expect(reply?.stopReason).toBe('tool_use')
        expect(reply?.toolCalls).toEqual([
            { id: 'toolu_1', type: 'function', function: { name: 'run_terminal_command', arguments: { command: 'show bgp summary' } } },
            { id: 'toolu_2', type: 'function', function: { name: 'get_terminal_output', arguments: { lines: 50 } } },
        ])
        // Same array, thinking block included, so the next request replays it unchanged.
        expect(reply?.assistantMessage).toEqual({ role: 'assistant', content: payload.content })
        expect(reply?.assistantMessage.content[0]).toBe(thinking)
    })

    it('treats a missing or non-object tool input as empty arguments', () => {
        const reply = parseAnthropicAgentReply({ stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'toolu_9', name: 'list_terminal_targets' }] })
        expect(reply?.toolCalls[0].function.arguments).toEqual({})
    })

    it('returns a final answer with no tool calls on end_turn', () => {
        const reply = parseAnthropicAgentReply({ stop_reason: 'end_turn', content: [thinking, { type: 'text', text: 'All 4 peers are Established.' }] })
        expect(reply?.toolCalls).toEqual([])
        expect(reply?.text).toBe('All 4 peers are Established.')
    })

    it('rejects payloads that are not messages', () => {
        expect(parseAnthropicAgentReply(undefined)).toBeNull()
        expect(parseAnthropicAgentReply({ type: 'error', error: { type: 'overloaded_error' } })).toBeNull()
        expect(parseAnthropicAgentReply([1, 2])).toBeNull()
    })
})

describe('anthropicStopNotice', () => {
    it('blocks tool calls from a turn cut off at max_tokens or declined', () => {
        expect(anthropicStopNotice('max_tokens', 8192)).toMatch(/cut off at 8192 tokens.*above 8192/)
        expect(anthropicStopNotice('refusal', 8192)).toMatch(/declined/)
    })

    it('lets normal turns through', () => {
        expect(anthropicStopNotice('tool_use', 8192)).toBeUndefined()
        expect(anthropicStopNotice('end_turn', 8192)).toBeUndefined()
        expect(anthropicStopNotice('stop_sequence', 8192)).toBeUndefined()
    })

    it('blocks a turn whose stream ended early or stopped for another reason', () => {
        // No stop reason: the stream broke off (e.g. overloaded_error mid tool_use).
        expect(anthropicStopNotice('', 8192)).toMatch(/ended before it finished/)
        expect(anthropicStopNotice('model_context_window_exceeded', 8192)).toMatch(/context window/)
        expect(anthropicStopNotice('pause_turn', 8192)).toMatch(/stopped \(pause_turn\)/)
    })
})

describe('anthropicToolResultsMessage', () => {
    it('puts every result in one user message, flagging failures', () => {
        expect(anthropicToolResultsMessage([
            { id: 'toolu_1', content: '{"ok":true}', isError: false },
            { id: 'toolu_2', content: '{"ok":false,"message":"User declined"}', isError: true },
        ])).toEqual({
            role: 'user',
            content: [
                { type: 'tool_result', tool_use_id: 'toolu_1', content: '{"ok":true}' },
                { type: 'tool_result', tool_use_id: 'toolu_2', content: '{"ok":false,"message":"User declined"}', is_error: true },
            ],
        })
    })
})

describe('appendAnthropicUserText', () => {
    it('joins the tool results\' user message, after its tool_result blocks', () => {
        const messages: Record<string, any>[] = [
            { role: 'user', content: 'check r1' },
            { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'run_on_terminals', input: {} }] },
            anthropicToolResultsMessage([{ id: 't1', content: 'ok', isError: false }]),
        ]
        appendAnthropicUserText(messages, 'Give your final answer now.')
        expect(messages).toHaveLength(3)
        expect(messages[2].content).toEqual([
            { type: 'tool_result', tool_use_id: 't1', content: 'ok' },
            { type: 'text', text: 'Give your final answer now.' },
        ])
    })

    it('adds a user message after an assistant turn', () => {
        const messages: Record<string, any>[] = [{ role: 'assistant', content: [{ type: 'text', text: 'Hi' }] }]
        appendAnthropicUserText(messages, 'Go on.')
        expect(messages[1]).toEqual({ role: 'user', content: [{ type: 'text', text: 'Go on.' }] })
    })
})
