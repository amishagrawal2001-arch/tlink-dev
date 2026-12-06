import { winSCPSessionURL } from '../src/winscpUrl'

describe('winSCPSessionURL', () => {
    test('a plain profile', () => {
        expect(winSCPSessionURL({ host: 'server.example', port: 2222, user: 'deploy' }))
            .toBe('scp://deploy@server.example:2222/')
    })

    test('no password field: WinSCP asks for it', () => {
        const url = winSCPSessionURL({ host: 'h', user: 'u', tunnel: { host: 'jump', user: 'ju' } })
        expect(url).not.toMatch(/^scp:\/\/[^@]*:[^@]*@/)
        expect(url).not.toMatch(/passwordplain|passphraseplain/)
    })

    test('a crafted user or host cannot add raw WinSCP settings or another host', () => {
        const url = winSCPSessionURL({
            host: 'h;x-proxymethod=3',
            user: 'u;x-proxytelnetcommand=calc@evil:22/',
            tunnel: { host: 'j;x-tunnelportfwd=x', port: '22;x-a=b', user: 'ju@x' },
        })
        const userInfo = url.slice('scp://'.length, url.lastIndexOf('@'))
        // Only the settings this builder adds appear as ;x-… fields.
        expect(userInfo.split(';').slice(1).map(field => field.split('=')[0]))
            .toEqual(['x-tunnel', 'x-tunnelhostname', 'x-tunnelportnumber', 'x-tunnelusername'])
        expect(url.match(/@/g)).toHaveLength(1)
        expect(decodeURIComponent(userInfo.split(';')[0])).toBe('u;x-proxytelnetcommand=calc@evil:22/')
        expect(url.endsWith('@h%3Bx-proxymethod%3D3:22/')).toBe(true)
    })

    test('a jump host and its key file go in as tunnel settings', () => {
        expect(winSCPSessionURL({ host: 'h', user: 'u', tunnel: { host: 'jump', port: 2200, user: 'ju', privateKeyFile: 'C:\\Temp\\k y.ppk' } }))
            .toBe('scp://u;x-tunnel=1;x-tunnelhostname=jump;x-tunnelportnumber=2200;x-tunnelusername=ju;x-tunnelpublickeyfile=C%3A%5CTemp%5Ck%20y.ppk@h:22/')
    })

    test('IPv6 addresses go in brackets; the directory is encoded segment by segment', () => {
        expect(winSCPSessionURL({ host: 'fe80::1', user: 'u', path: '/srv/a b;x/c@d' }))
            .toBe('scp://u@[fe80::1]:22/srv/a%20b%3Bx/c%40d')
    })
})
