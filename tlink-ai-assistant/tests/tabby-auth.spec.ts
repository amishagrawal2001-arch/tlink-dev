import {
    checkTabbyNewAccount,
    createTabbyAccount,
    getTabbyAccount,
    getTabbySeats,
    getTabbyServerInfo,
    inviteToTabby,
    parseTabbyInvitation,
    replaceTabbyToken,
    signInToTabby,
    TabbyAuthError,
    TabbyPost,
    tabbyGraphqlErrorMessage,
    withTabbyTokenInChatProfiles,
} from '../src/utils/tabby-auth.utils';

/** Test values built at run time, so nothing token-shaped sits in the source. */
const accessToken = ['access', 'test', 'value'].join('-');
const apiToken = ['auth', 'test', 'value'].join('_');
const password = ['Test', 'pass', '1!'].join('-');
/** Invitation codes are UUIDs; these are built at run time too. */
const inviteCode = ['0000', 'test', 'invite'].join('-');
const otherCode = ['1111', 'test', 'invite'].join('-');

interface Sent {
    url: string;
    query: string;
    variables: Record<string, unknown>;
    authorization?: string;
}

/** A fake server: answers each request with the next reply, recording what was sent. */
function fakeServer(replies: Array<{ status?: number; body: unknown } | Error>): { post: TabbyPost; sent: Sent[] } {
    const sent: Sent[] = [];
    const post: TabbyPost = async (url, body, headers) => {
        const parsed = JSON.parse(body);
        sent.push({ url, query: parsed.query, variables: parsed.variables, authorization: headers['Authorization'] });
        const reply = replies.shift();
        if (!reply) {
            throw new Error('unexpected request');
        }
        if (reply instanceof Error) {
            throw reply;
        }
        return { status: reply.status ?? 200, text: JSON.stringify(reply.body) };
    };
    return { post, sent };
}

describe('tabbyGraphqlErrorMessage', () => {
    it('prefers the field messages Tabby lists for invalid input', () => {
        expect(tabbyGraphqlErrorMessage({
            data: null,
            errors: [{
                message: 'Invalid input parameters',
                extensions: { 'validation-errors': { errors: [{ path: 'password', message: 'Password must be between 8 and 20 characters' }] } },
            }],
        })).toBe('Password must be between 8 and 20 characters');
    });

    it('uses the top-level message otherwise, and is empty without errors', () => {
        expect(tabbyGraphqlErrorMessage({ data: null, errors: [{ message: 'Invalid email address or password' }] }))
            .toBe('Invalid email address or password');
        expect(tabbyGraphqlErrorMessage({ data: { me: null } })).toBe('');
        expect(tabbyGraphqlErrorMessage(null)).toBe('');
    });
});

describe('getTabbyServerInfo', () => {
    it('reads whether the first account exists, at the root URL', async () => {
        const { post, sent } = fakeServer([{ body: { data: { serverInfo: { isAdminInitialized: false, disablePasswordLogin: false } } } }]);
        await expect(getTabbyServerInfo(post, 'http://localhost:8080/v1')).resolves.toEqual({ isAdminInitialized: false, disablePasswordLogin: false });
        expect(sent[0].url).toBe('http://localhost:8080/graphql');
        expect(sent[0].authorization).toBeUndefined();
    });

    it('says the server did not answer when nothing answered', async () => {
        const { post } = fakeServer([new TypeError('fetch failed')]);
        await expect(getTabbyServerInfo(post, 'http://localhost:18080')).rejects.toThrow("The AI server didn't answer at http://localhost:18080");
    });

    it('says when something other than the server answered', async () => {
        const { post } = fakeServer([{ status: 404, body: 'Not Found' }]);
        await expect(getTabbyServerInfo(post, 'http://localhost:8080')).rejects.toThrow('answered HTTP 404');
    });
});

