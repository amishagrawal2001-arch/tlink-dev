import { cachedTabbyHealth, clearTabbyHealthCache, createTabbyProvider, readTabbyHealth, resolveTabbyModel, TABBY_EMPTY_REPLY_MESSAGE, tabbyAgentUnavailableMessage, tabbyAuthMessage, tabbyRootUrl, tabbyUnreachableMessage } from '../src/providers/tabby'
import { createStubDeps, settings } from './helpers/providerDeps'

const tabby = (overrides: Record<string, unknown> = {}) => settings({
    provider: 'tabby',
    providerLabel: 'Tabby (self-hosted)',
    baseUrl: 'http://localhost:8080',
    apiKey: '',
    model: 'default',
    ...overrides,
})

function mockFetch (status: number, body?: unknown): jest.Mock {
    const fn = jest.fn(async () => ({
        ok: status >= 200 && status < 300,
        status,
        json: async () => body,
    }))
    ;(global as any).fetch = fn
    return fn
}

// /v1/health answers are cached; no test may see another's, or reach a real server.
beforeEach(() => {
    clearTabbyHealthCache()
    ;(global as any).fetch = jest.fn(async () => { throw new Error('no server in tests') })
})

describe('tabbyRootUrl', () => {
    it('drops API suffixes', () => {
        expect(tabbyRootUrl('http://localhost:8080/v1')).toBe('http://localhost:8080')
        expect(tabbyRootUrl('http://10.0.0.9:8080/v1beta/')).toBe('http://10.0.0.9:8080')
        expect(tabbyRootUrl('  ')).toBe('http://localhost:8080')
    })
})

describe('readTabbyHealth', () => {
    it('reads models and version', () => {
        expect(readTabbyHealth({ model: 'TabbyML/StarCoder-1B', chat_model: 'TabbyML/Qwen2-1.5B-Instruct', version: { git_describe: 'v0.32.0' } }))
            .toEqual({ completionModel: 'TabbyML/StarCoder-1B', chatModel: 'TabbyML/Qwen2-1.5B-Instruct', version: 'v0.32.0' })
        expect(readTabbyHealth(null)).toEqual({ chatModel: undefined, completionModel: undefined, version: undefined })
    })

    it('says whether the server runs its chat model itself or passes chat on', () => {
        expect(readTabbyHealth({ chat_model: 'TabbyML/Qwen2-1.5B-Instruct', models: { chat: { local: { model_id: 'Qwen2-1.5B-Instruct' } } } }).chatRunsLocally).toBe(true)
        expect(readTabbyHealth({ chat_model: 'llama3.1:8b', models: { chat: { remote: { kind: 'openai/chat', model_name: 'llama3.1:8b' } } } }).chatRunsLocally).toBe(false)
        // Older servers don't say: unknown, not "local".
        expect(readTabbyHealth({ chat_model: 'llama3.1:8b' })).not.toHaveProperty('chatRunsLocally')
    })
})

describe('resolveTabbyModel', () => {
    it('asks for the server\'s chat model when the profile says "default" or nothing', () => {
        const health = { chatModel: 'llama3.1:8b' }
        expect(resolveTabbyModel('default', health)).toBe('llama3.1:8b')
        expect(resolveTabbyModel(' Default ', health)).toBe('llama3.1:8b')
        expect(resolveTabbyModel('', health)).toBe('llama3.1:8b')
    })

    it('keeps a model the profile names, and "default" when the server is unknown', () => {
        expect(resolveTabbyModel('qwen2.5:14b', { chatModel: 'llama3.1:8b' })).toBe('qwen2.5:14b')
        expect(resolveTabbyModel('default', undefined)).toBe('default')
        expect(resolveTabbyModel('default', {})).toBe('default')
    })
})

