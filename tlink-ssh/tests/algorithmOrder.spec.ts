import { SSHAlgorithmType } from '../src/api/interfaces'
import { algorithmChoices, defaultAlgorithms, orderAlgorithms, preferKnownHostKeyTypes, selectedAlgorithms, STRICT_KEX_MARKERS } from '../src/algorithmOrder'

const ORDERED_TYPES = [SSHAlgorithmType.KEX, SSHAlgorithmType.HOSTKEY, SSHAlgorithmType.CIPHER, SSHAlgorithmType.HMAC]

describe('defaultAlgorithms', () => {
    test('the same algorithms as before, only reordered', () => {
        const before: Record<string, string[]> = {
            kex: ['mlkem768x25519-sha256', 'curve25519-sha256', 'curve25519-sha256@libssh.org', 'ecdh-sha2-nistp256', 'ecdh-sha2-nistp384', 'ecdh-sha2-nistp521', 'diffie-hellman-group-exchange-sha256', 'diffie-hellman-group16-sha512', 'diffie-hellman-group14-sha256', 'ext-info-c', 'ext-info-s', 'kex-strict-c-v00@openssh.com', 'kex-strict-s-v00@openssh.com'],
            serverHostKey: ['ssh-ed25519', 'ecdsa-sha2-nistp256', 'ecdsa-sha2-nistp521', 'rsa-sha2-256', 'rsa-sha2-512', 'ssh-rsa'],
            cipher: ['chacha20-poly1305@openssh.com', 'aes256-gcm@openssh.com', 'aes256-ctr', 'aes192-ctr', 'aes128-ctr'],
            hmac: ['hmac-sha2-512-etm@openssh.com', 'hmac-sha2-256-etm@openssh.com', 'hmac-sha2-512', 'hmac-sha2-256', 'hmac-sha1-etm@openssh.com', 'hmac-sha1'],
            compression: ['none'],
        }
        for (const type of Object.values(SSHAlgorithmType)) {
            expect([...defaultAlgorithms[type]].sort()).toEqual([...before[type]].sort())
        }
    })

    test('each list is already in order of preference', () => {
        for (const type of ORDERED_TYPES) {
            expect(orderAlgorithms(type, defaultAlgorithms[type])).toEqual(defaultAlgorithms[type])
        }
    })

    test('the strongest come first (what OpenSSH 10 negotiates)', () => {
        expect(defaultAlgorithms.kex[0]).toBe('mlkem768x25519-sha256')
        expect(defaultAlgorithms.cipher[0]).toBe('chacha20-poly1305@openssh.com')
        expect(defaultAlgorithms.hmac.slice(0, 2)).toEqual(['hmac-sha2-512-etm@openssh.com', 'hmac-sha2-256-etm@openssh.com'])
        expect(defaultAlgorithms.hmac.slice(-2)).toEqual(['hmac-sha1-etm@openssh.com', 'hmac-sha1'])
        expect(defaultAlgorithms.serverHostKey[0]).toBe('ssh-ed25519')
        expect(defaultAlgorithms.serverHostKey.slice(-1)).toEqual(['ssh-rsa'])
    })
})

describe('orderAlgorithms', () => {
    test('an alphabetically sorted list (as saved before) comes back strongest first', () => {
        const sorted = [...defaultAlgorithms.cipher].sort()
        expect(sorted[0]).toBe('aes128-ctr')
        expect(orderAlgorithms(SSHAlgorithmType.CIPHER, sorted)).toEqual(defaultAlgorithms.cipher)
    })

    test('algorithms outside the defaults land in their place; unknown names go last, in their order', () => {
        expect(orderAlgorithms(SSHAlgorithmType.CIPHER, ['zz-2', 'aes128-ctr', 'zz-1', 'aes128-gcm@openssh.com', 'aes256-gcm@openssh.com']))
            .toEqual(['aes256-gcm@openssh.com', 'aes128-gcm@openssh.com', 'aes128-ctr', 'zz-2', 'zz-1'])
    })

    test('duplicates are dropped; compression keeps the order given', () => {
        expect(orderAlgorithms(SSHAlgorithmType.HMAC, ['hmac-sha1', 'hmac-sha2-256', 'hmac-sha1'])).toEqual(['hmac-sha2-256', 'hmac-sha1'])
        expect(orderAlgorithms(SSHAlgorithmType.COMPRESSION, ['zlib', 'none'])).toEqual(['zlib', 'none'])
    })
})

describe('profile editor', () => {
    test('ticked algorithms are stored strongest first, whatever order they were ticked in', () => {
        expect(selectedAlgorithms(SSHAlgorithmType.HMAC, ['hmac-sha1', 'hmac-sha2-512-etm@openssh.com']))
            .toEqual(['hmac-sha2-512-etm@openssh.com', 'hmac-sha1'])
    })

    test('a ticked compression is used: "none", which every server accepts, goes last', () => {
        expect(selectedAlgorithms(SSHAlgorithmType.COMPRESSION, ['none', 'zlib@openssh.com', 'zlib'])).toEqual(['zlib@openssh.com', 'zlib', 'none'])
        expect(selectedAlgorithms(SSHAlgorithmType.COMPRESSION, ['zlib'])).toEqual(['zlib'])
        expect(selectedAlgorithms(SSHAlgorithmType.COMPRESSION, [])).toEqual(['none'])
    })

    test('strict kex is always kept, even when missing from what was ticked', () => {
        const ticked = defaultAlgorithms.kex.filter(name => !STRICT_KEX_MARKERS.includes(name)).reverse()
        expect(selectedAlgorithms(SSHAlgorithmType.KEX, ticked)).toEqual(defaultAlgorithms.kex)
    })

    test('strict kex is never offered as a checkbox', () => {
        const choices = algorithmChoices(SSHAlgorithmType.KEX, ['curve25519-sha256', 'kex-strict-c-v00@openssh.com', 'mlkem768x25519-sha256'])
        expect(choices).toEqual(['mlkem768x25519-sha256', 'curve25519-sha256'])
    })
})

describe('preferKnownHostKeyTypes', () => {
    const list = ['ssh-ed25519', 'ecdsa-sha2-nistp256', 'ecdsa-sha2-nistp521', 'rsa-sha2-512', 'rsa-sha2-256', 'ssh-rsa']

    test('no known types: the list is unchanged', () => {
        expect(preferKnownHostKeyTypes(list, [])).toEqual(list)
    })

    test('a known type moves first; the rest keep their order', () => {
        expect(preferKnownHostKeyTypes(list, ['ecdsa-sha2-nistp521']))
            .toEqual(['ecdsa-sha2-nistp521', 'ssh-ed25519', 'ecdsa-sha2-nistp256', 'rsa-sha2-512', 'rsa-sha2-256', 'ssh-rsa'])
    })

    test('RSA counts as one type whichever signature name was recorded', () => {
        const rsaFirst = ['rsa-sha2-512', 'rsa-sha2-256', 'ssh-rsa', 'ssh-ed25519', 'ecdsa-sha2-nistp256', 'ecdsa-sha2-nistp521']
        expect(preferKnownHostKeyTypes(list, ['ssh-rsa'])).toEqual(rsaFirst)
        expect(preferKnownHostKeyTypes(list, ['rsa-sha2-256'])).toEqual(rsaFirst)
    })

    test('several known types keep the preference order among themselves', () => {
        expect(preferKnownHostKeyTypes(list, ['ssh-rsa', 'ecdsa-sha2-nistp256']).slice(0, 4))
            .toEqual(['ecdsa-sha2-nistp256', 'rsa-sha2-512', 'rsa-sha2-256', 'ssh-rsa'])
    })
})