describe('signInToTabby', () => {
    it('signs in, then reads the API token with the session it got', async () => {
        const { post, sent } = fakeServer([
            { body: { data: { tokenAuth: { accessToken } } } },
            { body: { data: { me: { authToken: apiToken } } } },
        ]);
        await expect(signInToTabby(post, 'http://localhost:8080', ' user@example.test ', password)).resolves.toBe(apiToken);
        expect(sent[0].query).toContain('tokenAuth');
        expect(sent[0].variables).toEqual({ email: 'user@example.test', password });
        expect(sent[0].authorization).toBeUndefined();
        expect(sent[1].query).toContain('authToken');
        expect(sent[1].authorization).toBe(`Bearer ${accessToken}`);
    });

    it("shows the server's message for a wrong password", async () => {
        const { post, sent } = fakeServer([{ body: { data: null, errors: [{ message: 'Invalid email address or password' }] } }]);
        const failure = signInToTabby(post, 'http://localhost:8080', 'user@example.test', password);
        await expect(failure).rejects.toBeInstanceOf(TabbyAuthError);
        await expect(failure).rejects.toThrow('Invalid email address or password');
        expect(sent).toHaveLength(1);
    });

    it('fails clearly when the account has no API token', async () => {
        const { post } = fakeServer([
            { body: { data: { tokenAuth: { accessToken } } } },
            { body: { data: { me: { authToken: '' } } } },
        ]);
        await expect(signInToTabby(post, 'http://localhost:8080', 'user@example.test', password)).rejects.toThrow('no API token');
    });
});

describe('createTabbyAccount', () => {
    const account = { name: 'Test User', email: 'user@example.test', password, confirmPassword: password };

    it('checks the form before sending anything', async () => {
        expect(checkTabbyNewAccount({ ...account, name: ' ' })).toMatch(/name/);
        expect(checkTabbyNewAccount({ ...account, email: 'not-an-email' })).toMatch(/email address/);
        expect(checkTabbyNewAccount({ ...account, confirmPassword: `${password}x` })).toMatch(/differ/);
        expect(checkTabbyNewAccount(account)).toBe('');
        const { post, sent } = fakeServer([]);
        await expect(createTabbyAccount(post, 'http://localhost:8080', { ...account, confirmPassword: '' })).rejects.toThrow(/differ/);
        expect(sent).toHaveLength(0);
    });

    it('registers the first account, then reads its API token', async () => {
        const { post, sent } = fakeServer([
            { body: { data: { register: { accessToken } } } },
            { body: { data: { me: { authToken: apiToken } } } },
        ]);
        await expect(createTabbyAccount(post, 'http://localhost:8080', account)).resolves.toBe(apiToken);
        expect(sent[0].query).toContain('register');
        expect(sent[0].variables).toEqual({ name: 'Test User', email: 'user@example.test', password1: password, password2: password });
        expect(sent[1].authorization).toBe(`Bearer ${accessToken}`);
    });

    it('sends the invitation code for a later account (a pasted invite link works too)', async () => {
        const { post, sent } = fakeServer([
            { body: { data: { register: { accessToken } } } },
            { body: { data: { me: { authToken: apiToken } } } },
        ]);
        const link = `http://localhost:8080/auth/signup?invitationCode=${inviteCode}&email=user%40example.test`;
        await expect(createTabbyAccount(post, 'http://localhost:8080', { ...account, invitationCode: link })).resolves.toBe(apiToken);
        expect(sent[0].variables).toEqual({ name: 'Test User', email: 'user@example.test', password1: password, password2: password, invitationCode: inviteCode });
    });

    it('asks for the code before sending, and explains a code the server refuses', async () => {
        expect(checkTabbyNewAccount({ ...account, invitationCode: ' ' })).toMatch(/invitation code/);
        expect(checkTabbyNewAccount({ ...account, email: 'x', invitationCode: inviteCode })).toMatch(/invitation was made for/);
        const refused = { body: { data: null, errors: [{ message: 'Invitation code is not valid' }] } };
        await expect(createTabbyAccount(fakeServer([refused]).post, 'http://localhost:8080', { ...account, invitationCode: inviteCode }))
            .rejects.toThrow("This invitation code doesn't work for user@example.test");
        await expect(createTabbyAccount(fakeServer([refused]).post, 'http://localhost:8080', account))
            .rejects.toThrow('needs an invitation from its admin');
        const otherEmail = { body: { data: null, errors: [{ message: 'Invitation code is not for this email address' }] } };
        await expect(createTabbyAccount(fakeServer([otherEmail]).post, 'http://localhost:8080', { ...account, invitationCode: inviteCode }))
            .rejects.toThrow('made for a different email address than user@example.test');
    });
});

describe('parseTabbyInvitation', () => {
    it('takes the code as typed, or the code and email from the invite link', () => {
        expect(parseTabbyInvitation(`  ${inviteCode}  `)).toEqual({ code: inviteCode, email: '' });
        expect(parseTabbyInvitation(`http://server:8080/auth/signup?invitationCode=${inviteCode}&email=user%40example.test`))
            .toEqual({ code: inviteCode, email: 'user@example.test' });
        // As copied out of the invitation email's HTML.
        expect(parseTabbyInvitation(`http://server:8080/auth/signup?invitationCode=${inviteCode}&amp;email=user@example.test`))
            .toEqual({ code: inviteCode, email: 'user@example.test' });
        expect(parseTabbyInvitation('')).toEqual({ code: '', email: '' });
    });
});

