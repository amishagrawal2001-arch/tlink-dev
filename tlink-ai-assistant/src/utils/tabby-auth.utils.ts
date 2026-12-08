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
 *  - resetUserAuthToken replaces that API token (the old one stops working);
 *  - every account after the first needs an invitation: the admin makes one
 *    for the person's email (createInvitation), and register takes its code.
 * The GraphQL API also takes the API token itself as a session, which is
 * enough to read the account (email, admin or not) and the license's seats,
 * but not to replace the token (once it is replaced, the old one can't read
 * the new one) or to invite: the server refuses those without a sign-in.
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
    /**
     * Joining with an admin's invitation (every account after the first): its
     * code, or the whole invite link. Leave out for the server's first account.
     */
    invitationCode?: string;
}

/** The account an API token belongs to. */
export interface TabbyAccount {
    /** '' when the server doesn't say. */
    email: string;
    /** The server's admins can invite people. */
    isAdmin: boolean;
}

/** How many accounts the server's license allows, and how many exist. */
export interface TabbySeats {
    seats: number;
    used: number;
}

/** An invitation the admin hands to the person: it works once, with that email only. */
export interface TabbyInvitation {
    email: string;
    code: string;
}

const SERVER_INFO = 'query { serverInfo { isAdminInitialized disablePasswordLogin } }';
const TOKEN_AUTH = 'mutation SignIn($email: String!, $password: String!) { tokenAuth(email: $email, password: $password) { accessToken } }';
const REGISTER = 'mutation Register($name: String!, $email: String!, $password1: String!, $password2: String!, $invitationCode: String) '
    + '{ register(name: $name, email: $email, password1: $password1, password2: $password2, invitationCode: $invitationCode) { accessToken } }';
const API_TOKEN = 'query { me { authToken } }';
const ACCOUNT = 'query { me { email isAdmin } }';
const SEATS = 'query { license { seats seatsUsed } }';
const RESET_TOKEN = 'mutation { resetUserAuthToken }';
const CREATE_INVITATION = 'mutation Invite($email: String!) { createInvitation(email: $email) }';
const INVITATIONS = 'query Invitations($after: String) '
    + '{ invitations(first: 100, after: $after) { edges { node { email code } } pageInfo { hasNextPage endCursor } } }';

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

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

/** Sign in with email and password; resolves with a short-lived GraphQL session (not the API token). */
async function signInSession(post: TabbyPost, base: string, email: string, password: string): Promise<string> {
    const data = await tabbyGraphql<{ tokenAuth?: { accessToken?: unknown } }>(
        post, base, TOKEN_AUTH, { email: email.trim(), password });
    const accessToken = data.tokenAuth?.accessToken;
    if (typeof accessToken !== 'string' || !accessToken) {
        throw new TabbyAuthError('The AI server accepted the sign-in but returned no session.');
    }
    return accessToken;
}

/** Sign in with email and password; resolves with the account's API token. */
export async function signInToTabby(post: TabbyPost, base: string, email: string, password: string): Promise<string> {
    return apiTokenFor(post, base, await signInSession(post, base, email, password));
}

/**
 * Sign in, replace the account's API token, and resolve with the new one.
 * The old token stops working everywhere it is used (editor extensions too).
 */
export async function replaceTabbyToken(post: TabbyPost, base: string, email: string, password: string): Promise<string> {
    const accessToken = await signInSession(post, base, email, password);
    const reset = await tabbyGraphql<{ resetUserAuthToken?: unknown }>(post, base, RESET_TOKEN, undefined, accessToken);
    if (reset.resetUserAuthToken !== true) {
        throw new TabbyAuthError('The AI server did not replace the API token.');
    }
    return apiTokenFor(post, base, accessToken);
}

/** The account an API token belongs to; an empty email and no admin when the server doesn't say. Never throws. */
export async function getTabbyAccount(post: TabbyPost, base: string, apiToken: string): Promise<TabbyAccount> {
    try {
        const data = await tabbyGraphql<{ me?: { email?: unknown; isAdmin?: unknown } }>(post, base, ACCOUNT, undefined, apiToken);
        return {
            email: typeof data.me?.email === 'string' ? data.me.email : '',
            isAdmin: data.me?.isAdmin === true,
        };
    } catch {
        return { email: '', isAdmin: false };
    }
}

/** How many accounts the server's license allows and has, or null when it doesn't say. Never throws. */
export async function getTabbySeats(post: TabbyPost, base: string, apiToken: string): Promise<TabbySeats | null> {
    try {
        const data = await tabbyGraphql<{ license?: { seats?: unknown; seatsUsed?: unknown } }>(post, base, SEATS, undefined, apiToken);
        const seats = data.license?.seats;
        const used = data.license?.seatsUsed;
        return typeof seats === 'number' && typeof used === 'number' ? { seats, used } : null;
    } catch {
        return null;
    }
}

/**
 * An invitation as the person pasted it: the code itself, or the server's
 * invite link (…/auth/signup?invitationCode=…&email=…), whose email is
 * returned too ('' otherwise).
 */
