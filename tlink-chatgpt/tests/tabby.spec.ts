import { createTabbyProvider, readTabbyHealth, tabbyAuthMessage, tabbyRootUrl } from '../src/providers/tabby'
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
            expect(message).toBe('Connection OK (Tabby v0.32.0, chat model TabbyML/Qwen2-1.5B-Instruct)')
            expect(fetchMock.mock.calls[0][0]).toBe('http://localhost:8080/v1/health')
            expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe('Bearer auth_abc')
        })

        it('explains a 401', async () => {
            mockFetch(401)
            await expect(createTabbyProvider(createStubDeps().deps).diagnose(tabby())).rejects.toThrow(/needs its API token\. Open http:\/\/localhost:8080, sign in/)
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
    })
})
