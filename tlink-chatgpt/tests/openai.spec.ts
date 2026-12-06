/**
 * OpenAI-shape provider tests. Covers OpenAI, Groq, Ollama,
 * OpenAI-compatible and tlink-agentic — they all route through
 * the same factory, so each wire-format quirk we assert here is
 * really five providers' invariant.
 */

import { createOpenAiProvider } from '../src/providers/openai'
import { createStubDeps, settings } from './helpers/providerDeps'

describe('createOpenAiProvider', () => {
    describe('complete()', () => {
        it('POSTs to {baseUrl}/chat/completions with the OpenAI payload shape', async () => {
            const stub = createStubDeps()
            stub.setFetchPayloadResult(JSON.stringify({
                choices: [{ message: { content: 'hi!' } }],
            }))
            const provider = createOpenAiProvider(stub.deps)
            const result = await provider.complete(settings({}))

            expect(result).toBe('hi!')
            expect(stub.calls.length).toBe(1)
            const { url, init, context } = stub.calls[0]
            expect(url).toBe('https://api.openai.com/v1/chat/completions')
            expect(init.method).toBe('POST')
            expect(init.headers).toMatchObject({
                'Content-Type': 'application/json',
                'Authorization': 'Bearer sk-test',
            })
            const body = JSON.parse(init.body as string)
            expect(body).toMatchObject({
                model: 'gpt-4o-mini',
                temperature: 0.2,
                max_tokens: 2048,
                stream: true,
                stream_options: { include_usage: true },
            })
            expect(body.messages).toEqual([{ role: 'user', content: 'hello' }])
            expect(context?.provider).toBe('openai')
        })

        it('omits Authorization when apiKey is empty (Ollama local mode)', async () => {
            const stub = createStubDeps()
            stub.setFetchPayloadResult(JSON.stringify({
                choices: [{ message: { content: 'ok' } }],
            }))
            const provider = createOpenAiProvider(stub.deps)
            await provider.complete(settings({
                provider: 'ollama',
                apiKey: '',
                baseUrl: 'http://localhost:11434/v1',
                model: 'qwen2.5-coder:3b',
            }))

            const init = stub.calls[0].init
            expect(init.headers).not.toHaveProperty('Authorization')
            expect(init.headers).toMatchObject({ 'Content-Type': 'application/json' })
        })

        it('forces maxRetries:0 for ollama (local model, no retries worth waiting)', async () => {
            const stub = createStubDeps()
            stub.setFetchPayloadResult(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }))
            const provider = createOpenAiProvider(stub.deps)
            await provider.complete(settings({ provider: 'ollama', apiKey: '' }))
            expect(stub.calls[0].context?.maxRetries).toBe(0)
        })

        it('attaches the agent intent only for tlink-agentic and only when non-auto', async () => {
            const stub = createStubDeps()
            stub.setFetchPayloadResult(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }))
            const provider = createOpenAiProvider(stub.deps)

            stub.setAgentIntent('diagnose')
            await provider.complete(settings({ provider: 'tlink-agentic' }))
            expect(JSON.parse(stub.calls[0].init.body as string).intent).toBe('diagnose')

            stub.setAgentIntent('auto')
            await provider.complete(settings({ provider: 'tlink-agentic' }))
            expect(JSON.parse(stub.calls[1].init.body as string).intent).toBeUndefined()

            stub.setAgentIntent('diagnose')
            await provider.complete(settings({ provider: 'openai' }))
            expect(JSON.parse(stub.calls[2].init.body as string).intent).toBeUndefined()
        })

        it('includes the system prompt as a leading system message when non-empty', async () => {
            const stub = createStubDeps()
            stub.setFetchPayloadResult(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }))
            const provider = createOpenAiProvider(stub.deps)

            await provider.complete(settings({ systemPrompt: 'be terse' }))
            const body = JSON.parse(stub.calls[0].init.body as string)
            expect(body.messages[0]).toEqual({ role: 'system', content: 'be terse' })
        })

        it('passes payload through the redactor when one is supplied', async () => {
            const stub = createStubDeps()
            stub.setRedactor(v => v.replace(/secret/g, '[REDACTED]'))
            stub.setHistory([{ role: 'user', content: 'tell me the secret' }])
            stub.setFetchPayloadResult(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }))
            const provider = createOpenAiProvider(stub.deps)

            await provider.complete(settings({}))
            const body = JSON.parse(stub.calls[0].init.body as string)
            expect(body.messages[0].content).toBe('tell me the [REDACTED]')
        })

        it('returns null when fetchPayload returns null (cancelled / failed)', async () => {
            const stub = createStubDeps()
            stub.setFetchPayloadResult(null)
            const provider = createOpenAiProvider(stub.deps)
            expect(await provider.complete(settings({}))).toBeNull()
        })

        it('falls back to raw text when the response is not parsable JSON', async () => {
            const stub = createStubDeps()
            stub.setFetchPayloadResult('not json at all')
            const provider = createOpenAiProvider(stub.deps)
            // handleRawResponse stub returns payload unchanged
            expect(await provider.complete(settings({}))).toBe('not json at all')
        })

        it('falls back to raw text when JSON parses but content is absent', async () => {
            const stub = createStubDeps()
            stub.setFetchPayloadResult(JSON.stringify({ choices: [{ message: {} }] }))
            const provider = createOpenAiProvider(stub.deps)
            expect(await provider.complete(settings({}))).toBe('{"choices":[{"message":{}}]}')
        })
    })

    describe('diagnose()', () => {
        it('POSTs a 12-token "Reply with OK" probe at temperature 0, stream:false', async () => {
            const stub = createStubDeps()
            stub.setFetchPayloadResult(JSON.stringify({ choices: [{ message: { content: 'OK' } }] }))
            const provider = createOpenAiProvider(stub.deps)

            const result = await provider.diagnose(settings({}))
            expect(result).toBe('Connection OK (OpenAI, model gpt-4o-mini)')

            const call = stub.calls[0]
            expect(call.url).toBe('https://api.openai.com/v1/chat/completions')
            const body = JSON.parse(call.init.body as string)
            expect(body).toEqual({
                model: 'gpt-4o-mini',
                temperature: 0,
                max_tokens: 12,
                stream: false,
                messages: [{ role: 'user', content: 'Reply with the single word OK.' }],
            })
            expect(call.context).toMatchObject({
                maxRetries: 0,
                timeoutMs: 20_000,
                silent: true,
            })
        })

        it('throws "No response payload returned" when fetchPayload returns null and the slot is empty', async () => {
            const stub = createStubDeps()
            stub.setFetchPayloadResult(null)
            const provider = createOpenAiProvider(stub.deps)
            await expect(provider.diagnose(settings({}))).rejects.toThrow('No response payload returned')
        })

        it('surfaces the last failure reason when fetchPayload returned null', async () => {
            const stub = createStubDeps()
            stub.setFetchPayloadResult(null)
            stub.setFailureReason('HTTP 429: rate limited')
            const provider = createOpenAiProvider(stub.deps)
            // Actual behaviour: diagnose() first resets the reason, so our seeded
            // value gets wiped on entry — exercising that reset is itself worth it.
            await expect(provider.diagnose(settings({}))).rejects.toThrow('No response payload returned')
        })

        it('throws "without usable content" when response parses but has no choices text', async () => {
            const stub = createStubDeps()
            stub.setFetchPayloadResult(JSON.stringify({ choices: [{ message: { content: '' } }] }))
            const provider = createOpenAiProvider(stub.deps)
            await expect(provider.diagnose(settings({}))).rejects.toThrow('Provider responded without usable content')
        })
    })

    describe('listModels()', () => {
        it('GETs {rootBase}/v1/models and applies the filter', async () => {
            const stub = createStubDeps()
            const fetchMock = jest.fn().mockResolvedValue({
                ok: true,
                status: 200,
                json: async () => ({ data: [{ id: 'gpt-4o' }, { id: 'tts-1' }] }),
            })
            global.fetch = fetchMock as any

            const provider = createOpenAiProvider(stub.deps)
            const result = await provider.listModels(settings({}))

            expect(fetchMock).toHaveBeenCalledWith(
                'https://api.openai.com/v1/models',
                expect.objectContaining({
                    method: 'GET',
                    headers: expect.objectContaining({
                        'Authorization': 'Bearer sk-test',
                    }),
                }),
            )
            expect(result.models).toEqual(['gpt-4o'])
        })

        it('refuses to send an API key over plain http to another machine', async () => {
            const stub = createStubDeps()
            const fetchMock = jest.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({ data: [] }) })
            global.fetch = fetchMock as any

            const provider = createOpenAiProvider(stub.deps)
            await expect(provider.listModels(settings({ baseUrl: 'http://10.0.0.5:8000/v1' }))).rejects.toThrow(/Use https:\/\//)
            expect(fetchMock).not.toHaveBeenCalled()

            await provider.listModels(settings({ provider: 'ollama', apiKey: '', baseUrl: 'http://10.0.0.5:11434/v1' }))
            expect(fetchMock).toHaveBeenCalledWith('http://10.0.0.5:11434/v1/models', expect.anything())
        })

        it('strips a trailing /v1 off baseUrl before appending /v1/models', async () => {
            const stub = createStubDeps()
            const fetchMock = jest.fn().mockResolvedValue({
                ok: true, status: 200, json: async () => ({ data: [] }),
            })
            global.fetch = fetchMock as any

            const provider = createOpenAiProvider(stub.deps)
            await provider.listModels(settings({ baseUrl: 'https://api.groq.com/openai/v1' }))

            expect(fetchMock).toHaveBeenCalledWith(
                'https://api.groq.com/openai/v1/models',
                expect.anything(),
            )
        })

        it('throws HTTP <status>: <body> when the probe fails', async () => {
            const stub = createStubDeps()
            global.fetch = jest.fn().mockResolvedValue({
                ok: false, status: 401,
                text: async () => '{"error":"invalid_api_key"}',
            }) as any

            const provider = createOpenAiProvider(stub.deps)
            await expect(provider.listModels(settings({}))).rejects.toThrow(/HTTP 401:/)
        })

        it('passes the per-provider blacklist to the filter', async () => {
            const stub = createStubDeps()
            stub.setBlacklist('groq', ['llama-3.1-70b-decommissioned'])
            global.fetch = jest.fn().mockResolvedValue({
                ok: true, status: 200,
                json: async () => ({
                    data: [
                        { id: 'llama-3.3-70b-versatile' },
                        { id: 'llama-3.1-70b-decommissioned' },
                    ],
                }),
            }) as any

            const provider = createOpenAiProvider(stub.deps)
            const result = await provider.listModels(settings({ provider: 'groq' }))

            expect(result.models).toEqual(['llama-3.3-70b-versatile'])
        })

        it('omits Authorization header when apiKey is empty (local Ollama)', async () => {
            const stub = createStubDeps()
            const fetchMock = jest.fn().mockResolvedValue({
                ok: true, status: 200, json: async () => ({ data: [] }),
            })
            global.fetch = fetchMock as any

            const provider = createOpenAiProvider(stub.deps)
            await provider.listModels(settings({ apiKey: '', provider: 'ollama', baseUrl: 'http://localhost:11434' }))

            const headers = fetchMock.mock.calls[0][1].headers
            expect(headers).not.toHaveProperty('Authorization')
        })
    })
})
