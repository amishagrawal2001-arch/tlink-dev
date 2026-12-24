import { FakeWindow, Received, request, startServer, TestServer } from './fakes'

const mockWindows: any[] = []
jest.mock('@electron/remote', () => ({
    BrowserWindow: class {
        handlers: Record<string, (event: any, url: string) => void> = {}
        webContents = { on: (name: string, handler: any) => { this.handlers[name] = handler } }
        closed = false
        address = ''
        onClosed: () => void = () => undefined
        constructor (public options: any) { mockWindows.push(this) }
        on (_: string, handler: () => void): void { this.onClosed = handler }
        async loadURL (url: string): Promise<void> { this.address = url }
        close (): void {
            this.closed = true
            this.onClosed()
        }
    },
}), { virtual: true })

describe('OAuth2 tokens', () => {
    let server: TestServer
    /** Seconds; undefined: the server doesn't say. */
    let lifetime: number | undefined
    const tokenRequests = () => server.received.filter(r => r.url === '/token')
    const form = (r: Received) => Object.fromEntries(new URLSearchParams(r.body.toString()))

    beforeEach(async () => {
        lifetime = 3600
        mockWindows.length = 0
        server = await startServer((req, res) => {
            const n = tokenRequests().length
            res.end(req.url === '/token'
                ? JSON.stringify({ access_token: `A${n}`, refresh_token: `R${n}`, expires_in: lifetime })
                : req.headers.authorization)
        })
    })
    afterEach(async () => server.close())

    const secured = (extra = {}) => request({
        url: `${server.url}/api`,
        auth: { type: 'oauth2', oauth2: { grantType: 'client_credentials', tokenUrl: `${server.url}/token`, clientId: 'app', ...extra } },
    })

    it('are used until they expire', async () => {
        const { http } = new FakeWindow()
        const options = secured()
        expect((await http.execute(options)).body).toBe('Bearer A1')
        expect((await http.execute(options)).body).toBe('Bearer A1')
        expect(tokenRequests()).toHaveLength(1)
    })

    it('are used for an hour when the server doesn\'t say how long they last', async () => {
        lifetime = undefined
        const { http } = new FakeWindow()
        const options = secured()
        await http.execute(options)
        await http.execute(options)
        expect(tokenRequests()).toHaveLength(1)
        expect(options.auth.oauth2!.expiresAt! - Date.now()).toBeGreaterThan(3_500_000)
    })

    it('are renewed with the newest refresh token', async () => {
        lifetime = 1
        const { http } = new FakeWindow()
        const options = secured()
        for (let i = 0; i < 3; i++) {
            await http.execute(options)
        }
        expect(tokenRequests().map(r => form(r).refresh_token)).toEqual([undefined, 'R1', 'R2'])
    })

    it('aren\'t sent to another environment\'s server', async () => {
        const { http, env } = new FakeWindow()
        env.create('dev')
        env.update({ ...env.environments[0], variables: [{ key: 'client', value: 'dev-app', enabled: true, secret: false }] })
        env.setActive(env.environments[0].id)
        const options = secured({ clientId: '{{client}}' })
        await http.execute(options)
        env.setVariable('client', 'prod-app')
        await http.execute(options)
        expect(tokenRequests().map(r => [form(r).client_id, form(r).grant_type])).toEqual([
            ['dev-app', 'client_credentials'], ['prod-app', 'client_credentials'],
        ])
        expect(options.auth.oauth2!.clientId).toBe('{{client}}')
    })

    it('of a request saved by an older version are still used', async () => {
        const options = secured({ accessToken: 'old', expiresAt: Date.now() + 600_000 })
        expect((await new FakeWindow().http.execute(options)).body).toBe('Bearer old')
        expect(tokenRequests()).toHaveLength(0)
    })

    describe('signing in', () => {
        const signIn = () => {
            const answer = new FakeWindow().oauth2.acquireToken({
                grantType: 'authorization_code', authUrl: 'https://id.test/login', tokenUrl: `${server.url}/token`, clientId: 'app',
                redirectUri: 'http://127.0.0.1:1/callback',
            }).catch((e: Error) => e.message)
            return new Promise<{ win: any, state: string, answer: Promise<string> }>(resolve => {
                const wait = () => mockWindows[0]?.address
                    ? resolve({ win: mockWindows[0], state: new URL(mockWindows[0].address).searchParams.get('state')!, answer })
                    : setTimeout(wait, 5)
                wait()
            })
        }

        it('only takes a code that comes back to the redirect address with our state', async () => {
            const { win, state, answer } = await signIn()
            const goTo = (url: string) => win.handlers['will-redirect']({}, url)
            goTo(`http://127.0.0.1:1/callback.evil.test/?code=stolen&state=${state}`)
            goTo(`http://127.0.0.1:1/callback-help?code=stolen&state=${state}`)
            expect(win.closed).toBe(false)
            goTo(`http://127.0.0.1:1/callback?code=good&state=${state}`)
            expect(await answer).toBe('A1')
            expect(form(tokenRequests()[0]).code).toBe('good')
        })

        it('refuses an answer without our state', async () => {
            const { win, answer } = await signIn()
            win.handlers['will-redirect']({}, 'http://127.0.0.1:1/callback?code=planted')
            expect(await answer).toMatch(/state/i)
            expect(tokenRequests()).toHaveLength(0)
        })

        it('happens in a session of its own', async () => {
            const { win, answer } = await signIn()
            expect(win.options.webPreferences).toMatchObject({ nodeIntegration: false, contextIsolation: true })
            expect(win.options.webPreferences.partition).toMatch(/^persist:./)
            win.close()
            expect(await answer).toBe('Authorization cancelled')
        })
    })
})
