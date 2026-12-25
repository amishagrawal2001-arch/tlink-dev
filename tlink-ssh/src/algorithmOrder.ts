import { SSHAlgorithmType } from './api/interfaces'

/**
 * The client sends each algorithm list in order of preference and the server
 * takes the first entry it also supports, so the order decides what a
 * connection uses. Strongest first, as OpenSSH orders them. (The lists used
 * to be sorted alphabetically, which made aes128-ctr and hmac-sha1 win
 * against current OpenSSH servers.)
 *
 * This covers every algorithm the profile editor can offer, so whatever the
 * user ticks lands in the right place; names not listed go last, in the
 * order given. Kept free of russh so it can be unit-tested.
 */
const PREFERENCE: Record<SSHAlgorithmType, readonly string[]> = {
    [SSHAlgorithmType.KEX]: [
        'mlkem768x25519-sha256',
        'sntrup761x25519-sha512',
        'sntrup761x25519-sha512@openssh.com',
        'curve25519-sha256',
        'curve25519-sha256@libssh.org',
        'ecdh-sha2-nistp256',
        'ecdh-sha2-nistp384',
        'ecdh-sha2-nistp521',
        'diffie-hellman-group16-sha512',
        'diffie-hellman-group18-sha512',
        'diffie-hellman-group17-sha512',
        'diffie-hellman-group15-sha512',
        'diffie-hellman-group14-sha256',
        'diffie-hellman-group-exchange-sha256',
        'diffie-hellman-group14-sha1',
        'diffie-hellman-group-exchange-sha1',
        'diffie-hellman-group1-sha1',
        // Not key exchanges: markers for extension negotiation and strict kex.
        'ext-info-c',
        'ext-info-s',
        'kex-strict-c-v00@openssh.com',
        'kex-strict-s-v00@openssh.com',
    ],
    [SSHAlgorithmType.HOSTKEY]: [
        'ssh-ed25519',
        'ecdsa-sha2-nistp256',
        'ecdsa-sha2-nistp384',
        'ecdsa-sha2-nistp521',
        'sk-ssh-ed25519@openssh.com',
        'sk-ecdsa-sha2-nistp256@openssh.com',
        'rsa-sha2-512',
        'rsa-sha2-256',
        'ssh-rsa',
        'ssh-dss',
    ],
    [SSHAlgorithmType.CIPHER]: [
        'chacha20-poly1305@openssh.com',
        'aes256-gcm@openssh.com',
        'aes128-gcm@openssh.com',
        'aes256-ctr',
        'aes192-ctr',
        'aes128-ctr',
        'aes256-cbc',
        'aes192-cbc',
        'aes128-cbc',
    ],
    [SSHAlgorithmType.HMAC]: [
        'hmac-sha2-512-etm@openssh.com',
        'hmac-sha2-256-etm@openssh.com',
        'hmac-sha2-512',
        'hmac-sha2-256',
        'hmac-sha1-etm@openssh.com',
        'hmac-sha1',
    ],
    // The user's order is kept (see orderAlgorithms).
    [SSHAlgorithmType.COMPRESSION]: [],
}

/** Profile defaults, each list in order of preference (see PREFERENCE). */
export const defaultAlgorithms: Record<SSHAlgorithmType, string[]> = {
    [SSHAlgorithmType.KEX]: [
        'mlkem768x25519-sha256',
        'curve25519-sha256',
        'curve25519-sha256@libssh.org',
        'ecdh-sha2-nistp256',
        'ecdh-sha2-nistp384',
        'ecdh-sha2-nistp521',
        'diffie-hellman-group16-sha512',
        'diffie-hellman-group14-sha256',
        'diffie-hellman-group-exchange-sha256',
        'ext-info-c',
        'ext-info-s',
        'kex-strict-c-v00@openssh.com',
        'kex-strict-s-v00@openssh.com',
    ],
    [SSHAlgorithmType.HOSTKEY]: [
        'ssh-ed25519',
        'ecdsa-sha2-nistp256',
        'ecdsa-sha2-nistp521',
        'rsa-sha2-512',
        'rsa-sha2-256',
        'ssh-rsa',
    ],
    [SSHAlgorithmType.CIPHER]: [
        'chacha20-poly1305@openssh.com',
        'aes256-gcm@openssh.com',
        'aes256-ctr',
        'aes192-ctr',
        'aes128-ctr',
    ],
    [SSHAlgorithmType.HMAC]: [
        'hmac-sha2-512-etm@openssh.com',
        'hmac-sha2-256-etm@openssh.com',
        'hmac-sha2-512',
        'hmac-sha2-256',
        'hmac-sha1-etm@openssh.com',
        'hmac-sha1',
    ],
    [SSHAlgorithmType.COMPRESSION]: [
        'none',
    ],
}

/**
 * The strict-kex markers (Terrapin mitigation). Always sent, and not offered
 * as checkboxes: unticking them would turn the mitigation off.
 */
export const STRICT_KEX_MARKERS: readonly string[] = [
    'kex-strict-c-v00@openssh.com',
    'kex-strict-s-v00@openssh.com',
]

/** `list` without duplicates, in order of preference; compression lists as given. */
export function orderAlgorithms (type: SSHAlgorithmType, list: readonly string[]): string[] {
    const unique = [...new Set(list)]
    const preference = PREFERENCE[type]
    if (!preference.length) {
        return unique
    }
    const rank = (name: string) => {
        const index = preference.indexOf(name)
        return index < 0 ? preference.length : index
    }
    return unique
        .map((name, position) => ({ name, position }))
        .sort((a, b) => rank(a.name) - rank(b.name) || a.position - b.position)
        .map(entry => entry.name)
}

/** What the profile editor stores for the ticked algorithms of one type. */
export function selectedAlgorithms (type: SSHAlgorithmType, ticked: readonly string[]): string[] {
    if (type === SSHAlgorithmType.COMPRESSION) {
        // Every server accepts "none": listed first, a ticked one was never used.
        const compressed = ticked.filter(name => name !== 'none')
        return ticked.includes('none') || !compressed.length ? [...compressed, 'none'] : compressed
    }
    return orderAlgorithms(type, type === SSHAlgorithmType.KEX ? [...ticked, ...STRICT_KEX_MARKERS] : ticked)
}

/** The checkboxes the profile editor shows for `supported`, in order of preference. */
export function algorithmChoices (type: SSHAlgorithmType, supported: readonly string[]): string[] {
    return orderAlgorithms(type, supported).filter(name => !STRICT_KEX_MARKERS.includes(name))
}

/** ssh-rsa and rsa-sha2-* are one key type (an RSA key) signed different ways. */
function keyFamily (algorithm: string): string {
    return algorithm === 'ssh-rsa' || algorithm.startsWith('rsa-sha2-') ? 'rsa' : algorithm
}

/**
 * Host key algorithms with the types already known for this host first (as
 * OpenSSH does), so the server shows the key that was verified before
 * instead of another type that hasn't been, which would ask again.
 */
export function preferKnownHostKeyTypes (list: readonly string[], knownTypes: readonly string[]): string[] {
    const known = new Set(knownTypes.map(keyFamily))
    return [
        ...list.filter(name => known.has(keyFamily(name))),
        ...list.filter(name => !known.has(keyFamily(name))),
    ]
}
