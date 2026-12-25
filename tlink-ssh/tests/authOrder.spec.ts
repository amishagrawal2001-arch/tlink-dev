import { authOrder, sortAuthMethods, wasRefused } from '../src/authOrder'

const OLD_DEFAULT = ['publicKey', 'agent', 'password', 'keyboardInteractive']

describe('authOrder', () => {
    test('the password saved for a connection comes before the keys of this computer', () => {
        expect(authOrder({})).toEqual(['password', 'publicKey', 'agent', 'keyboardInteractive'])
    })

    test('a key added to the connection comes first', () => {
        expect(authOrder({ privateKeys: ['file://key'] })).toEqual(['publicKey', 'password', 'agent', 'keyboardInteractive'])
    })

    test('the old default, stored in every saved profile and open tab, is not a choice', () => {
        expect(authOrder({ authMethodOrder: OLD_DEFAULT })[0]).toBe('password')
    })

    test('an order set by the user is kept, also from before', () => {
        const own = ['agent', 'publicKey', 'password', 'keyboardInteractive']
        expect(authOrder({ authMethodOrder: own })).toEqual(own)
        expect(authOrder({ authOrder: own, authMethodOrder: OLD_DEFAULT, privateKeys: ['file://key'] })).toEqual(own)
    })

    test('the old default can be chosen', () => {
        expect(authOrder({ authOrder: OLD_DEFAULT })).toEqual(OLD_DEFAULT)
    })
})

describe('sortAuthMethods', () => {
    const methods = [
        { type: 'none' }, { type: 'publickey', name: 'a' }, { type: 'publickey', name: 'b' }, { type: 'agent' },
        { type: 'keyboard-interactive', name: 'saved' }, { type: 'keyboard-interactive', name: 'ask' },
        { type: 'prompt-password' }, { type: 'hostbased' }, { type: 'saved-password' },
    ]
    const sorted = (order: ReturnType<typeof authOrder>) => sortAuthMethods<{ type: string, name?: string }>(methods, order).map(m => m.name ?? m.type)

    test('follows the order, and asks for a password after everything that needs no answer', () => {
        expect(sorted(authOrder({}))).toEqual(['none', 'saved-password', 'a', 'b', 'agent', 'saved', 'ask', 'prompt-password', 'hostbased'])
        expect(sorted(authOrder({ privateKeys: ['k'] }))).toEqual(['none', 'a', 'b', 'saved-password', 'agent', 'saved', 'ask', 'prompt-password', 'hostbased'])
    })

    test('a method missing from the order comes after the ones in it', () => {
        expect(sorted(['agent', 'publicKey'])).toEqual(['none', 'agent', 'a', 'b', 'saved', 'ask', 'saved-password', 'prompt-password', 'hostbased'])
    })
})

describe('wasRefused', () => {
    test('a password taken as the first of two steps was not refused', () => {
        expect(wasRefused(['publickey', 'password', 'keyboard-interactive'], 'password')).toBe(true)
        expect(wasRefused([], 'password')).toBe(true)
        expect(wasRefused(['keyboard-interactive'], 'password')).toBe(false)
    })
})
