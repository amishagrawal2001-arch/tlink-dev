/**
 * Gemini provider tests. Different wire shape from OpenAI/
 * Anthropic:
 *   - auth is `?key=<apiKey>` in the URL, not a header
 *   - model id is part of the path
 *   - request body is contents[] + generationConfig + optional
 *     systemInstruction
 *   - roles are 'user' / 'model' (NOT 'assistant')
 *   - listModels: no stable /models endpoint this chat tab speaks
 */

import { createGeminiProvider } from '../src/providers/gemini'
import { createStubDeps, settings } from './helpers/providerDeps'

const geminiSettings = (overrides = {}) => settings({
    provider: 'gemini',
    providerLabel: 'Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    model: 'gemini-1.5-pro',
    apiKey: 'AIza-test',
    ...overrides,
})

describe('createGeminiProvider', () => {
    describe('complete()', () => {
        it('POSTs to /models/<model>:generateContent?key=<key>', async () => {
            const stub = createStubDeps()
            stub.setFetchPayloadResult(JSON.stringify({
                candidates: [{ content: { parts: [{ text: 'hi from gemini' }] } }],
            }))
            const provider = createGeminiProvider(stub.deps)

            const result = await provider.complete(geminiSettings())
            expect(result).toBe('hi from gemini')

            const { url, init } = stub.calls[0]
            expect(url).toBe(
                'https://generativelanguage.googleapis.com/v1beta/models/gemini-1.5-pro:generateContent?key=AIza-test',
            )
            expect(init.method).toBe('POST')
            expect(init.headers).toEqual({ 'Content-Type': 'application/json' })
        })

        it('URL-encodes model id + key', async () => {
            const stub = createStubDeps()
            stub.setFetchPayloadResult(JSON.stringify({
                candidates: [{ content: { parts: [{ text: 'ok' }] } }],
            }))
            const provider = createGeminiProvider(stub.deps)

            await provider.complete(geminiSettings({
                model: 'gemini/with/slashes',
                apiKey: 'key with space',
            }))
            expect(stub.calls[0].url).toBe(
                'https://generativelanguage.googleapis.com/v1beta/models/gemini%2Fwith%2Fslashes:generateContent?key=key%20with%20space',
            )
        })

        it('omits the ?key= query when apiKey is empty', async () => {
            const stub = createStubDeps()
            stub.setFetchPayloadResult(JSON.stringify({
                candidates: [{ content: { parts: [{ text: 'ok' }] } }],
            }))
            const provider = createGeminiProvider(stub.deps)

            await provider.complete(geminiSettings({ apiKey: '' }))
            expect(stub.calls[0].url).toBe(
                'https://generativelanguage.googleapis.com/v1beta/models/gemini-1.5-pro:generateContent',
            )
        })

        it('maps assistant-role messages to "model" in the contents[] payload', async () => {
            const stub = createStubDeps({
                history: [
                    { role: 'user', content: 'ping' },
                    { role: 'assistant', content: 'pong' },
                    { role: 'user', content: 'again?' },
                ],
            })
            stub.setFetchPayloadResult(JSON.stringify({
                candidates: [{ content: { parts: [{ text: 'ok' }] } }],
            }))
            const provider = createGeminiProvider(stub.deps)

            await provider.complete(geminiSettings())
            const body = JSON.parse(stub.calls[0].init.body as string)
            expect(body.contents).toEqual([
                { role: 'user', parts: [{ text: 'ping' }] },
                { role: 'model', parts: [{ text: 'pong' }] },
                { role: 'user', parts: [{ text: 'again?' }] },
            ])
        })

        it('sets generationConfig.temperature + maxOutputTokens from settings', async () => {
            const stub = createStubDeps()
            stub.setFetchPayloadResult(JSON.stringify({
                candidates: [{ content: { parts: [{ text: 'ok' }] } }],
            }))
            const provider = createGeminiProvider(stub.deps)

            await provider.complete(geminiSettings({ temperature: 0.9, maxTokens: 777 }))
            const body = JSON.parse(stub.calls[0].init.body as string)
            expect(body.generationConfig).toEqual({ temperature: 0.9, maxOutputTokens: 777 })
        })

        it('attaches systemInstruction when systemPrompt is non-empty, omits otherwise', async () => {
            const stub = createStubDeps()
            stub.setFetchPayloadResult(JSON.stringify({
                candidates: [{ content: { parts: [{ text: 'ok' }] } }],
            }))
            const provider = createGeminiProvider(stub.deps)

            await provider.complete(geminiSettings({ systemPrompt: 'be terse' }))
            expect(JSON.parse(stub.calls[0].init.body as string).systemInstruction).toEqual({
                parts: [{ text: 'be terse' }],
            })

            await provider.complete(geminiSettings())
            expect(JSON.parse(stub.calls[1].init.body as string).systemInstruction).toBeUndefined()
        })

        it('concatenates multi-part candidates into a single text', async () => {
            const stub = createStubDeps()
            stub.setFetchPayloadResult(JSON.stringify({
                candidates: [{ content: { parts: [{ text: 'hello ' }, { text: 'world' }] } }],
            }))
            const provider = createGeminiProvider(stub.deps)
            expect(await provider.complete(geminiSettings())).toBe('hello world')
        })

        it('falls back to raw text when the payload is not JSON', async () => {
            const stub = createStubDeps()
            stub.setFetchPayloadResult('not json at all')
            const provider = createGeminiProvider(stub.deps)
            expect(await provider.complete(geminiSettings())).toBe('not json at all')
        })

        it('returns null when fetchPayload returns null', async () => {
            const stub = createStubDeps()
            stub.setFetchPayloadResult(null)
            const provider = createGeminiProvider(stub.deps)
            expect(await provider.complete(geminiSettings())).toBeNull()
        })
    })

    describe('diagnose()', () => {
        it('POSTs a "reply with OK" probe at temperature 0 and 12 output tokens', async () => {
            const stub = createStubDeps()
            stub.setFetchPayloadResult(JSON.stringify({
                candidates: [{ content: { parts: [{ text: 'OK' }] } }],
            }))
            const provider = createGeminiProvider(stub.deps)

            const result = await provider.diagnose(geminiSettings())
            expect(result).toBe('Connection OK (Gemini, model gemini-1.5-pro)')

            const body = JSON.parse(stub.calls[0].init.body as string)
            expect(body).toEqual({
                contents: [{ role: 'user', parts: [{ text: 'Reply with the single word OK.' }] }],
                generationConfig: { temperature: 0, maxOutputTokens: 12 },
            })
        })

        it('throws when the diagnose payload is empty', async () => {
            const stub = createStubDeps()
            stub.setFetchPayloadResult(null)
            const provider = createGeminiProvider(stub.deps)
            await expect(provider.diagnose(geminiSettings())).rejects.toThrow('No response payload returned')
        })
    })

    describe('listModels()', () => {
        it('always returns the "enter manually" hint (Gemini has no probe)', async () => {
            const stub = createStubDeps()
            const provider = createGeminiProvider(stub.deps)
            const result = await provider.listModels(geminiSettings())
            expect(result.models).toEqual([])
            expect(result.error).toMatch(/enter the model id manually/)
        })
    })
})
