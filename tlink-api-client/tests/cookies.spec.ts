import { FakeWindow } from './fakes'

describe('the cookie jar', () => {
    const jar = (host: string, setCookie: string) => {
        const { cookies } = new FakeWindow()
        cookies.ingestSetCookie(host, setCookie)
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
            expect([host, domain, cookies.buildCookieHeader(host)]).toEqual([host, domain, 'sid=1'])
        }
        const own = jar('api.bank.test:8443', 'sid=1')
        expect(own.buildCookieHeader('api.bank.test:8443')).toBe('sid=1')
        expect(own.buildCookieHeader('bank.test')).toBeNull()
    })
})