describe('inviteToTabby', () => {
    const admin = { email: 'admin@example.test', password };
    const listed = (nodes: Array<{ email: string; code: string }>, next?: string) => ({
        body: { data: { invitations: { edges: nodes.map(node => ({ node })), pageInfo: { hasNextPage: !!next, endCursor: next ?? null } } } },
    });

    it('signs in, invites with that session, then reads the code for that email', async () => {
        const { post, sent } = fakeServer([
            { body: { data: { tokenAuth: { accessToken } } } },
            { body: { data: { createInvitation: 'id-1' } } },
            listed([{ email: 'other@example.test', code: otherCode }, { email: 'New@Example.test', code: inviteCode }]),
        ]);
        await expect(inviteToTabby(post, 'http://localhost:8080/v1', admin, ' new@example.test '))
            .resolves.toEqual({ email: 'new@example.test', code: inviteCode });
        expect(sent[0].query).toContain('tokenAuth');
        expect(sent[1].query).toContain('createInvitation');
        expect(sent[1].variables).toEqual({ email: 'new@example.test' });
        expect(sent[1].authorization).toBe(`Bearer ${accessToken}`);
        expect(sent[2].authorization).toBe(`Bearer ${accessToken}`);
    });

    it('gives the existing code when that email was invited before, looking through every page', async () => {
        const { post, sent } = fakeServer([
            { body: { data: { tokenAuth: { accessToken } } } },
            { body: { data: null, errors: [{ message: 'Failed to create invitation, email already exists' }] } },
            listed([{ email: 'other@example.test', code: otherCode }], 'cursor-1'),
            listed([{ email: 'new@example.test', code: inviteCode }]),
        ]);
        await expect(inviteToTabby(post, 'http://localhost:8080', admin, 'new@example.test'))
            .resolves.toEqual({ email: 'new@example.test', code: inviteCode });
        expect(sent[3].variables).toEqual({ after: 'cursor-1' });
    });

    it('explains an existing account and a full license', async () => {
        const failing = (message: string) => fakeServer([
            { body: { data: { tokenAuth: { accessToken } } } },
            { body: { data: null, errors: [{ message }] } },
        ]).post;
        await expect(inviteToTabby(failing('User already registered'), 'http://localhost:8080', admin, 'new@example.test'))
            .rejects.toThrow('new@example.test already has an account on this server');
        await expect(inviteToTabby(failing('No sufficient seats under current license'), 'http://localhost:8080', admin, 'new@example.test'))
            .rejects.toThrow("Every account the server's license allows is in use");
        await expect(inviteToTabby(failing('Insufficient permissions'), 'http://localhost:8080', admin, 'new@example.test'))
            .rejects.toThrow('Insufficient permissions');
    });

    it('checks the email and password before sending anything, and stops at a wrong password', async () => {
        const quiet = fakeServer([]);
        await expect(inviteToTabby(quiet.post, 'http://localhost:8080', admin, 'not-an-email')).rejects.toThrow('email address of the person');
        await expect(inviteToTabby(quiet.post, 'http://localhost:8080', { ...admin, password: '' }, 'new@example.test')).rejects.toThrow('your password');
        expect(quiet.sent).toHaveLength(0);
        const wrong = fakeServer([{ body: { data: null, errors: [{ message: 'Invalid email address or password' }] } }]);
        await expect(inviteToTabby(wrong.post, 'http://localhost:8080', admin, 'new@example.test')).rejects.toThrow('Invalid email address or password');
        expect(wrong.sent).toHaveLength(1);
    });
});

