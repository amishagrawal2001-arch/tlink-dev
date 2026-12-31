import { addressOf, parseAddress } from '../src/api'

describe('addresses of VNC servers', () => {
    it.each([
        ['server-1.example.net', 'server-1.example.net', 5900, ''],
        ['server-1.example.net:1', 'server-1.example.net', 5901, ''],
        ['server-1.example.net:5902', 'server-1.example.net', 5902, ''],
        ['server-1.example.net::80', 'server-1.example.net', 80, ''],
        ['alice@192.0.2.7:0', '192.0.2.7', 5900, 'alice'],
        ['vnc://192.0.2.7:5905/', '192.0.2.7', 5905, ''],
        ['192.0.2.7//', '192.0.2.7', 5900, ''],
        ['a@b@192.0.2.7', '192.0.2.7', 5900, 'a@b'],
        ['2001:db8::1', '2001:db8::1', 5900, ''],
        ['::1', '::1', 5900, ''],
        ['[2001:db8::1]:2', '2001:db8::1', 5902, ''],
        ['[2001:db8::1]', '2001:db8::1', 5900, ''],
    ])('reads %s', (query, host, port, user) => {
        expect(parseAddress(query)).toEqual({ host, port, user })
    })

    it('writes them as people know them', () => {
        expect(addressOf({ host: '192.0.2.7', port: 5900 })).toBe('192.0.2.7')
        expect(addressOf({ host: '192.0.2.7', port: 5901 })).toBe('192.0.2.7:5901')
        expect(addressOf({ host: '2001:db8::1', port: 5901 })).toBe('[2001:db8::1]:5901')
    })
})
