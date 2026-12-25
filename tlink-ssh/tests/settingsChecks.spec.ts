import { forwardProblem, isLoopbackAddress, jumpHostChoices, JumpHostCandidate, knownHostFingerprint } from '../src/settingsChecks'

describe('jumpHostChoices', () => {
    const profile = (id: string, jumpHost?: string, type = 'ssh'): JumpHostCandidate => ({ id, type, options: { jumpHost } })
    const ids = (list: JumpHostCandidate[]) => list.map(p => p.id)

    test('the profile being edited is left out by id (the editor works on a copy)', () => {
        const stored = [profile('a'), profile('b')]
        expect(ids(jumpHostChoices(stored, 'a'))).toEqual(['b'])
    })

    test('profiles whose jump chain leads back here are left out', () => {
        // c → b → a: a can't use b or c; d is fine.
        const stored = [profile('a'), profile('b', 'a'), profile('c', 'b'), profile('d')]
        expect(ids(jumpHostChoices(stored, 'a'))).toEqual(['d'])
    })

    test('a chain that loops on its own is left out; a missing jump host ends the chain', () => {
        const stored = [profile('a'), profile('x', 'y'), profile('y', 'x'), profile('z', 'deleted')]
        expect(ids(jumpHostChoices(stored, 'a'))).toEqual(['z'])
    })

    test('only SSH profiles; a new profile (no id yet) can use any of them', () => {
        const stored = [profile('a'), profile('t', undefined, 'telnet')]
        expect(ids(jumpHostChoices(stored, undefined))).toEqual(['a'])
    })
})

describe('isLoopbackAddress', () => {
    test.each(['127.0.0.1', 'localhost', 'LOCALHOST ', '::1', '[::1]', '127.0.0.2', '::ffff:127.0.0.1'])('%s stays on this computer', host => {
        expect(isLoopbackAddress(host)).toBe(true)
    })

    test.each(['0.0.0.0', '::', '', '192.168.1.10', 'myhost', '127.0.0.1.evil'])('"%s" is reachable from the network', host => {
        expect(isLoopbackAddress(host)).toBe(false)
    })

    test('no address binds every interface', () => {
        expect(isLoopbackAddress(undefined)).toBe(false)
    })
})

test('knownHostFingerprint shows the digest as OpenSSH does', () => {
    expect(knownHostFingerprint('n9nGFnEjQ+V0j2Ky7eOTm0P2ZQGkJ7gBbbe0j4OvHeA=')).toBe('SHA256:n9nGFnEjQ+V0j2Ky7eOTm0P2ZQGkJ7gBbbe0j4OvHeA')
})

test('forwardProblem', () => {
    const forward = (changes = {}) => ({ type: 'Local', port: 8000, targetAddress: '127.0.0.1', targetPort: 80, ...changes })
    expect(forwardProblem(forward())).toBeNull()
    expect(forwardProblem(forward({ port: 70000 }))).toMatch(/1 to 65535/)
    expect(forwardProblem(forward({ targetPort: null }))).toMatch(/1 to 65535/)
    expect(forwardProblem(forward({ targetAddress: ' ' }))).toMatch(/address/)
    expect(forwardProblem(forward({ type: 'Dynamic', targetAddress: '', targetPort: null }))).toBeNull()
})
