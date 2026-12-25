import type { SSHProfileOptions } from './api/interfaces'

/** The login methods whose order can be set with Auto (Advanced → Authentication Order). */
export type AuthMethodName = 'publicKey'|'agent'|'password'|'keyboardInteractive'

/**
 * Until 2.1.41 every saved profile and open tab got this list, chosen or not:
 * it offered all keys of this computer before the password saved for the
 * connection. So it doesn't count as the user's choice.
 */
const OLD_DEFAULT = 'publicKey,agent,password,keyboardInteractive'

/**
 * The order Auto tries the methods in: the user's own, else what was set for
 * this connection first (its keys, its saved password), then the keys and the
 * agent of this computer, which the server may not know.
 */
export function authOrder (options: Partial<SSHProfileOptions>): AuthMethodName[] {
    const own = options.authOrder?.length ? options.authOrder : options.authMethodOrder
    if (own?.length && (own === options.authOrder || own.join() !== OLD_DEFAULT)) {
        return own as AuthMethodName[]
    }
    return options.privateKeys?.length
        ? ['publicKey', 'password', 'agent', 'keyboardInteractive']
        : ['password', 'publicKey', 'agent', 'keyboardInteractive']
}

/** Which entry of the order a method of the SSH session belongs to. */
const NAMES: Record<string, AuthMethodName|undefined> = {
    publickey: 'publicKey',
    agent: 'agent',
    'saved-password': 'password',
    'keyboard-interactive': 'keyboardInteractive',
}

/**
 * Whether the server refused what was sent, rather than taking it as the first
 * of two steps: then its list of what can follow no longer has that method.
 */
export function wasRefused (remainingMethods: string[], method: string): boolean {
    return !remainingMethods.length || remainingMethods.includes(method)
}

/** Sorts an SSH session's methods; ones of the same kind keep their order. */
export function sortAuthMethods<T extends { type: string }> (methods: T[], order: AuthMethodName[]): T[] {
    const rank = ({ type }: T): number => {
        if (type === 'none') {
            return -1
        }
        if (type === 'hostbased') {
            return order.length + 2
        }
        // Asking for a password comes after everything that needs no answer.
        const name = NAMES[type]
        const index = name ? order.indexOf(name) : -1
        return index >= 0 ? index : order.length + (type === 'prompt-password' ? 1 : 0)
    }
    return [...methods].sort((a, b) => rank(a) - rank(b))
}