describe('cachedTabbyHealth', () => {
    it('asks once a minute per server', async () => {
        const fetchMock = mockFetch(200, { chat_model: 'llama3.1:8b' })
        expect(await cachedTabbyHealth(tabby(), 1_000)).toEqual(expect.objectContaining({ chatModel: 'llama3.1:8b' }))
        await cachedTabbyHealth(tabby(), 30_000)
        expect(fetchMock).toHaveBeenCalledTimes(1)
        await cachedTabbyHealth(tabby({ baseUrl: 'http://192.0.2.10:8080' }), 30_000)
        expect(fetchMock).toHaveBeenCalledTimes(2)
        await cachedTabbyHealth(tabby(), 62_000)
        expect(fetchMock).toHaveBeenCalledTimes(3)
    })

    it('asks again soon after a server that didn\'t answer', async () => {
        const fetchMock = mockFetch(401)
        expect(await cachedTabbyHealth(tabby(), 1_000)).toBeUndefined()
        await cachedTabbyHealth(tabby(), 3_000)
        expect(fetchMock).toHaveBeenCalledTimes(1)
        await cachedTabbyHealth(tabby(), 7_000)
        expect(fetchMock).toHaveBeenCalledTimes(2)
    })
})

describe('tabbyAgentUnavailableMessage', () => {
    it('names the model and where to read more', () => {
        const message = tabbyAgentUnavailableMessage('TabbyML/Qwen2-1.5B-Instruct')
        expect(message).toMatch(/runs Qwen2-1\.5B-Instruct itself/)
        expect(message).toMatch(/regular chat/)
        expect(message).toMatch(/"Use your own model"/)
    })
})

