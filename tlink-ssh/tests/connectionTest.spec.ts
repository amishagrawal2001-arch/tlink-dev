import { ConnectionTestResults } from '../src/connectionTest'
import type { SSHProfileOptions } from '../src/api/interfaces'

const options = (changes: Partial<SSHProfileOptions> = {}): SSHProfileOptions => ({ host: 'lab-spine-1', port: 22, user: 'admin', auth: null, input: {} as any, ...changes })
const failed = { success: false, message: 'Authentication rejected' }

describe('ConnectionTestResults', () => {
    test('a result is only shown for the method that was tested', () => {
        const results = new ConnectionTestResults()
        results.start(options({ auth: 'agent' }), true)(failed)
        expect(results.get(options({ auth: 'agent' }), true)).toMatchObject(failed)
        for (const auth of [null, undefined, 'password', 'publicKey', 'keyboardInteractive'] as const) {
            expect(results.get(options({ auth }), true)).toBeNull()
        }
    })

    test('each method keeps its own', () => {
        const results = new ConnectionTestResults()
        results.start(options({ auth: 'agent' }), true)(failed)
        results.start(options(), true)({ success: true, message: 'Connected' })
        expect(results.get(options({ auth: 'agent' }), true)?.success).toBe(false)
        expect(results.get(options(), true)?.success).toBe(true)
    })

    test('a result belongs to the method picked when the test started', () => {
        const results = new ConnectionTestResults()
        const form = options({ auth: 'agent' })
        const finish = results.start(form, true)
        form.auth = 'password'
        finish(failed)
        expect(results.get(form, true)).toBeNull()
        form.auth = 'agent'
        expect(results.get(form, true)).toMatchObject(failed)
    })

    test('it goes when the connection or the saved password changes, and when a new test starts', () => {
        const results = new ConnectionTestResults()
        results.start(options(), true)(failed)
        expect(results.get(options({ host: 'lab-spine-2' }), true)).toBeNull()
        expect(results.get(options({ user: 'root' }), true)).toBeNull()
        expect(results.get(options({ privateKeys: ['file://key'] }), true)).toBeNull()
        expect(results.get(options(), false)).toBeNull()
        expect(results.get(options(), true)).not.toBeNull()
        results.start(options(), true)
        expect(results.get(options(), true)).toBeNull()
    })
})
