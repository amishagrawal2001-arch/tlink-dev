/**
 * Anthropic provider tests. The 2026-10-21 /messages API has
 * three load-bearing quirks regression-tested here:
 *   1. auth headers: x-api-key + anthropic-version + browser-access
 *   2. the request payload must NOT carry `temperature`
 *   3. streamed output comes back as accumulated text (not a JSON
 *      envelope) and the thinking-exhaust path needs the "raise
 *      max tokens" hint instead of silent drop.
 */

import { createAnthropicProvider } from '../src/providers/anthropic'
import { createStubDeps, settings } from './helpers/providerDeps'

const anthropicSettings = (overrides = {}) => settings({
    provider: 'anthropic',
    providerLabel: 'Anthropic',
    baseUrl: 'https://api.anthropic.com/v1',
    model: 'claude-sonnet-5-5',
    apiKey: 'sk-ant-test',
    ...overrides,
})

describe('createAnthropicProvider', () => {
    describe('complete()', () => {
        it('POSTs to {baseUrl}/messages with all three Anthropic headers', async () => {
            const stub = createStubDeps()
            stub.setFetchPayloadResult('hi from claude')
            const provider = createAnthropicProvider(stub.deps)

            await provider.complete(anthropicSettings())

            const { url, init } = stub.calls[0]
            expect(url).toBe('https://api.anthropic.com/v1/messages')
            expect(init.headers).toMatchObject({
                'Content-Type': 'application/json',
                'x-api-key': 'sk-ant-test',
                'anthropic-version': '2026-10-21',
                'anthropic-dangerous-direct-browser-access': 'true',
            })
        })

        it('DOES NOT send `temperature` in the payload (2026-10-21 rejects it)', async () => {
            const stub = createStubDeps()
            stub.setFetchPayloadResult('ok')
            const provider = createAnthropicProvider(stub.deps)

            await provider.complete(anthropicSettings({ temperature: 0.75 }))
            const body = JSON.parse(stub.calls[0].init.body as string)
            expect(body).not.toHaveProperty('temperature')
        })

        it('sends model, max_tokens, stream:true, messages in the Anthropic shape', async () => {
            const stub = createStubDeps({
                history: [
                    { role: 'user', content: 'ping' },
                    { role: 'assistant', content: 'pong' },
                    { role: 'user', content: 'again?' },
                ],
            })
            stub.setFetchPayloadResult('ok')
            const provider = createAnthropicProvider(stub.deps)

            await provider.complete(anthropicSettings({ systemPrompt: 'be terse' }))
            const body = JSON.parse(stub.calls[0].init.body as string)
            expect(body).toMatchObject({
                model: 'claude-sonnet-5-5',
                max_tokens: 2048,
                stream: true,
                system: 'be terse',
            })
            expect(body.messages).toEqual([
                { role: 'user', content: 'ping' },
                { role: 'assistant', content: 'pong' },
                { role: 'user', content: 'again?' },
            ])
        })

        it('omits `system` when systemPrompt is empty', async () => {
            const stub = createStubDeps()
            stub.setFetchPayloadResult('ok')
            const provider = createAnthropicProvider(stub.deps)

            await provider.complete(anthropicSettings())
            const body = JSON.parse(stub.calls[0].init.body as string)
            expect(body.system).toBeUndefined()
        })

        it('returns streamed text verbatim when it does not look like a JSON envelope', async () => {
            const stub = createStubDeps()
            stub.setFetchPayloadResult('streamed answer, no braces here')
            const provider = createAnthropicProvider(stub.deps)
            expect(await provider.complete(anthropicSettings())).toBe('streamed answer, no braces here')
        })

        it('returns the max-tokens hint when the streamed payload is empty', async () => {
            // Thinking-exhaust case on opus/sonnet 5.5 — the entire
            // budget went to internal reasoning and no visible text
            // emerged.
            const stub = createStubDeps()
            stub.setFetchPayloadResult('')
            const provider = createAnthropicProvider(stub.deps)
            const result = await provider.complete(anthropicSettings({ maxTokens: 512 }))
            expect(result).toMatch(/used all 512 output tokens/)
            expect(result).toMatch(/Raise \*\*Max Tokens\*\*/)
        })

        it('parses a JSON body that slipped through (non-streamed fallback)', async () => {
            const stub = createStubDeps()
            stub.setFetchPayloadResult(JSON.stringify({
                content: [
                    { type: 'text', text: 'hello there' },
                ],
            }))
            const provider = createAnthropicProvider(stub.deps)
            expect(await provider.complete(anthropicSettings())).toBe('hello there')
        })

        it('surfaces the max-tokens hint when a thinking-only envelope arrives with stop_reason=max_tokens', async () => {
            const stub = createStubDeps()
            stub.setFetchPayloadResult(JSON.stringify({
                content: [
                    { type: 'thinking', thinking: 'internal monologue' },
                ],
                stop_reason: 'max_tokens',
            }))
            const provider = createAnthropicProvider(stub.deps)
            const result = await provider.complete(anthropicSettings({ maxTokens: 1024 }))
            expect(result).toMatch(/used all 1024 output tokens/)
        })

        it('surfaces the cut-off hint when stop_reason=max_tokens without a thinking block', async () => {
            const stub = createStubDeps()
            stub.setFetchPayloadResult(JSON.stringify({
                content: [],
                stop_reason: 'max_tokens',
            }))
            const provider = createAnthropicProvider(stub.deps)
            const result = await provider.complete(anthropicSettings({ maxTokens: 256 }))
            expect(result).toMatch(/cut off at 256 tokens/)
        })

        it('returns null when fetchPayload returns null (cancelled)', async () => {
            const stub = createStubDeps()
            stub.setFetchPayloadResult(null)
            const provider = createAnthropicProvider(stub.deps)
            expect(await provider.complete(anthropicSettings())).toBeNull()
        })

        it('passes payload through the redactor on messages AND systemPrompt', async () => {
            const stub = createStubDeps({
                history: [{ role: 'user', content: 'password is hunter2' }],
            })
            stub.setRedactor(v => v.replace(/hunter2/g, '[SECRET]'))
            stub.setFetchPayloadResult('ok')
            const provider = createAnthropicProvider(stub.deps)

            await provider.complete(anthropicSettings({ systemPrompt: 'never leak hunter2' }))
            const body = JSON.parse(stub.calls[0].init.body as string)
            expect(body.system).toBe('never leak [SECRET]')
            expect(body.messages[0].content).toBe('password is [SECRET]')
        })
    })

    describe('diagnose()', () => {
        it('POSTs a 12-token probe without temperature', async () => {
            const stub = createStubDeps()
            stub.setFetchPayloadResult(JSON.stringify({
                content: [{ type: 'text', text: 'OK' }],
            }))
            const provider = createAnthropicProvider(stub.deps)

            const result = await provider.diagnose(anthropicSettings())
            expect(result).toBe('Connection OK (Anthropic, model claude-sonnet-5-5)')

            const body = JSON.parse(stub.calls[0].init.body as string)
            expect(body).toEqual({
                model: 'claude-sonnet-5-5',
                max_tokens: 12,
                messages: [{ role: 'user', content: 'Reply with the single word OK.' }],
            })
            expect(body).not.toHaveProperty('temperature')
        })

        it('throws when the response payload is null', async () => {
            const stub = createStubDeps()
            stub.setFetchPayloadResult(null)
            const provider = createAnthropicProvider(stub.deps)
            await expect(provider.diagnose(anthropicSettings())).rejects.toThrow('No response payload returned')
        })

        it('throws "without usable content" on an empty content array', async () => {
            const stub = createStubDeps()
            stub.setFetchPayloadResult(JSON.stringify({ content: [] }))
            const provider = createAnthropicProvider(stub.deps)
            await expect(provider.diagnose(anthropicSettings())).rejects.toThrow(
                /without usable content/,
            )
        })
    })

    describe('listModels()', () => {
        it('returns "enter an API key" hint when apiKey is blank', async () => {
            const stub = createStubDeps()
            const provider = createAnthropicProvider(stub.deps)
            const result = await provider.listModels(anthropicSettings({ apiKey: '' }))
            expect(result).toEqual({ models: [], error: 'Enter an API key to load models.' })
        })

        it('GETs /v1/models with the Anthropic headers and applies the filter', async () => {
            const stub = createStubDeps()
            const fetchMock = jest.fn().mockResolvedValue({
                ok: true, status: 200,
                json: async () => ({ data: [{ id: 'claude-sonnet-5-5' }, { id: 'claude-opus-5-5' }] }),
            })
            global.fetch = fetchMock as any

            const provider = createAnthropicProvider(stub.deps)
            const result = await provider.listModels(anthropicSettings())

            expect(fetchMock).toHaveBeenCalledWith(
                'https://api.anthropic.com/v1/models',
                expect.objectContaining({
                    method: 'GET',
                    headers: expect.objectContaining({
                        'x-api-key': 'sk-ant-test',
                        'anthropic-version': '2026-10-21',
                        'anthropic-dangerous-direct-browser-access': 'true',
                    }),
                }),
            )
            expect(result.models.sort()).toEqual(['claude-opus-5-5', 'claude-sonnet-5-5'])
        })

        it('throws HTTP status on probe failure', async () => {
            const stub = createStubDeps()
            global.fetch = jest.fn().mockResolvedValue({
                ok: false, status: 429, text: async () => 'rate limited',
            }) as any

            const provider = createAnthropicProvider(stub.deps)
            await expect(provider.listModels(anthropicSettings())).rejects.toThrow(/HTTP 429:/)
        })
    })
})
