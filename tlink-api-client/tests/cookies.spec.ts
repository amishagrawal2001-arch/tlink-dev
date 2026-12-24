import { FakeWindow } from './fakes'

describe('the cookie jar', () => {
    const jar = (host: string, setCookie: string) => {
        const { cookies } = new FakeWindow()
        cookies.received(new URL(`https://${host}/`), [setCookie])
        return cookies
    }

    it('refuses a cookie for another site', () => {
        for (const [host, domain] of [
            ['evil.test', 'bank.test'], ['evil.test', '.bank.test'], ['evil.test', 'api.evil.test'], ['notbank.test', 'bank.test'],
            ['evil.com', 'com'], ['10.0.0.1', '0.0.1'], ['10.0.0.1', '10.0.0.2'],
        ]) {
            expect([host, domain, jar(host, `sid=1; Domain=${domain}`).cookies]).toEqual([host, domain, []])
        }
    })

    it('takes a cookie for the host or a parent of it', () => {
        for (const [host, domain] of [
            ['api.bank.test', 'bank.test'], ['api.bank.test', '.Bank.test'], ['api.bank.test:8443', 'bank.test'],
            ['bank.test', 'bank.test'], ['localhost:3000', 'localhost'], ['10.0.0.1:8080', '10.0.0.1'],
        ]) {
            const cookies = jar(host, `sid=1; Domain=${domain}; Path=/`)
            expect([host, domain, cookies.headerFor(new URL(`https://${host}/`))]).toEqual([host, domain, 'sid=1'])
        }
        const own = jar('api.bank.test:8443', 'sid=1')
        expect(own.headerFor(new URL('https://api.bank.test:8443/x'))).toBe('sid=1')
        expect(own.headerFor(new URL('https://bank.test/'))).toBeNull()
    })
    it('sends a Secure cookie only over HTTPS, or to this computer', () => {
        const cookies = jar('bank.test', 'sid=1; Secure')
        expect(cookies.headerFor(new URL('https://bank.test/'))).toBe('sid=1')
        expect(cookies.headerFor(new URL('http://bank.test/'))).toBeNull()
        expect(jar('localhost:3000', 'sid=1; Secure').headerFor(new URL('http://localhost:3000/'))).toBe('sid=1')
    })

    it('drops a cookie the server takes back', () => {
        for (const end of ['Max-Age=0', 'Expires=Thu, 01 Jan 1970 00:00:00 GMT', 'expires=Thu, 01-Jan-1970 00:00:00 GMT; Path=/']) {
            const cookies = jar('bank.test', 'sid=1')
            cookies.received(new URL('https://bank.test/logout'), [`sid=; ${end}`])
            expect([end, cookies.cookies]).toEqual([end, []])
        }
        expect(jar('bank.test', 'sid=1; Max-Age=60; Expires=Thu, 01 Jan 1970 00:00:00 GMT').cookies).toHaveLength(1)
    })

    it('saves nothing when a server sends the same cookie again', () => {
        const window = new FakeWindow()
        window.cookies.received(new URL('https://bank.test/'), ['sid=1'])
        const saves = window.config.saves
        window.cookies.received(new URL('https://bank.test/'), ['sid=1'])
        expect(window.config.saves).toBe(saves)
        window.cookies.received(new URL('https://bank.test/'), ['sid=2'])
        expect(window.config.saves).toBe(saves + 1)
    })
})
