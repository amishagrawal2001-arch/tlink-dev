import { createCipheriv, timingSafeEqual } from 'crypto'

/** VNC's own login uses no more than this many characters of a password. */
export const VNC_PASSWORD_MAX = 8
export const VNC_PASSWORD_MIN = 6

/** What a viewer that knows the password answers to `challenge`: DES, with the bits of each key byte the other way round. */
export function vncResponse (password: string, challenge: Buffer): Buffer {
    const key = Buffer.alloc(8)
    Buffer.from(password, 'latin1').copy(key, 0, 0, 8)
    for (let i = 0; i < 8; i++) {
        let reversed = 0
        for (let bit = 0; bit < 8; bit++) {
            reversed |= (key[i] >> bit & 1) << 7 - bit
        }
        key[i] = reversed
    }
    // Triple DES with one key three times is DES, which newer OpenSSL no longer offers by itself.
    const cipher = createCipheriv('des-ede3', Buffer.concat([key, key, key]), null)
    cipher.setAutoPadding(false)
    return Buffer.concat([cipher.update(challenge), cipher.final()])
}

export function isRightResponse (password: string, challenge: Buffer, response: Buffer): boolean {
    const right = vncResponse(password, challenge)
    return response.length === right.length && timingSafeEqual(response, right)
}

/** What is wrong with a new password, or null. */
export function passwordProblem (password: string): string | null {
    if (password.length < VNC_PASSWORD_MIN) {
        return `The password needs at least ${VNC_PASSWORD_MIN} characters.`
    }
    if (password.length > VNC_PASSWORD_MAX) {
        return `VNC uses only the first ${VNC_PASSWORD_MAX} characters of a password, so this one can't be longer.`
    }
    return /^[\x21-\x7e]+$/.test(password) ? null : 'The password can only have letters without accents, digits and signs, and no spaces.'
}

/** Whom an address counts for: with IPv6, one computer can use every address that starts with the same 64 bits. */
function owner (address: string): string {
    if (!address.includes(':')) {
        return address
    }
    const [start, end = ''] = address.split('%')[0].split('::')
    const groups = start.split(':').filter(Boolean)
    const after = end.split(':').filter(Boolean)
    const all = address.includes('::') ? [...groups, ...Array<string>(Math.max(0, 8 - groups.length - after.length)).fill('0'), ...after] : groups
    return all.slice(0, 4).join(':')
}

/**
 * Addresses that keep giving the wrong password have to wait, longer each
 * time: eight characters can otherwise be found by trying.
 */
export class LoginAttempts {
    private failures = new Map<string, { count: number, until: number }>()

    constructor (private now: () => number = Date.now) { }

    /** Seconds until this address may try again; 0 when it may now. */
    waitFor (address: string): number {
        const entry = this.failures.get(owner(address))
        return entry ? Math.max(0, Math.ceil((entry.until - this.now()) / 1000)) : 0
    }

    failed (address: string): void {
        const who = owner(address)
        const count = (this.failures.get(who)?.count ?? 0) + 1
        const seconds = count < 4 ? 0 : Math.min(3600, 15 * 2 ** (count - 4))
        this.failures.set(who, { count, until: this.now() + seconds * 1000 })
        if (this.failures.size > 1000) {
            this.failures.delete(this.failures.keys().next().value)
        }
    }

    succeeded (address: string): void {
        this.failures.delete(owner(address))
    }
}