describe('replaceTabbyToken', () => {
    const newToken = ['auth', 'new', 'value'].join('_');

    it('signs in, replaces the token with that session, then reads the new one', async () => {
        const { post, sent } = fakeServer([
            { body: { data: { tokenAuth: { accessToken } } } },
            { body: { data: { resetUserAuthToken: true } } },
            { body: { data: { me: { authToken: newToken } } } },
        ]);
        await expect(replaceTabbyToken(post, 'http://localhost:8080/v1', 'user@example.test', password)).resolves.toBe(newToken);
        expect(sent.map(request => request.url)).toEqual(Array(3).fill('http://localhost:8080/graphql'));
        expect(sent[0].query).toContain('tokenAuth');
        expect(sent[1].query).toContain('resetUserAuthToken');
        expect(sent[1].authorization).toBe(`Bearer ${accessToken}`);
        expect(sent[2].authorization).toBe(`Bearer ${accessToken}`);
    });

    it('stops at a wrong password, before touching the token', async () => {
        const { post, sent } = fakeServer([{ body: { data: null, errors: [{ message: 'Invalid email address or password' }] } }]);
        await expect(replaceTabbyToken(post, 'http://localhost:8080', 'user@example.test', password)).rejects.toThrow('Invalid email address or password');
        expect(sent).toHaveLength(1);
    });

    it('fails clearly when the server does not replace it', async () => {
        const { post } = fakeServer([
            { body: { data: { tokenAuth: { accessToken } } } },
            { body: { data: { resetUserAuthToken: false } } },
        ]);
        await expect(replaceTabbyToken(post, 'http://localhost:8080', 'user@example.test', password)).rejects.toThrow('did not replace');
    });
});

describe('getTabbyAccount', () => {
    it("reads the account's email and whether it is an admin, with the API token", async () => {
        const { post, sent } = fakeServer([{ body: { data: { me: { email: 'user@example.test', isAdmin: true } } } }]);
        await expect(getTabbyAccount(post, 'http://localhost:8080', apiToken)).resolves.toEqual({ email: 'user@example.test', isAdmin: true });
        expect(sent[0].authorization).toBe(`Bearer ${apiToken}`);
    });

    it('is empty, and not an admin, when the server refuses or does not answer', async () => {
        const none = { email: '', isAdmin: false };
        await expect(getTabbyAccount(fakeServer([{ body: { data: null, errors: [{ message: "You're not logged in" }] } }]).post, 'http://localhost:8080', apiToken)).resolves.toEqual(none);
        await expect(getTabbyAccount(fakeServer([new TypeError('fetch failed')]).post, 'http://localhost:8080', apiToken)).resolves.toEqual(none);
    });
});

describe('getTabbySeats', () => {
    it("reads the license's seats with the API token, or null", async () => {
        await expect(getTabbySeats(fakeServer([{ body: { data: { license: { seats: 5, seatsUsed: 2 } } } }]).post, 'http://localhost:8080', apiToken))
            .resolves.toEqual({ seats: 5, used: 2 });
        await expect(getTabbySeats(fakeServer([{ body: { data: { license: null } } }]).post, 'http://localhost:8080', apiToken)).resolves.toBeNull();
        await expect(getTabbySeats(fakeServer([new TypeError('fetch failed')]).post, 'http://localhost:8080', apiToken)).resolves.toBeNull();
    });
});

describe('withTabbyTokenInChatProfiles', () => {
    const profiles = [
        { id: 'a', provider: 'tabby', baseUrl: 'http://localhost:8080', apiKey: 'old' },
        { id: 'b', provider: 'tabby', baseUrl: 'http://127.0.0.1:8080/v1/', apiKey: '' },
        { id: 'c', provider: 'tabby', baseUrl: '', apiKey: '' },
        { id: 'd', provider: 'tabby', baseUrl: 'http://localhost:18080', apiKey: 'remote' },
        { id: 'e', provider: 'openai', baseUrl: 'http://localhost:8080', apiKey: 'other' },
    ];

    it('sets the token on the profiles for the same server only, as new objects', () => {
        const result = withTabbyTokenInChatProfiles(profiles, 'http://localhost:8080', apiToken);
        expect(result.changed).toBe(3);
        const next = result.profiles as typeof profiles;
        expect(next.map(profile => profile.apiKey)).toEqual([apiToken, apiToken, apiToken, 'remote', 'other']);
        expect(next[0]).not.toBe(profiles[0]);
        expect(next[3]).toBe(profiles[3]);
        expect(profiles[0].apiKey).toBe('old');
    });

    it('changes nothing when the token is already there, or there are no profiles', () => {
        const once = withTabbyTokenInChatProfiles(profiles, 'http://localhost:8080', apiToken).profiles;
        expect(withTabbyTokenInChatProfiles(once, 'http://localhost:8080', apiToken).changed).toBe(0);
        expect(withTabbyTokenInChatProfiles(undefined, 'http://localhost:8080', apiToken)).toEqual({ profiles: [], changed: 0 });
    });
});
