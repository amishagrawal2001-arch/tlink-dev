import { createHash } from 'crypto'
import { checkHostKey, formatFingerprint, formatHostPort } from '../src/services/hostKeyCheck'

const selector = { host: 'example.org', port: 22, type: 'ssh-ed25519' }

describe('checkHostKey', () => {
    it('reports a brand-new host when nothing is remembered for host:port', () => {
        const other = { host: 'other.org', port: 22, type: 'ssh-ed25519', digest: 'a' }
        const otherPort = { host: 'example.org', port: 2222, type: 'ssh-rsa', digest: 'b' }
        expect(checkHostKey(selector, 'x', [other, otherPort])).toEqual({ status: 'new', remembered: [] })
    })

    it('accepts the remembered key of the same type', () => {
        const known = { ...selector, digest: 'x' }
        expect(checkHostKey(selector, 'x', [known]).status).toBe('known')
    })

    it('flags a different key of the same type as changed', () => {
        const known = { ...selector, digest: 'old' }
        expect(checkHostKey(selector, 'new', [known])).toEqual({ status: 'changed', remembered: [known] })
    })

    it('flags a key of another type as changed when only other types are remembered', () => {
        const rsa = { ...selector, type: 'ssh-rsa', digest: 'r' }
        const ecdsa = { ...selector, type: 'ecdsa-sha2-nistp256', digest: 'e' }
        const elsewhere = { ...selector, host: 'other.org', digest: 'z' }
        expect(checkHostKey(selector, 'x', [rsa, elsewhere, ecdsa])).toEqual({ status: 'typeChanged', remembered: [rsa, ecdsa] })
    })

    it('compares with the same-type key even when other types are remembered too', () => {
        const rsa = { ...selector, type: 'ssh-rsa', digest: 'r' }
        const ed = { ...selector, digest: 'x' }
        expect(checkHostKey(selector, 'x', [rsa, ed]).status).toBe('known')
        expect(checkHostKey(selector, 'y', [rsa, ed])).toEqual({ status: 'changed', remembered: [ed] })
    })
})

describe('formatFingerprint', () => {
    it('matches the OpenSSH SHA256 format (base64 without padding)', () => {
        const keyBytes = Buffer.from('not a real key, just bytes')
        const digest = createHash('sha256').update(keyBytes).digest('base64')
        expect(digest.endsWith('=')).toBe(true)
        const fingerprint = formatFingerprint(digest)
        expect(fingerprint).toBe('SHA256:' + digest.slice(0, -1))
        expect(fingerprint).not.toContain('=')
    })
})

describe('formatHostPort', () => {
    it('joins host and port, bracketing IPv6 literals', () => {
        expect(formatHostPort('example.org', 22)).toBe('example.org:22')
        expect(formatHostPort('::1', 2222)).toBe('[::1]:2222')
    })
})
