/**
 * Tabby server health, read the way Tabby actually answers.
 *
 * Since Tabby 0.11, once an admin account exists every API route needs a
 * token, /v1/health included: a running server answers 401 to an
 * unauthenticated probe. Treating that as "offline" made the toolbar show
 * Tabby as stopped and the Start button launch a second copy into a busy
 * port. A 401 means "running, needs a token".
 */

export type TabbyHealthState = 'ok' | 'auth-required' | 'token-rejected' | 'offline' | 'error';

export interface TabbyHealth {
    state: TabbyHealthState;
    status?: number;
    chatModel?: string;
    completionModel?: string;
    version?: string;
    /** It answered 401/403, but its pages show it isn't Tabby. */
    notTabby?: boolean;
}

/** Tabby's root URL from a configured base (drops /v1, /v1beta, /models). */
export function tabbyRootUrl(base: string): string {
    const trimmed = String(base || '').trim().replace(/\/+$/, '') || 'http://localhost:8080';
    return trimmed
        .replace(/\/(v1beta|v1)\/models$/i, '')
        .replace(/\/(v1beta|v1)$/i, '')
        .replace(/\/models$/i, '');
}

/**
 * Pages Tabby serves without a token that name it: its API description
 * (info.title "Tabby Server") and its web page (<title>Tabby</title>).
 * Another service on the port can answer /v1/health with a 401 too.
 */
export const TABBY_IDENTITY_PATHS = { api: '/api-docs/openapi.json', page: '/' } as const;

export type TabbyIdentity = 'tabby' | 'other' | 'unknown';

/** One identity page: it named Tabby ('yes'), or the HTTP status it answered (0 = no answer). */
export type TabbyIdentityProbe = 'yes' | number;

/** Whether an identity page's body names Tabby. */
export function namesTabby(path: string, body: string): boolean {
    return path === TABBY_IDENTITY_PATHS.api ? /"title"\s*:\s*"Tabby/i.test(body) : /<title>\s*Tabby/i.test(body);
}

/**
 * 'other' only when the identity pages answered without naming Tabby; no
 * answer, or a sign-in in front of them (401/403, e.g. a proxy), can't tell.
 */
export function classifyTabbyIdentity(probes: readonly TabbyIdentityProbe[]): TabbyIdentity {
    if (probes.includes('yes')) {
        return 'tabby';
    }
    if (!probes.length || probes.some(probe => probe === 0 || probe === 401 || probe === 403)) {
        return 'unknown';
    }
    return 'other';
}

/** Ask the identity pages whether the server at `base` is Tabby. Never throws. */
export async function identifyTabby(base: string, timeoutMs = 2500, fetchFn: typeof fetch = fetch): Promise<TabbyIdentity> {
    const root = tabbyRootUrl(base);
    const probes: TabbyIdentityProbe[] = [];
    for (const path of [TABBY_IDENTITY_PATHS.api, TABBY_IDENTITY_PATHS.page]) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
            const response = await fetchFn(`${root}${path}`, { method: 'GET', signal: controller.signal });
            const body = response.ok ? await response.text() : '';
            if (response.ok && namesTabby(path, body)) {
                return 'tabby';
            }
            probes.push(response.status);
        } catch {
            probes.push(0);
        } finally {
            clearTimeout(timer);
        }
    }
    return classifyTabbyIdentity(probes);
}

function modelName(value: unknown): string | undefined {
    if (typeof value === 'string' && value.trim()) {
        return value.trim();
    }
    if (value && typeof value === 'object') {
        const record = value as Record<string, unknown>;
        for (const key of ['model_id', 'name', 'model']) {
            if (typeof record[key] === 'string' && (record[key] as string).trim()) {
                return (record[key] as string).trim();
            }
        }
    }
    return undefined;
}

/** Read a /v1/health response. */
export function interpretTabbyHealth(status: number, body: unknown, hasToken: boolean): TabbyHealth {
    if (status === 401 || status === 403) {
        return { state: hasToken ? 'token-rejected' : 'auth-required', status };
    }
    if (status < 200 || status >= 300) {
        return { state: 'error', status };
    }
    const info = body && typeof body === 'object' ? body as Record<string, unknown> : {};
    const version = info.version && typeof info.version === 'object'
        ? (info.version as Record<string, unknown>).git_describe
        : info.version;
    return {
        state: 'ok',
        status,
        chatModel: modelName(info.chat_model),
        completionModel: modelName(info.model),
        version: typeof version === 'string' && version ? version : undefined,
    };
}

/** A model name for display: without the "TabbyML/" vendor prefix the server puts on its own models. */
export function displayModelName(model: string | undefined): string {
    return String(model || '').replace(/^TabbyML\//i, '');
}

/** True when a Tabby server answered, with or without a usable token. */
export function isTabbyUp(health: TabbyHealth): boolean {
    return health.state === 'ok' || health.state === 'auth-required' || health.state === 'token-rejected';
}

/**
 * GET /v1/health, sending the token when one is configured. Never throws:
 * a network failure is "offline".
 */
export async function probeTabbyHealth(
    base: string,
    token: string | undefined,
    timeoutMs = 2500,
    fetchFn: typeof fetch = fetch,
): Promise<TabbyHealth> {
    const root = tabbyRootUrl(base);
    const headers: Record<string, string> = {};
    const trimmedToken = (token || '').trim();
    if (trimmedToken) {
        headers['Authorization'] = `Bearer ${trimmedToken}`;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const response = await fetchFn(`${root}/v1/health`, { method: 'GET', headers, signal: controller.signal });
        let body: unknown;
        if (response.ok) {
            try {
                body = await response.json();
            } catch {
                body = undefined;
            }
        }
        const health = interpretTabbyHealth(response.status, body, !!trimmedToken);
        // A 401/403 is only "Tabby, needs a token" if it is Tabby.
        if ((health.state === 'auth-required' || health.state === 'token-rejected')
            && await identifyTabby(root, timeoutMs, fetchFn) === 'other') {
            return { state: 'error', status: response.status, notTabby: true };
        }
        return health;
    } catch {
        return { state: 'offline' };
    } finally {
        clearTimeout(timer);
    }
}

/** One line for a toast or status hint. */
export function describeTabbyHealth(health: TabbyHealth, base: string): string {
    const root = tabbyRootUrl(base);
    switch (health.state) {
        case 'ok': {
            const parts = [health.version, health.chatModel ? `chat model ${displayModelName(health.chatModel)}` : 'no chat model configured']
                .filter(Boolean);
            return `The AI server is running at ${root} (${parts.join(', ')}).`;
        }
        case 'auth-required':
            return `The AI server is running at ${root} but needs an API token: sign in under Settings → Self-hosted AI.`;
        case 'token-rejected':
            return `The AI server at ${root} rejected the API token: sign in again under Settings → Self-hosted AI.`;
        case 'error':
            return health.notTabby
                ? `${root} answered HTTP ${health.status}, but it isn't the AI server (it doesn't identify itself as one). Check the URL and port.`
                : `${root} answered HTTP ${health.status}; it may not be the AI server.`;
        default:
            return `The AI server is not reachable at ${root}.`;
    }
}
