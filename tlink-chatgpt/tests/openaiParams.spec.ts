import { applySamplingParams, isOpenAiReasoningModel } from '../src/providers/openaiParams'
import { createOpenAiProvider } from '../src/providers/openai'
import { createStubDeps, settings } from './helpers/providerDeps'

describe('isOpenAiReasoningModel', () => {
    it.each(['o1', 'o1-mini', 'o3-mini', 'o4-mini', 'gpt-5', 'gpt-5-mini', 'O3-mini'])('openai / %s is a reasoning model', (model) => {
        expect(isOpenAiReasoningModel('openai', model)).toBe(true)
    })

    it.each([
        ['openai', 'gpt-4o-mini'],
        ['openai', 'gpt-4.1'],
        ['openai', 'omni-moderation-latest'],
        ['groq', 'openai/gpt-oss-20b'],
        ['openai-compatible', 'o3-mini'],
        ['ollama', 'gpt-5'],
    ] as const)('%s / %s is not', (provider, model) => {
        expect(isOpenAiReasoningModel(provider, model)).toBe(false)
    })
})

describe('applySamplingParams', () => {
    it('sends max_completion_tokens and no temperature to an OpenAI reasoning model', () => {
        const body: Record<string, unknown> = {}
        applySamplingParams(body, { provider: 'openai', model: 'o3-mini', maxTokens: 4096, temperature: 0.2 })
        expect(body).toEqual({ max_completion_tokens: 4096 })
    })

    it('keeps max_tokens + temperature for everything else', () => {
        const body: Record<string, unknown> = {}
        applySamplingParams(body, { provider: 'openai', model: 'gpt-4o-mini', maxTokens: 2048, temperature: 0.2 })
        expect(body).toEqual({ max_tokens: 2048, temperature: 0.2 })
    })
})

describe('OpenAI provider on the wire', () => {
    it('chat request to o3-mini has no max_tokens or temperature', async () => {
        const stub = createStubDeps()
        stub.setFetchPayloadResult('ok')
        await createOpenAiProvider(stub.deps).complete(settings({ provider: 'openai', model: 'o3-mini', maxTokens: 4096 }))
        const body = JSON.parse(String(stub.calls[0].init.body))
        expect(body.max_completion_tokens).toBe(4096)
        expect(body).not.toHaveProperty('max_tokens')
        expect(body).not.toHaveProperty('temperature')
    })

    it('connection probe to o3-mini gets a budget it can think in', async () => {
        const stub = createStubDeps()
        stub.setFetchPayloadResult(JSON.stringify({ choices: [{ message: { content: 'OK' } }] }))
        await createOpenAiProvider(stub.deps).diagnose(settings({ provider: 'openai', model: 'o3-mini' }))
        const body = JSON.parse(String(stub.calls[0].init.body))
        expect(body.max_completion_tokens).toBe(512)
        expect(body).not.toHaveProperty('temperature')
    })

    it('connection probe to gpt-4o-mini is unchanged (12 tokens, temperature 0)', async () => {
        const stub = createStubDeps()
        stub.setFetchPayloadResult(JSON.stringify({ choices: [{ message: { content: 'OK' } }] }))
        await createOpenAiProvider(stub.deps).diagnose(settings({ provider: 'openai', model: 'gpt-4o-mini' }))
        const body = JSON.parse(String(stub.calls[0].init.body))
        expect(body).toEqual(expect.objectContaining({ max_tokens: 12, temperature: 0 }))
    })
})