describe('createTabbyProvider', () => {
    describe('complete()', () => {
        it('posts an OpenAI-style streamed request to {root}/v1/chat/completions with the token', async () => {
            const stub = createStubDeps()
            stub.setFetchPayloadResult('All 3 peers are up.')
            const result = await createTabbyProvider(stub.deps).complete(tabby({ baseUrl: 'http://localhost:8080/v1', apiKey: 'auth_abc' }))
            expect(result).toBe('All 3 peers are up.')
            const { url, init, context } = stub.calls[0]
            expect(url).toBe('http://localhost:8080/v1/chat/completions')
            expect(init.headers).toEqual({ 'Content-Type': 'application/json', Authorization: 'Bearer auth_abc' })
            const body = JSON.parse(init.body as string)
            expect(body).toMatchObject({ model: 'default', stream: true, messages: [{ role: 'user', content: 'hello' }] })
            expect(body).not.toHaveProperty('stream_options')
            expect(context?.provider).toBe('tabby')
        })

        it('sends no Authorization header without a token, and "default" for an empty model', async () => {
            const stub = createStubDeps()
            stub.setFetchPayloadResult('ok')
            await createTabbyProvider(stub.deps).complete(tabby({ model: '' }))
            expect(stub.calls[0].init.headers).toEqual({ 'Content-Type': 'application/json' })
            expect(JSON.parse(stub.calls[0].init.body as string).model).toBe('default')
        })

        it('asks for the server\'s chat model by name: a server passing chat on to Ollama fails on "default"', async () => {
            mockFetch(200, { chat_model: 'llama3.1:8b', models: { chat: { remote: { kind: 'openai/chat' } } } })
            const stub = createStubDeps()
            stub.setFetchPayloadResult('ok')
            await createTabbyProvider(stub.deps).complete(tabby({ model: 'default' }))
            expect(JSON.parse(stub.calls[0].init.body as string).model).toBe('llama3.1:8b')
        })

        it('sends a model the profile names without asking the server', async () => {
            const fetchMock = mockFetch(200, { chat_model: 'llama3.1:8b' })
            const stub = createStubDeps()
            stub.setFetchPayloadResult('ok')
            await createTabbyProvider(stub.deps).complete(tabby({ model: 'qwen2.5:14b' }))
            expect(JSON.parse(stub.calls[0].init.body as string).model).toBe('qwen2.5:14b')
            expect(fetchMock).not.toHaveBeenCalled()
        })

        it('explains an empty reply instead of "Chat response was empty."', async () => {
            const stub = createStubDeps()
            stub.setFetchPayloadResult('')
            const handleRawResponse = jest.fn(() => null)
            stub.deps.handleRawResponse = handleRawResponse
            expect(await createTabbyProvider(stub.deps).complete(tabby())).toBeNull()
            expect(handleRawResponse).toHaveBeenCalledWith('', TABBY_EMPTY_REPLY_MESSAGE)
        })

        it('turns a 401 into "add your Tabby token"', async () => {
            const stub = createStubDeps()
            stub.setFetchPayloadResult(null)
            await createTabbyProvider(stub.deps).complete(tabby())
            const describe = stub.calls[0].context?.describeHttpError
            expect(describe?.(401, '')).toBe(tabbyAuthMessage('http://localhost:8080', false))
            expect(describe?.(500, 'boom')).toBeUndefined()
        })

        it('says the token was rejected when one was sent', async () => {
            const stub = createStubDeps()
            stub.setFetchPayloadResult(null)
            await createTabbyProvider(stub.deps).complete(tabby({ apiKey: 'old' }))
            expect(stub.calls[0].context?.describeHttpError?.(401, '')).toMatch(/rejected the API token/)
        })
    })

    describe('diagnose()', () => {
        it('reports the running chat model', async () => {
            const fetchMock = mockFetch(200, { chat_model: 'TabbyML/Qwen2-1.5B-Instruct', version: { git_describe: 'v0.32.0' } })
            const message = await createTabbyProvider(createStubDeps().deps).diagnose(tabby({ apiKey: 'auth_abc' }))
            expect(message).toBe('Connection OK (AI server v0.32.0, chat model Qwen2-1.5B-Instruct)')
            expect(fetchMock.mock.calls[0][0]).toBe('http://localhost:8080/v1/health')
            expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe('Bearer auth_abc')
        })

        it('says whether Agent mode can use the chat model', async () => {
            mockFetch(200, { chat_model: 'llama3.1:8b', models: { chat: { remote: { kind: 'openai/chat' } } }, version: { git_describe: 'v0.32.0' } })
            expect(await createTabbyProvider(createStubDeps().deps).diagnose(tabby()))
                .toBe('Connection OK (AI server v0.32.0, chat model llama3.1:8b, passed on to another server: Agent mode can use it if that model calls tools)')
            mockFetch(200, { chat_model: 'TabbyML/Qwen2-1.5B-Instruct', models: { chat: { local: { model_id: 'Qwen2-1.5B-Instruct' } } } })
            expect(await createTabbyProvider(createStubDeps().deps).diagnose(tabby()))
                .toBe('Connection OK (AI server, chat model Qwen2-1.5B-Instruct, run by the server itself: regular chat only)')
        })

        it('explains a 401', async () => {
            mockFetch(401)
            await expect(createTabbyProvider(createStubDeps().deps).diagnose(tabby())).rejects.toThrow(/needs its API token\. Sign in under Settings → Self-hosted AI/)
        })

        it('explains a server without a chat model', async () => {
            mockFetch(200, { model: 'TabbyML/StarCoder-1B' })
            await expect(createTabbyProvider(createStubDeps().deps).diagnose(tabby({ apiKey: 'x' }))).rejects.toThrow(/no chat model/)
        })
    })

    describe('listModels()', () => {
        it('lists the chat model Tabby is serving', async () => {
            mockFetch(200, { chat_model: 'TabbyML/Qwen2-1.5B-Instruct' })
            expect(await createTabbyProvider(createStubDeps().deps).listModels(tabby({ apiKey: 'x' }))).toEqual({ models: ['TabbyML/Qwen2-1.5B-Instruct'] })
        })

        it('returns the auth message instead of throwing', async () => {
            mockFetch(401)
            const result = await createTabbyProvider(createStubDeps().deps).listModels(tabby())
            expect(result.models).toEqual([])
            expect(result.error).toMatch(/needs its API token/)
        })

        it('says the server can\'t be reached, and where to start it, instead of "Failed to fetch"', async () => {
            ;(global as any).fetch = jest.fn(async () => { throw new TypeError('Failed to fetch') })
            const result = await createTabbyProvider(createStubDeps().deps).listModels(tabby({ baseUrl: 'http://localhost:8080/v1' }))
            expect(result.error).toBe(tabbyUnreachableMessage('http://localhost:8080', 'Failed to fetch'))
            expect(result.error).toMatch(/^Can't reach the AI server at http:\/\/localhost:8080 \(Failed to fetch\)\. Start it under Settings → Self-hosted AI/)
        })
    })
})
