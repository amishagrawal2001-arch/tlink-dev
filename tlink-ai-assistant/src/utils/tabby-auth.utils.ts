/**
 * Signing in to the self-hosted AI server (Tabby) from the app, so nobody has
 * to open the server's own web page to copy its API token.
 *
 * Tabby's GraphQL API (/graphql), the one its web page uses:
 *  - serverInfo { isAdminInitialized … } answers without signing in;
 *  - register (the first account becomes the admin) and tokenAuth return a
 *    short-lived access token for the GraphQL API;
 *  - me { authToken } with that access token is the API token every other
 *    request (/v1/…) needs, the one the web page shows on its home page;
 *  - resetUserAuthToken replaces that API token (the old one stops working).
 * The GraphQL API also takes the API token itself as a session, which is
 * enough to read the account's email, but not to replace the token: once it
 * is replaced, the old one can't read the new one, so that takes a sign-in.
 */

import { tabbyRootUrl } from './tabby-health.utils';

/** POSTs a body and resolves with the HTTP status and text; rejects only when nothing answered. */
export type TabbyPost = (url: string, body: string, headers: Record<string, string>) => Promise<{ status: number; text: string }>;

/** A failed sign-in, worded for the user (the server's own message where it gave one). */
export class TabbyAuthError extends Error {}

export interface TabbyServerInfo {
    /** False until the first account exists; that account becomes the admin. */
    isAdminInitialized: boolean;
    /** True when the server signs in through SSO only. */
    disablePasswordLogin: boolean;
}

export interface TabbyNewAccount {
    name: string;
    email: string;
    password: string;
    confirmPassword: string;
}

const SERVER_INFO = 'query { serverInfo { isAdminInitialized disablePasswordLogin } }';
const TOKEN_AUTH = 'mutation SignIn($email: String!, $password: String!) { tokenAuth(email: $email, password: $password) { accessToken } }';
const REGISTER = 'mutation Register($name: String!, $email: String!, $password1: String!, $password2: String!) '
    + '{ register(name: $name, email: $email, password1: $password1, password2: $password2) { accessToken } }';
const API_TOKEN = 'query { me { authToken } }';
const ACCOUNT_EMAIL = 'query { me { email } }';
const RESET_TOKEN = 'mutation { resetUserAuthToken }';

/**
 * The message to show for a GraphQL error reply: the field-level ones when
 * Tabby lists them ("Password must be between 8 and 20 characters"), else
 * its top-level message ("Invalid email address or password").
 */
export function tabbyGraphqlErrorMessage(reply: unknown): string {
    const errors = (reply as { errors?: unknown })?.errors;
    if (!Array.isArray(errors) || !errors.length) {
        return '';
    }
    const messages: string[] = [];
    for (const error of errors) {
        const details = error?.extensions?.['validation-errors']?.errors;
        if (Array.isArray(details) && details.length) {
            for (const detail of details) {
                if (typeof detail?.message === 'string' && detail.message.trim()) {
                    messages.push(detail.message.trim());
                }
            }
        } else if (typeof error?.message === 'string' && error.message.trim()) {
            messages.push(error.message.trim());
        }
    }
    return [...new Set(messages)].join('. ');
}

/** One GraphQL request to the server at `base`. Throws TabbyAuthError. */
export async function tabbyGraphql<T>(
    post: TabbyPost,
    base: string,
    query: string,
    variables?: Record<string, unknown>,
    accessToken?: string,
): Promise<T> {
    const root = tabbyRootUrl(base);
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (accessToken) {
        headers['Authorization'] = `Bearer ${accessToken}`;
    }
    let response: { status: number; text: string };
    try {
        response = await post(`${root}/graphql`, JSON.stringify({ query, variables: variables ?? {} }), headers);
    } catch {
        throw new TabbyAuthError(`The AI server didn't answer at ${root}. Start it, then try again.`);
    }
    let reply: any = null;
    try {
        reply = JSON.parse(response.text);
    } catch {
        reply = null;
    }
    const message = tabbyGraphqlErrorMessage(reply);
    if (message) {
        throw new TabbyAuthError(message);
    }
    if (response.status < 200 || response.status >= 300 || !reply?.data) {
        throw new TabbyAuthError(`${root} answered HTTP ${response.status} to the sign-in request; it may not be the AI server.`);
    }
    return reply.data as T;
}