export function parseTabbyInvitation(input: string): TabbyInvitation {
    const text = (input || '').trim();
    const code = /[?&]invitationCode=([^&#\s]+)/i.exec(text);
    if (!code) {
        return { code: text, email: '' };
    }
    const email = /(?:[?&]|&amp;)email=([^&#\s]+)/i.exec(text);
    return { code: decodeParam(code[1]), email: email ? decodeParam(email[1]) : '' };
}

function decodeParam(value: string): string {
    try {
        return decodeURIComponent(value).trim();
    } catch {
        return value.trim();
    }
}

/** Problems to fix before sending a new account, or '' when it can be sent. */
export function checkTabbyNewAccount(account: TabbyNewAccount): string {
    const joining = account.invitationCode !== undefined;
    if (!account.name.trim()) {
        return 'Enter a name for the account.';
    }
    if (!/^[^\s@]+@[^\s@]+$/.test(account.email.trim())) {
        return joining
            ? 'Enter the email address the invitation was made for.'
            : 'Enter an email address (it is only the account name; no mail is sent).';
    }
    if (joining && !parseTabbyInvitation(account.invitationCode ?? '').code) {
        return 'Enter the invitation code from the server\'s admin.';
    }
    if (account.password !== account.confirmPassword) {
        return 'The two passwords differ.';
    }
    return '';
}

/**
 * Create an account and resolve with its API token: the server's first one
 * (it becomes the admin), or a later one with the admin's invitation.
 */
export async function createTabbyAccount(post: TabbyPost, base: string, account: TabbyNewAccount): Promise<string> {
    const problem = checkTabbyNewAccount(account);
    if (problem) {
        throw new TabbyAuthError(problem);
    }
    const email = account.email.trim();
    const invitationCode = account.invitationCode !== undefined ? parseTabbyInvitation(account.invitationCode).code : '';
    let data: { register?: { accessToken?: unknown } };
    try {
        data = await tabbyGraphql<{ register?: { accessToken?: unknown } }>(post, base, REGISTER, {
            name: account.name.trim(),
            email,
            password1: account.password,
            password2: account.confirmPassword,
            ...(invitationCode ? { invitationCode } : {}),
        });
    } catch (error) {
        if (error instanceof TabbyAuthError && invitationCode && /not for this email/i.test(error.message)) {
            throw new TabbyAuthError(`This invitation was made for a different email address than ${email}. Use the email the admin invited.`);
        }
        if (error instanceof TabbyAuthError && /invitation code is not valid/i.test(error.message)) {
            throw new TabbyAuthError(invitationCode
                ? `This invitation code doesn't work for ${email}. Use the email address the invitation was made for; a code works only once.`
                : 'This server already has an account, so a new one needs an invitation from its admin.');
        }
        throw error;
    }
    return apiTokenFor(post, base, data.register?.accessToken);
}

/**
 * Invite someone (the server's admins only) and resolve with the code to
 * hand them. The server takes invitations only from a sign-in, not from the
 * API token, so this signs in with the admin's password first. Inviting an
 * email again gives the invitation it already has.
 */
export async function inviteToTabby(
    post: TabbyPost,
    base: string,
    admin: { email: string; password: string },
    inviteeEmail: string,
): Promise<TabbyInvitation> {
    const email = inviteeEmail.trim();
    if (!EMAIL.test(email)) {
        throw new TabbyAuthError('Enter the email address of the person to invite.');
    }
    if (!admin.email.trim() || !admin.password) {
        throw new TabbyAuthError('Enter your password to confirm.');
    }
    const session = await signInSession(post, base, admin.email, admin.password);
    try {
        await tabbyGraphql<{ createInvitation?: unknown }>(post, base, CREATE_INVITATION, { email }, session);
    } catch (error) {
        if (!(error instanceof TabbyAuthError)) {
            throw error;
        }
        if (/already registered/i.test(error.message)) {
            throw new TabbyAuthError(`${email} already has an account on this server: they can sign in.`);
        }
        if (/sufficient seats/i.test(error.message)) {
            throw new TabbyAuthError('Every account the server\'s license allows is in use (the free edition allows 5), so it takes no more invitations.');
        }
        if (!/already exists/i.test(error.message)) {
            throw error;
        }
        // Invited before: hand out that invitation's code again.
    }
    const code = await findInvitationCode(post, base, session, email);
    if (!code) {
        throw new TabbyAuthError('The AI server made the invitation but did not return its code.');
    }
    return { email, code };
}

async function findInvitationCode(post: TabbyPost, base: string, session: string, email: string): Promise<string> {
    let after: string | null = null;
    for (let page = 0; page < 50; page++) {
        const data: any = await tabbyGraphql(post, base, INVITATIONS, { after }, session);
        const connection = data.invitations;
        for (const edge of connection?.edges ?? []) {
            const node = edge?.node;
            if (typeof node?.email === 'string' && node.email.toLowerCase() === email.toLowerCase() && typeof node.code === 'string') {
                return node.code;
            }
        }
        if (!connection?.pageInfo?.hasNextPage || !connection.pageInfo.endCursor) {
            return '';
        }
        after = connection.pageInfo.endCursor;
    }
    return '';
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
