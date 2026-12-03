import { interpretRawCompletion } from '../src/utils/rawCompletion'

const json = (value: unknown): string => JSON.stringify(value)

describe('interpretRawCompletion — envelopes with no answer become a readable problem', () => {
    it('gpt-oss reasoning loop that used the whole budget (the reported case)', () => {
        const body = json({
            id: 'chatcmpl-2bfec7ab',
            object: 'chat.completion',
            model: 'openai/gpt-oss-20b',
            choices: [{
                index: 0,
                message: { role: 'assistant', content: '', reasoning: 'We have a conversation. Wait, earlier the assistant had a summary for la-q5230-03? '.repeat(50) },
                finish_reason: 'length',
            }],
        })
        const result = interpretRawCompletion(body)
        expect(result).toEqual({ problem: expect.stringMatching(/whole output budget reasoning/) })
        expect(JSON.stringify(result)).not.toContain('chatcmpl')
    })

    it.each([
        ['length without reasoning', { choices: [{ message: { content: '' }, finish_reason: 'length' }] }, /Max tokens limit/],
        ['content filter', { choices: [{ message: { content: null }, finish_reason: 'content_filter' }] }, /content filter/],
        ['reasoning only, stopped normally', { choices: [{ message: { content: '', reasoning_content: 'thinking…' }, finish_reason: 'stop' }] }, /only its reasoning/],
        ['unknown finish reason', { choices: [{ message: { content: '' }, finish_reason: 'tool_calls' }] }, /finish reason: tool_calls/],
        ['provider error envelope', { error: { message: 'Rate limit reached for model' } }, /Provider error: Rate limit reached/],
        ['Gemini prompt block', { promptFeedback: { blockReason: 'SAFETY' } }, /Gemini blocked the prompt \(SAFETY\)/],
        ['Gemini response block', { candidates: [{ finishReason: 'RECITATION', content: { parts: [] } }] }, /Gemini blocked the response \(RECITATION\)/],
        ['Gemini thinking used the budget', { candidates: [{ finishReason: 'MAX_TOKENS' }] }, /Max tokens limit.*thinking/],
        ['Anthropic max_tokens', { type: 'message', content: [], stop_reason: 'max_tokens' }, /Max tokens limit/],
    ])('%s', (_label, envelope, pattern) => {
        expect(interpretRawCompletion(json(envelope))).toEqual({ problem: expect.stringMatching(pattern) })
    })

    it('reports an empty body', () => {
        expect(interpretRawCompletion('   ')).toEqual({ problem: 'Chat response was empty.' })
    })
})

describe('interpretRawCompletion — answer text is recovered from other envelope shapes', () => {
    it.each([
        ['legacy completions text', { choices: [{ text: ' hello ' }] }, 'hello'],
        ['Gemini parts', { candidates: [{ content: { parts: [{ text: 'BGP ' }, { text: 'is up' }] } }] }, 'BGP is up'],
        ['Anthropic content blocks', { type: 'message', content: [{ type: 'text', text: 'All peers Established' }] }, 'All peers Established'],
        ['Ollama native chat', { model: 'llama3.1:8b', message: { role: 'assistant', content: 'ok' }, done: true }, 'ok'],
    ])('%s', (_label, envelope, text) => {
        expect(interpretRawCompletion(json(envelope))).toEqual({ text })
    })
})

describe('interpretRawCompletion — non-envelope bodies are the answer itself', () => {
    it('streamed plain text', () => {
        expect(interpretRawCompletion('  The BGP session to 10.0.0.1 is Active.  ')).toEqual({ text: 'The BGP session to 10.0.0.1 is Active.' })
    })

    it('a model answer that is itself JSON is shown, not treated as an error', () => {
        const answer = '{"interface": "xe-0/0/1", "status": "down"}'
        expect(interpretRawCompletion(answer)).toEqual({ text: answer })
    })

    it('a JSON array answer is shown as-is', () => {
        expect(interpretRawCompletion('[1, 2, 3]')).toEqual({ text: '[1, 2, 3]' })
    })
})
