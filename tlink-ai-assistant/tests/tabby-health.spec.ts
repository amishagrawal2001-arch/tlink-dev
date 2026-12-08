import {
    classifyTabbyIdentity,
    describeTabbyHealth,
    identifyTabby,
    interpretTabbyHealth,
    namesTabby,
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
        const fetchFn = (async (url: string, init: RequestInit) => {
            if (url.endsWith('/v1/health')) {
                headers = init.headers as Record<string, string>;
            }
            return response(401);
        }) as unknown as typeof fetch;
        const health = await probeTabbyHealth('http://localhost:8080', '', 1000, fetchFn);
        expect(headers['Authorization']).toBeUndefined();
        expect(health.state).toBe('auth-required');
    });

    /** /v1/health answers `health`; the identity pages answer from `pages` (path → [status, body]). */
    const site = (health: number, pages: Record<string, [number, string]>) => (async (url: string) => {
        const path = new URL(url).pathname;
        if (path === '/v1/health') {
            return response(health);
        }
        const [status, body] = pages[path] ?? [404, ''];
        return { ok: status >= 200 && status < 300, status, text: async () => body } as unknown as Response;
    }) as unknown as typeof fetch;

    it('a 401 from Tabby still means "running, needs a token"', async () => {
        const fetchFn = site(401, { '/api-docs/openapi.json': [200, '{"openapi":"3.1.0","info":{"title":"Tabby Server"}}'] });
        expect((await probeTabbyHealth('http://localhost:8080', '', 1000, fetchFn)).state).toBe('auth-required');
    });

    it('a 401 from another service is not Tabby', async () => {
        const fetchFn = site(401, { '/': [200, '<html><title>Jenkins</title></html>'] });
        const health = await probeTabbyHealth('http://localhost:8080', 'tok', 1000, fetchFn);
        expect(health).toEqual({ state: 'error', status: 401, notTabby: true });
        expect(isTabbyUp(health)).toBe(false);
        expect(describeTabbyHealth(health, 'http://localhost:8080')).toMatch(/isn't the AI server/);
    });

    it('can\'t tell behind a sign-in, so a 401 still counts', async () => {
        const fetchFn = site(401, { '/api-docs/openapi.json': [401, ''], '/': [401, ''] });
        expect((await probeTabbyHealth('http://localhost:8080', '', 1000, fetchFn)).state).toBe('auth-required');
    });

    it('reports a network failure as offline', async () => {
        const fetchFn = (async () => { throw new TypeError('Failed to fetch'); }) as unknown as typeof fetch;
        expect((await probeTabbyHealth('http://localhost:8080', '', 1000, fetchFn)).state).toBe('offline');
    });
});

describe('describeTabbyHealth', () => {
    it('tells the user where to get a token', () => {
        expect(describeTabbyHealth({ state: 'auth-required', status: 401 }, 'http://localhost:8080/v1'))
            .toBe('The AI server is running at http://localhost:8080 but needs an API token: sign in under Settings → Self-hosted AI.');
    });

    it('names the chat model when running', () => {
        expect(describeTabbyHealth({ state: 'ok', chatModel: 'Qwen2-1.5B-Instruct', version: 'v0.32.0' }, 'http://localhost:8080'))
            .toBe('The AI server is running at http://localhost:8080 (v0.32.0, chat model Qwen2-1.5B-Instruct).');
        // The server's own models come as "TabbyML/…": shown without the vendor.
        expect(describeTabbyHealth({ state: 'ok', chatModel: 'TabbyML/Qwen2-1.5B-Instruct', version: 'v0.32.0' }, 'http://localhost:8080'))
            .toBe('The AI server is running at http://localhost:8080 (v0.32.0, chat model Qwen2-1.5B-Instruct).');
    });
});

describe('identifyTabby', () => {
    it('reads the API description first, then the web page', async () => {
        const calls: string[] = [];
        const fetchFn = (async (url: string) => {
            calls.push(new URL(url).pathname);
            return { ok: true, status: 200, text: async () => '<!doctype html><title>Tabby</title>' } as unknown as Response;
        }) as unknown as typeof fetch;
        expect(await identifyTabby('http://localhost:8080/v1', 1000, fetchFn)).toBe('tabby');
        expect(calls).toEqual(['/api-docs/openapi.json', '/']);
    });

    it('classifies what the pages answered', () => {
        expect(classifyTabbyIdentity(['yes'])).toBe('tabby');
        expect(classifyTabbyIdentity([404, 200])).toBe('other');
        expect(classifyTabbyIdentity([404, 401])).toBe('unknown');
        expect(classifyTabbyIdentity([0, 200])).toBe('unknown');
        expect(classifyTabbyIdentity([])).toBe('unknown');
    });

    it('needs Tabby\'s own title, not just the word', () => {
        expect(namesTabby('/api-docs/openapi.json', '{"info":{"title":"Tabby Server"}}')).toBe(true);
        expect(namesTabby('/api-docs/openapi.json', '{"info":{"title":"Shop API","description":"tabby cats"}}')).toBe(false);
        expect(namesTabby('/', '<title>Tabby</title>')).toBe(true);
        expect(namesTabby('/', '<title>Grafana</title> tabby')).toBe(false);
    });
});
