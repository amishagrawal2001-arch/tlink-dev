import { isRightResponse, LoginAttempts, passwordProblem, vncResponse } from '../src/server/vncAuth'

describe('the VNC password', () => {
    it('answers a challenge as DES does with reversed key bits', () => {
        // DES key 0123456789abcdef, text "Now is t" gives 3fa40e8a984d4815
        const reversed = Buffer.from('0123456789abcdef', 'hex').map(x => parseInt(x.toString(2).padStart(8, '0').split('').reverse().join(''), 2))
        expect(vncResponse(Buffer.from(reversed).toString('latin1'), Buffer.from('4e6f7720697320744e6f772069732074', 'hex')).toString('hex')).toBe('3fa40e8a984d48153fa40e8a984d4815')
    })

    it('knows the right answer from a wrong one', () => {
        const challenge = Buffer.alloc(16, 7)
        expect(isRightResponse('secret12', challenge, vncResponse('secret12', challenge))).toBe(true)
        expect(isRightResponse('secret12', challenge, vncResponse('secret13', challenge))).toBe(false)
        expect(isRightResponse('secret12', challenge, Buffer.alloc(3))).toBe(false)
    })

    it.each([['abc', /at least 6/], ['abcdefghi', /first 8/], ['abc def', /no spaces/], ['pässwo', /without accents/], ['a1$Bc_', null]])('checks a new one: %s', (password, problem) => {
        problem ? expect(passwordProblem(password)).toMatch(problem) : expect(passwordProblem(password)).toBeNull()
    })
})

describe('wrong passwords', () => {
    it('make an address wait, longer each time, and nobody else', () => {
        let now = 0
        const attempts = new LoginAttempts(() => now)
        const waits: number[] = []
        for (let i = 0; i < 6; i++) {
            attempts.failed('192.0.2.7')
            waits.push(attempts.waitFor('192.0.2.7'))
        }
        expect(waits).toEqual([0, 0, 0, 15, 30, 60])
        expect(attempts.waitFor('192.0.2.8')).toBe(0)
        now = 61000
        expect(attempts.waitFor('192.0.2.7')).toBe(0)
        attempts.succeeded('192.0.2.7')
        attempts.failed('192.0.2.7')
        expect(attempts.waitFor('192.0.2.7')).toBe(0)
    })

    it('count together for the many addresses one computer has with IPv6', () => {
        const attempts = new LoginAttempts(() => 0)
        for (const address of ['2001:db8:0:7::1', '2001:db8:0:7:aaaa::2', '2001:db8:0:7:1:2:3:4', '2001:db8:0:7::9']) {
            attempts.failed(address)
        }
        expect(attempts.waitFor('2001:db8:0:7:ffff::1')).toBe(15)
        expect(attempts.waitFor('2001:db8:0:8::1')).toBe(0)
        for (let i = 0; i < 4; i++) {
            attempts.failed(`fe80::${i}%en0`)
        }
        expect(attempts.waitFor('fe80::1234%en0')).toBe(15)
        expect(attempts.waitFor('::1')).toBe(0)
    })
})