export async function getTabbyServerInfo(post: TabbyPost, base: string): Promise<TabbyServerInfo> {
    const data = await tabbyGraphql<{ serverInfo?: Partial<TabbyServerInfo> }>(post, base, SERVER_INFO);
    return {
        isAdminInitialized: data.serverInfo?.isAdminInitialized !== false,
        disablePasswordLogin: data.serverInfo?.disablePasswordLogin === true,
    };
}

async function apiTokenFor(post: TabbyPost, base: string, accessToken: unknown): Promise<string> {
    if (typeof accessToken !== 'string' || !accessToken) {
        throw new TabbyAuthError('The AI server accepted the sign-in but returned no session.');
    }
    const data = await tabbyGraphql<{ me?: { authToken?: unknown } }>(post, base, API_TOKEN, undefined, accessToken);
    const token = data.me?.authToken;
    if (typeof token !== 'string' || !token.trim()) {
        throw new TabbyAuthError('Signed in, but the AI server returned no API token for this account.');
    }
    return token.trim();
}

/** Sign in with email and password; resolves with the account's API token. */
export async function signInToTabby(post: TabbyPost, base: string, email: string, password: string): Promise<string> {
    const data = await tabbyGraphql<{ tokenAuth?: { accessToken?: unknown } }>(
        post, base, TOKEN_AUTH, { email: email.trim(), password });
    return apiTokenFor(post, base, data.tokenAuth?.accessToken);
}

/**
 * Sign in, replace the account's API token, and resolve with the new one.
 * The old token stops working everywhere it is used (editor extensions too).
 */
export async function replaceTabbyToken(post: TabbyPost, base: string, email: string, password: string): Promise<string> {
    const data = await tabbyGraphql<{ tokenAuth?: { accessToken?: unknown } }>(
        post, base, TOKEN_AUTH, { email: email.trim(), password });
    const accessToken = data.tokenAuth?.accessToken;
    if (typeof accessToken !== 'string' || !accessToken) {
        throw new TabbyAuthError('The AI server accepted the sign-in but returned no session.');
    }
    const reset = await tabbyGraphql<{ resetUserAuthToken?: unknown }>(post, base, RESET_TOKEN, undefined, accessToken);
    if (reset.resetUserAuthToken !== true) {
        throw new TabbyAuthError('The AI server did not replace the API token.');
    }
    return apiTokenFor(post, base, accessToken);
}

/** The email of the account an API token belongs to, or '' when the server doesn't say. Never throws. */
export async function getTabbyAccountEmail(post: TabbyPost, base: string, apiToken: string): Promise<string> {
    try {
        const data = await tabbyGraphql<{ me?: { email?: unknown } }>(post, base, ACCOUNT_EMAIL, undefined, apiToken);
        return typeof data.me?.email === 'string' ? data.me.email : '';
    } catch {
        return '';
    }
}

/** Problems to fix before sending a new account, or '' when it can be sent. */
export function checkTabbyNewAccount(account: TabbyNewAccount): string {
    if (!account.name.trim()) {
        return 'Enter a name for the account.';
    }
    if (!/^[^\s@]+@[^\s@]+$/.test(account.email.trim())) {
        return 'Enter an email address (it is only the account name; no mail is sent).';
    }
    if (account.password !== account.confirmPassword) {
        return 'The two passwords differ.';
    }
    return '';
}

/**
 * Create the server's first account (it becomes the admin); resolves with
 * its API token. Later accounts need an invitation from the admin, which
 * this doesn't do.
 */
