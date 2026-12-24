import { FakeWindow, request, startServer, TestServer } from './fakes'

const header = (key: string, value: string) => ({ key, value, enabled: true })

for (const [name, extra] of [['main process', {}], ['Node', { tls: { rejectUnauthorized: false } }]] as const) {
    describe(`cookies and redirects (${name})`, () => {
        let server: TestServer
        let other: TestServer
        beforeAll(async () => {
            other = await startServer((_req, res) => res.end('other'))
            server = await startServer((req, res) => {
                const [path, to] = req.url.split('?to=')
                if (path === '/login') {
                    res.writeHead(302, { location: '/home', 'set-cookie': ['sid=abc; Path=/; Expires=Wed, 21 Oct 2065 07:28:00 GMT', 'lang=en'] })
                } else if (path === '/loop') {
                    res.writeHead(302, { location: '/loop' })
                } else if (/^\/\d+$/.test(path)) {
                    res.writeHead(Number(path.slice(1)), { location: to })
                }
                res.end(`cookie: ${req.headers.cookie ?? 'none'}`)
            })
        })
        afterAll(async () => {
            await server.close()
            await other.close()
        })
        const last = (from = server) => from.received[from.received.length - 1]

        it('keeps the cookies a sign-in sets on its redirect, and sends them from then on', async () => {
            const window = new FakeWindow()
            const answer = await window.http.execute(request({ url: `${server.url}/login`, ...extra }))
            expect(answer).toMatchObject({ status: 200, body: 'cookie: sid=abc; lang=en' })
            expect(window.cookies.cookies.map(c => [c.name, c.value])).toEqual([['sid', 'abc'], ['lang', 'en']])
            await window.http.execute(request({ url: `${server.url}/x`, headers: [header('cookie', 'mine=1')], ...extra }))
            expect(last().headers.cookie).toBe('mine=1; sid=abc; lang=en')
            await window.http.execute(request({ url: `${server.url}/x`, sendCookies: false, ...extra }))
            expect(last().headers.cookie).toBeUndefined()
        })

        it('leaves the jar alone when cookies are off', async () => {
            const window = new FakeWindow()
            const answer = await window.http.execute(request({ url: `${server.url}/login`, sendCookies: false, ...extra }))
            expect(answer.body).toBe('cookie: none')
            expect(window.cookies.cookies).toEqual([])
        })

        it('sends the body on only where a browser would', async () => {
            const { http } = new FakeWindow()
            for (const [status, method, then] of [
                [301, 'POST', 'GET'], [302, 'POST', 'GET'], [303, 'PUT', 'GET'], [302, 'PUT', 'PUT'], [307, 'POST', 'POST'], [308, 'POST', 'POST'],
            ] as const) {
                await http.execute(request({ url: `${server.url}/${status}?to=/end`, method, bodyType: 'json', body: '{"a":1}', ...extra }))
                const { url, method: got, body, headers } = last()
                expect([status, method, url, got, body.toString(), headers['content-type']]).toEqual(
                    [status, method, '/end', then, then === 'GET' ? '' : '{"a":1}', then === 'GET' ? undefined : 'application/json'])
            }
        })

        it('gives another site no sign-in', async () => {
            const window = new FakeWindow()
            const headers = [header('Cookie', 'mine=1'), header('X-Other', 'kept')]
            for (const auth of [{ type: 'bearer', token: 't' }, { type: 'apikey', apiKeyName: 'X-Key', apiKeyValue: 'k' }] as any[]) {
                const secret = auth.type === 'bearer' ? 'authorization' : 'x-key'
                await window.http.execute(request({ url: `${server.url}/302?to=${other.url}/end`, auth, headers, ...extra }))
                expect(last().headers[secret]).toBeTruthy()
                expect(last(other).headers).toMatchObject({ 'x-other': 'kept' })
                expect(last(other).headers[secret]).toBeUndefined()
                expect(last(other).headers.cookie).toBeUndefined()
                await window.http.execute(request({ url: `${server.url}/302?to=/end`, auth, headers, ...extra }))
                expect(last().headers[secret]).toBeTruthy()
            }
        })

        it('shows a redirect to an app, and stops one that goes round in circles', async () => {
            const { http } = new FakeWindow()
            expect(await http.execute(request({ url: `${server.url}/302?to=myapp://callback?code=1`, ...extra })))
                .toMatchObject({ status: 302, headers: { location: 'myapp://callback?code=1' } })
            expect(await http.execute(request({ url: `${server.url}/loop`, ...extra }))).toMatchObject({ status: 0, error: 'Stopped after 20 redirects' })
        })
    })
}
