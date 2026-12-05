import {
    describeTabbyHealth,
    interpretTabbyHealth,
    isTabbyUp,
    probeTabbyHealth,
    tabbyRootUrl,
} from '../src/utils/tabby-health.utils';

describe('tabbyRootUrl', () => {
    it('strips API suffixes and defaults to localhost:8080', () => {
        expect(tabbyRootUrl('http://localhost:8080/v1')).toBe('http://localhost:8080');
        expect(tabbyRootUrl('http://10.0.0.5:8080/v1beta/models/')).toBe('http://10.0.0.5:8080');
        expect(tabbyRootUrl('')).toBe('http://localhost:8080');
    });
});

describe('interpretTabbyHealth', () => {
    it('treats 401 as running but needing a token', () => {
        expect(interpretTabbyHealth(401, undefined, false)).toEqual({ state: 'auth-required', status: 401 });
        expect(interpretTabbyHealth(401, undefined, true)).toEqual({ state: 'token-rejected', status: 401 });
        expect(isTabbyUp(interpretTabbyHealth(401, undefined, false))).toBe(true);
    });

    it('reads models and version from a 0.32 health body', () => {
        const health = interpretTabbyHealth(200, {
            model: 'TabbyML/StarCoder-1B',
            chat_model: 'TabbyML/Qwen2-1.5B-Instruct',
            device: 'metal',
            version: { git_describe: 'v0.32.0' },
            webserver: true,
        }, true);
        expect(health).toEqual({ state: 'ok', status: 200, chatModel: 'TabbyML/Qwen2-1.5B-Instruct', completionModel: 'TabbyML/StarCoder-1B', version: 'v0.32.0' });
    });

    it('accepts model objects and a missing chat model', () => {
        expect(interpretTabbyHealth(200, { model: { model_id: 'StarCoder-1B' } }, false)).toEqual({ state: 'ok', status: 200, chatModel: undefined, completionModel: 'StarCoder-1B', version: undefined });
    });

    it('flags other statuses as errors', () => {
        expect(interpretTabbyHealth(404, undefined, false)).toEqual({ state: 'error', status: 404 });
        expect(isTabbyUp({ state: 'error', status: 404 })).toBe(false);
    });
});

describe('probeTabbyHealth', () => {
    const response = (status: number, body?: unknown) => ({
        ok: status >= 200 && status < 300,
        status,
        json: async () => body,
    }) as unknown as Response;

    it('sends the token when one is set', async () => {
        const calls: { url: string, init: RequestInit }[] = [];
        const fetchFn = (async (url: string, init: RequestInit) => {
            calls.push({ url, init });
            return response(200, { chat_model: 'Qwen2-1.5B-Instruct' });
        }) as unknown as typeof fetch;
        const health = await probeTabbyHealth('http://localhost:8080/v1', ' tok123 ', 1000, fetchFn);
        expect(calls[0].url).toBe('http://localhost:8080/v1/health');
        expect((calls[0].init.headers as Record<string, string>)['Authorization']).toBe('Bearer tok123');
        expect(health.state).toBe('ok');
    });

    it('sends no Authorization header without a token', async () => {
        let headers: Record<string, string> = {};
        const fetchFn = (async (_url: string, init: RequestInit) => {
            headers = init.headers as Record<string, string>;
            return response(401);
        }) as unknown as typeof fetch;
        const health = await probeTabbyHealth('http://localhost:8080', '', 1000, fetchFn);
        expect(headers['Authorization']).toBeUndefined();
        expect(health.state).toBe('auth-required');
    });

    it('reports a network failure as offline', async () => {
        const fetchFn = (async () => { throw new TypeError('Failed to fetch'); }) as unknown as typeof fetch;
        expect((await probeTabbyHealth('http://localhost:8080', '', 1000, fetchFn)).state).toBe('offline');
    });
});

describe('describeTabbyHealth', () => {
    it('tells the user where to get a token', () => {
        expect(describeTabbyHealth({ state: 'auth-required', status: 401 }, 'http://localhost:8080/v1'))
            .toBe('Tabby is running at http://localhost:8080 but needs an API token. Open http://localhost:8080, sign in, copy the token from the home page, and paste it into API Token.');
    });

    it('names the chat model when running', () => {
        expect(describeTabbyHealth({ state: 'ok', chatModel: 'Qwen2-1.5B-Instruct', version: 'v0.32.0' }, 'http://localhost:8080'))
            .toBe('Tabby is running at http://localhost:8080 (v0.32.0, chat model Qwen2-1.5B-Instruct).');
    });
});