export async function createTabbyAccount(post: TabbyPost, base: string, account: TabbyNewAccount): Promise<string> {
    const problem = checkTabbyNewAccount(account);
    if (problem) {
        throw new TabbyAuthError(problem);
    }
    const data = await tabbyGraphql<{ register?: { accessToken?: unknown } }>(post, base, REGISTER, {
        name: account.name.trim(),
        email: account.email.trim(),
        password1: account.password,
        password2: account.confirmPassword,
    });
    return apiTokenFor(post, base, data.register?.accessToken);
}

/** "localhost", "127.0.0.1" and "[::1]" are the same server. */
function sameServer(a: string, b: string): boolean {
    const key = (value: string) => {
        try {
            const url = new URL(tabbyRootUrl(value));
            const host = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ? 'localhost' : url.hostname;
            const port = url.port || (url.protocol === 'https:' ? '443' : '80');
            return `${url.protocol}//${host}:${port}${url.pathname.replace(/\/+$/, '')}`;
        } catch {
            return tabbyRootUrl(value).toLowerCase();
        }
    };
    return key(a) === key(b);
}

/**
 * AI Chat's profiles with the new API token on those that use the server at
 * `base` (provider tabby; an empty Base URL means localhost:8080). Returns a
 * new array with new objects for the changed profiles, so an open chat tab
 * can tell its copies are out of date, and how many changed.
 */
export function withTabbyTokenInChatProfiles(
    profiles: unknown,
    base: string,
    token: string,
    defaultBaseUrl = 'http://localhost:8080',
): { profiles: unknown[]; changed: number } {
    if (!Array.isArray(profiles)) {
        return { profiles: [], changed: 0 };
    }
    let changed = 0;
    const next = profiles.map(profile => {
        if (!profile || typeof profile !== 'object' || (profile as any).provider !== 'tabby') {
            return profile;
        }
        const profileBase = String((profile as any).baseUrl || '').trim() || defaultBaseUrl;
        if (!sameServer(profileBase, base) || (profile as any).apiKey === token) {
            return profile;
        }
        changed++;
        return { ...profile, apiKey: token };
    });
    return { profiles: next, changed };
}

/**
 * POST over fetch, and over Node's http(s) when fetch fails outright (a
 * proxy setting or CORS in front of the server; the status check does the
 * same).
 */
export function createTabbyPost(timeoutMs = 15_000): TabbyPost {
    return async (url, body, headers) => {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
            const response = await fetch(url, { method: 'POST', headers, body, signal: controller.signal });
            return { status: response.status, text: await response.text() };
        } catch (error) {
            const viaNode = await nodePost(url, body, headers, timeoutMs);
            if (viaNode) {
                return viaNode;
            }
            throw error;
        } finally {
            clearTimeout(timer);
        }
    };
}

function nodePost(url: string, body: string, headers: Record<string, string>, timeoutMs: number): Promise<{ status: number; text: string } | null> {
    const nodeRequire = (globalThis as any)?.window?.require;
    let parsed: URL;
    try {
        parsed = new URL(url);
    } catch {
        return Promise.resolve(null);
    }
    const lib = nodeRequire?.(parsed.protocol === 'https:' ? 'https' : 'http');
    if (!lib?.request) {
        return Promise.resolve(null);
    }
    return new Promise(resolve => {
        let settled = false;
        const finish = (value: { status: number; text: string } | null) => {
            if (!settled) {
                settled = true;
                resolve(value);
            }
        };
        const request = lib.request(parsed, { method: 'POST', headers: { ...headers, 'Content-Length': new TextEncoder().encode(body).length } }, (response: any) => {
            let text = '';
            response.setEncoding('utf8');
            response.on('data', (chunk: string) => {
                if (text.length < 1_000_000) {
                    text += chunk;
                }
            });
            response.on('end', () => finish({ status: response.statusCode ?? 0, text }));
            response.on('error', () => finish(null));
        });
        request.setTimeout(timeoutMs, () => {
            request.destroy();
            finish(null);
        });
        request.on('error', () => finish(null));
        request.end(body);
    });
}
