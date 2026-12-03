import { applyReasoningEffort, normalizeReasoningEffort, supportsReasoningEffort } from '../src/providers/reasoning'
import { createOpenAiProvider } from '../src/providers/openai'
import { createStubDeps, settings } from './helpers/providerDeps'

describe('supportsReasoningEffort', () => {
    it.each([
        ['groq', 'openai/gpt-oss-20b'],
        ['groq', 'openai/gpt-oss-120b'],
        ['ollama', 'gpt-oss:20b'],
        ['openai-compatible', 'GPT-OSS-120B'],
        ['openai', 'gpt-oss-120b'],
    ] as const)('%s / %s', (provider, model) => {
        expect(supportsReasoningEffort(provider, model)).toBe(true)
    })

    it.each([
        ['groq', 'llama-3.3-70b-versatile'],
        ['ollama', 'llama3.1:8b'],
        ['openai', 'gpt-4o-mini'],
        ['anthropic', 'gpt-oss-20b'],
        ['gemini', 'gpt-oss-20b'],
    ] as const)('not %s / %s', (provider, model) => {
        expect(supportsReasoningEffort(provider, model)).toBe(false)
    })
})

describe('normalizeReasoningEffort', () => {
    it.each([['low', 'low'], [' HIGH ', 'high'], ['Medium', 'medium']])('%p → %p', (input, output) => {
        expect(normalizeReasoningEffort(input)).toBe(output)
    })

    it.each(['', 'minimal', 'max', undefined, null, 3])('%p → default', (input) => {
        expect(normalizeReasoningEffort(input)).toBe('')
    })
})

describe('applyReasoningEffort', () => {
    it('adds reasoning_effort for gpt-oss when a level is chosen', () => {
        const body: Record<string, unknown> = {}
        applyReasoningEffort(body, settings({ provider: 'groq', model: 'openai/gpt-oss-20b', reasoningEffort: 'low' }))
        expect(body.reasoning_effort).toBe('low')
    })

    it('leaves the field out on Default, so the provider decides', () => {
        const body: Record<string, unknown> = {}
        applyReasoningEffort(body, settings({ provider: 'groq', model: 'openai/gpt-oss-20b', reasoningEffort: '' }))
        expect(body).not.toHaveProperty('reasoning_effort')
    })

    it('never sends it to a model that does not accept it, even if a stale level is saved', () => {
        const body: Record<string, unknown> = {}
        applyReasoningEffort(body, settings({ provider: 'groq', model: 'llama-3.3-70b-versatile', reasoningEffort: 'high' }))
        expect(body).not.toHaveProperty('reasoning_effort')
    })
})

describe('OpenAI-compatible provider sends reasoning_effort on the wire', () => {
    it('includes it in the /chat/completions body for gpt-oss', async () => {
        const stub = createStubDeps()
        stub.setFetchPayloadResult('ok')
        await createOpenAiProvider(stub.deps).complete(
            settings({ provider: 'groq', model: 'openai/gpt-oss-20b', baseUrl: 'https://api.groq.com/openai/v1', reasoningEffort: 'low' }),
        )
        const body = JSON.parse(String(stub.calls[0].init.body))
        expect(body.reasoning_effort).toBe('low')
        expect(body.model).toBe('openai/gpt-oss-20b')
    })

    it('omits it on Default', async () => {
        const stub = createStubDeps()
        stub.setFetchPayloadResult('ok')
        await createOpenAiProvider(stub.deps).complete(
            settings({ provider: 'groq', model: 'openai/gpt-oss-20b', baseUrl: 'https://api.groq.com/openai/v1' }),
        )
        expect(JSON.parse(String(stub.calls[0].init.body))).not.toHaveProperty('reasoning_effort')
    })
})
