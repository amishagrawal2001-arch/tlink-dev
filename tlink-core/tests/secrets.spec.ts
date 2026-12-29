import { ENCRYPTED_SECRET_PREFIX, isEncryptedSecret, keychainRefused, mapSecretPaths, mapSecretPathsUnfiltered, openSecret, profileSecretOptionKeys, readableSecret, restoreProfileSecrets, sealSecret, SecretCipher, stripProfileSecrets, stripSavedTabSecrets, withoutProfileSecrets } from '../src/secrets'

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

describe('keychainRefused', () => {
    test('only when saved values are unreadable and nothing can be encrypted either', () => {
        expect(keychainRefused(unavailable, 3)).toBe(true)
        // Encrypted on another computer: the keychain here works.
        expect(keychainRefused(cipher, 3)).toBe(false)
        // Nothing saved, or a Linux session without a keyring.
        expect(keychainRefused(unavailable, 0)).toBe(false)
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

    describe('filtered wildcards', () => {
        const store = () => ({
            variables: [{ key: 'token', value: 't1', secret: true }, { key: 'baseUrl', value: 'u1', secret: false }, { key: 'x', value: 'x1' }],
            headers: [{ key: ' Authorization ', value: 'Bearer h' }, { key: 'COOKIE', value: 'sid=1' }, { key: 'Accept', value: 'json' }, { value: 'no key' }],
            profiles: [{ type: 'api-client', options: { token: 'p1' } }, { type: 'ssh', options: { token: 'p2' } }],
        })
        const filtered = ['variables.*[secret].value', 'headers.*[key=authorization|Cookie].value', 'profiles.*[type=api-client].options.token']

        test('take only the elements that match', () => {
            const s = store()
            mapSecretPaths(s, filtered, v => `<${v}>`)
            expect(s.variables.map(v => v.value)).toEqual(['<t1>', 'u1', 'x1'])
            expect(s.headers.map(h => h.value)).toEqual(['<Bearer h>', '<sid=1>', 'json', 'no key'])
            expect(s.profiles.map(p => p.options.token)).toEqual(['<p1>', 'p2'])
        })

        test('the unfiltered form takes every element (opening still works after an element stops matching)', () => {
            const s = store()
            mapSecretPaths(s, filtered, v => sealSecret(cipher, v))
            s.variables[0].secret = false
            s.headers[0].key = 'X-Renamed'
            mapSecretPathsUnfiltered(s, filtered, v => openSecret(cipher, v))
            expect(s.variables[0].value).toBe('t1')
            expect(s.headers[0].value).toBe('Bearer h')
            expect(JSON.stringify(s)).not.toContain(ENCRYPTED_SECRET_PREFIX)
        })
    })
})

describe('login scripts', () => {
    test('what a script sends is encrypted, what it waits for is not', () => {
        const store = { profiles: [{ type: 'ssh', options: { scripts: [{ expect: 'Password:', send: 'enable-secret' }, { expect: '#', send: '' }] } }] }
        mapSecretPaths(store, ['profiles.*.options.scripts.*.send'], v => sealSecret(cipher, v))
        const [first, second] = store.profiles[0].options.scripts
        expect(first.expect).toBe('Password:')
        expect(isEncryptedSecret(first.send)).toBe(true)
        expect(second.send).toBe('')
        mapSecretPathsUnfiltered(store, ['profiles.*.options.scripts.*.send'], v => openSecret(cipher, v))
        expect(first.send).toBe('enable-secret')
    })
})

describe('profile secrets in saved tab state', () => {
    const keys = profileSecretOptionKeys([
        'profiles.*.options.password',
        'profiles.*.options.bearerToken',
        'profiles.*.options.scripts.*.send',
        'profileDefaults.*.options.password',
        'profileDefaults.*.options.scripts.*.send',
        'chatgpt.profiles.*.apiKey',
        'profiles.*[type=api-client].options.auth.token',
    ])

    test('only profile option paths count; a secret inside an option takes that option', () => {
        expect(keys.sort()).toEqual(['bearerToken', 'password', 'scripts'])
    })

    test('paths that only take some profiles do not count', () => {
        expect(profileSecretOptionKeys(['profiles.*[type=api-client].options.auth.token', 'profiles.*[type=api-client].options.headers.*[key=authorization].value'])).toEqual([])
    })

    const token = (): any => ({
        type: 'app:split-tab',
        children: [
            { type: 'app:ssh-tab', profile: { id: 'ssh-1', type: 'ssh', name: 'r1', options: { host: 'r1', user: 'u', password: 'pw1', scripts: [{ expect: 'Password:', send: 'pw4' }] } } },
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
        expect(JSON.stringify(t)).not.toMatch(/pw[1234]/)
        expect(t.children[0].profile.options).toEqual({ host: 'r1', user: 'u' })
        expect(t.savedState).toBe('terminal contents')
    })

    /** Options as a new tab has them (ConfigProxy): own properties that can't be deleted, over the stored values. */
    class LiveOptions {
        constructor (stored: Record<string, unknown>) {
            for (const key of Object.keys(stored)) {
                Object.defineProperty(this, key, { enumerable: true, configurable: false, get: () => stored[key], set: value => { stored[key] = value } })
            }
        }
    }

    test('the state of a new tab is copied without them, and the tab keeps its own', () => {
        const stored = { host: 'r1', password: 'pw1', scripts: [{ send: 'pw4' }] }
        const live = { type: 'app:ssh-tab', profile: { id: 'ssh-1', type: 'ssh', options: new LiveOptions(stored) } }
        expect(withoutProfileSecrets(live, keys)).toEqual({ type: 'app:ssh-tab', profile: { id: 'ssh-1', type: 'ssh', options: { host: 'r1' } } })
        expect(withoutProfileSecrets([live], keys)[0].profile.options).toEqual({ host: 'r1' })
        expect(stored).toEqual({ host: 'r1', password: 'pw1', scripts: [{ send: 'pw4' }] })
        expect(() => stripProfileSecrets(live, keys)).toThrow('Cannot remove the secret option')
    })

    test('a config keeps its profiles\' secrets, but none in workspaces and split layouts', () => {
        const config = {
            profiles: [
                { id: 'ssh-1', type: 'ssh', options: { host: 'r1', password: 'sealed' } },
                { id: 'l-1', type: 'split-layout', options: { recoveryToken: token() } },
                null,
            ],
            workspaces: [{ name: 'w', tabs: [token()] }],
        }
        stripSavedTabSecrets(config, keys)
        expect(JSON.stringify(config)).not.toMatch(/pw[1234]/)
        expect(config.profiles[0]!.options).toEqual({ host: 'r1', password: 'sealed' })
        for (const other of [{}, { workspaces: null, profiles: 'x' }]) {
            expect(() => stripSavedTabSecrets(other, keys)).not.toThrow()
        }
    })

    test('restore puts them back from the stored profile with the same id', () => {
        const t = token()
        stripProfileSecrets(t, keys)
        const stored: Record<string, Record<string, unknown>> = { 'ssh-1': { password: 'pw1-stored', scripts: [{ expect: 'Password:', send: 'pw4-stored' }] }, 'g-1': { password: 'pw2-stored' } }
        restoreProfileSecrets(t, keys, id => stored[id])
        expect(t.children[0].profile.options.password).toBe('pw1-stored')
        expect(t.children[0].profile.options.scripts).toEqual([{ expect: 'Password:', send: 'pw4-stored' }])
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
