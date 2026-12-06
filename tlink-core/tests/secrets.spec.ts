import { ENCRYPTED_SECRET_PREFIX, isEncryptedSecret, mapSecretPaths, openSecret, profileSecretOptionKeys, readableSecret, restoreProfileSecrets, sealSecret, SecretCipher, stripProfileSecrets } from '../src/secrets'

/** Reversible stand-in for safeStorage: base64 of the reversed text. */
const cipher: SecretCipher = {
    encrypt: plain => Buffer.from([...plain].reverse().join('')).toString('base64'),
    decrypt: data => [...Buffer.from(data, 'base64').toString()].reverse().join(''),
}
const unavailable: SecretCipher = { encrypt: () => null, decrypt: () => null }

describe('sealSecret / openSecret', () => {
    test('round trip', () => {
        const sealed = sealSecret(cipher, 'sk-ant-api03-secret')
        expect(sealed.startsWith(ENCRYPTED_SECRET_PREFIX)).toBe(true)
        expect(sealed).not.toContain('secret')
        expect(openSecret(cipher, sealed)).toBe('sk-ant-api03-secret')
    })

    test('empty and already-encrypted values pass through; nothing is encrypted twice', () => {
        expect(sealSecret(cipher, '')).toBe('')
        const sealed = sealSecret(cipher, 'k')
        expect(sealSecret(cipher, sealed)).toBe(sealed)
    })

    test('plain text stays plain where encryption is unavailable', () => {
        expect(sealSecret(unavailable, 'sk-plain')).toBe('sk-plain')
    })

    test('plain text from an older config opens as is (it gets encrypted on the next save)', () => {
        expect(openSecret(cipher, 'sk-legacy')).toBe('sk-legacy')
    })

    test('a value that cannot be decrypted is kept as stored, not blanked', () => {
        const sealed = sealSecret(cipher, 'sk-other-computer')
        expect(openSecret(unavailable, sealed)).toBe(sealed)
        // ...and saving it again writes the same ciphertext back.
        expect(sealSecret(cipher, openSecret(unavailable, sealed))).toBe(sealed)
    })
})

describe('readableSecret', () => {
    test('still-encrypted values count as missing', () => {
        expect(readableSecret(`${ENCRYPTED_SECRET_PREFIX}abc`)).toBe('')
        expect(readableSecret('sk-real')).toBe('sk-real')
        expect(readableSecret(undefined)).toBe('')
        expect(isEncryptedSecret(42)).toBe(false)
    })
})

describe('mapSecretPaths', () => {
    const config = () => ({
        chatgpt: {
            apiKey: 'legacy',
            model: 'not-a-secret',
            profiles: [{ id: 'a', apiKey: 'ka', model: 'm' }, { id: 'b', apiKey: '' }, { id: 'c' }],
            mcp: { servers: [{ headers: { Authorization: 'Bearer t' }, env: { TOKEN: 'e', PORT: '1' } }, { headers: {} }] },
        },
        other: { apiKey: 'untouched' },
    })
    const paths = ['chatgpt.apiKey', 'chatgpt.profiles.*.apiKey', 'chatgpt.mcp.servers.*.headers.*', 'chatgpt.mcp.servers.*.env.*', 'missing.path.*']

    test('changes exactly the listed paths', () => {
        const c = config()
        mapSecretPaths(c, paths, v => `<${v}>`)
        expect(c.chatgpt.apiKey).toBe('<legacy>')
        expect(c.chatgpt.model).toBe('not-a-secret')
        expect(c.chatgpt.profiles.map(p => p.apiKey)).toEqual(['<ka>', '<>', undefined])
        expect(c.chatgpt.mcp.servers[0]).toEqual({ headers: { Authorization: '<Bearer t>' }, env: { TOKEN: '<e>', PORT: '<1>' } })
        expect(c.other.apiKey).toBe('untouched')
    })

    test('seal then open restores the original config', () => {
        const c = config()
        mapSecretPaths(c, paths, v => sealSecret(cipher, v))
        expect(JSON.stringify(c)).not.toContain('Bearer t')
        mapSecretPaths(c, paths, v => openSecret(cipher, v))
        expect(c).toEqual(config())
    })

    test('tolerates missing or odd shapes', () => {
        expect(() => mapSecretPaths(null, paths, v => v)).not.toThrow()
        expect(() => mapSecretPaths({ chatgpt: { profiles: 'x' } }, paths, v => v)).not.toThrow()
    })
})

describe('profile secrets in saved tab state', () => {
    const keys = profileSecretOptionKeys([
        'profiles.*.options.password',
        'profiles.*.options.bearerToken',
        'profileDefaults.*.options.password',
        'chatgpt.profiles.*.apiKey',
    ])

    test('only profile option paths count', () => {
        expect(keys.sort()).toEqual(['bearerToken', 'password'])
    })

    const token = (): any => ({
        type: 'app:split-tab',
        children: [
            { type: 'app:ssh-tab', profile: { id: 'ssh-1', type: 'ssh', name: 'r1', options: { host: 'r1', user: 'u', password: 'pw1' } } },
            { type: 'app:split-tab', children: [
                { type: 'app:gnmi-tab', profile: { id: 'g-1', type: 'gnmi', options: { host: 'g', password: 'pw2' } } },
                { type: 'app:ssh-tab', profile: { type: 'ssh', options: { host: 'quick', password: 'pw3' } } },
            ] },
        ],
        savedState: 'terminal contents',
    })

    test('strip removes secrets from profiles at any depth and nothing else', () => {
        const t = token()
        stripProfileSecrets(t, keys)
        expect(JSON.stringify(t)).not.toMatch(/pw[123]/)
        expect(t.children[0].profile.options).toEqual({ host: 'r1', user: 'u' })
        expect(t.savedState).toBe('terminal contents')
    })

    test('restore puts them back from the stored profile with the same id', () => {
        const t = token()
        stripProfileSecrets(t, keys)
        const stored: Record<string, Record<string, unknown>> = { 'ssh-1': { password: 'pw1-stored' }, 'g-1': { password: 'pw2-stored' } }
        restoreProfileSecrets(t, keys, id => stored[id])
        expect(t.children[0].profile.options.password).toBe('pw1-stored')
        expect((t.children[1].children as any)[0].profile.options.password).toBe('pw2-stored')
        // No id: not stored, so it stays without (the connection asks).
        expect((t.children[1].children as any)[1].profile.options.password).toBeUndefined()
    })

    test('restore keeps a value the profile already has', () => {
        const t = token()
        restoreProfileSecrets(t, keys, () => ({ password: 'other' }))
        expect(t.children[0].profile.options.password).toBe('pw1')
    })

    test('no keys: nothing changes', () => {
        const t = token()
        stripProfileSecrets(t, [])
        expect(t.children[0].profile.options.password).toBe('pw1')
    })
})
