/**
 * API keys and tokens in config files are stored encrypted for this computer
 * (Electron safeStorage: the OS keychain holds the app's key). A stored
 * secret looks like `tlink-safe:v1:<base64>`; anything else is plain text,
 * which is how every value starts out and how they stay where encryption
 * isn't available (the web app, a Linux session without a keyring).
 *
 * A value that can't be decrypted here (it was encrypted on another
 * computer, restored from a backup, or the keychain refused) is kept exactly
 * as stored, never blanked: saving writes it back unchanged, so a denied
 * keychain prompt can't lose a key. Code that uses a secret treats such a
 * value as missing (`readableSecret`), and the user enters it again.
 */
export const ENCRYPTED_SECRET_PREFIX = 'tlink-safe:v1:'

/** Encrypts or decrypts raw values (base64 ciphertext); null when it can't. */
export interface SecretCipher {
    encrypt: (plain: string) => string | null
    decrypt: (data: string) => string | null
}

// Not a type guard: a plain-text value is a string too, so `false` mustn't
// narrow the value to "not a string".
export function isEncryptedSecret (value: unknown): boolean {
    return typeof value === 'string' && value.startsWith(ENCRYPTED_SECRET_PREFIX)
}

/** The value to use, or '' for one that is still encrypted (couldn't be read on this computer). */
export function readableSecret (value: string | null | undefined): string {
    return !value || isEncryptedSecret(value) ? '' : value
}

/** For storage: encrypted when possible. Empty and already-encrypted values pass through. */
export function sealSecret (cipher: SecretCipher, value: string): string {
    if (!value || isEncryptedSecret(value)) {
        return value
    }
    const data = cipher.encrypt(value)
    return data ? `${ENCRYPTED_SECRET_PREFIX}${data}` : value
}

/** From storage: decrypted when possible; plain text as is; unreadable ciphertext kept as is. */
export function openSecret (cipher: SecretCipher, value: string): string {
    if (!isEncryptedSecret(value)) {
        return value
    }
    const plain = cipher.decrypt(value.slice(ENCRYPTED_SECRET_PREFIX.length))
    return plain ?? value
}

/**
 * Whether the OS keychain refused the app, given how many stored values
 * stayed encrypted: then nothing can be encrypted either. Values from another
 * computer stay encrypted too, but there the keychain works.
 */
export function keychainRefused (cipher: SecretCipher, unreadable: number): boolean {
    return unreadable > 0 && cipher.encrypt('probe') === null
}

/** A wildcard that only takes some elements: `*[field]` or `*[field=a|b]`. */
interface WildcardFilter {
    field: string
    /** null: `field` must be `true`. */
    alternatives: string[] | null
}

function parseFilter (key: string): WildcardFilter | null {
    if (!key.startsWith('*[') || !key.endsWith(']')) {
        return null
    }
    const inner = key.slice(2, -1)
    const equals = inner.indexOf('=')
    return equals < 0
        ? { field: inner, alternatives: null }
        : { field: inner.slice(0, equals), alternatives: inner.slice(equals + 1).toLowerCase().split('|') }
}

function passesFilter (child: unknown, filter: WildcardFilter): boolean {
    const value = child && typeof child === 'object' ? (child as Record<string, unknown>)[filter.field] : undefined
    if (!filter.alternatives) {
        return value === true
    }
    return typeof value === 'string' && filter.alternatives.includes(value.trim().toLowerCase())
}

interface Visit {
    fn: (value: string) => string
    ignoreFilters: boolean
}

function visit (node: unknown, keys: string[], how: Visit): void {
    if (!node || typeof node !== 'object' || !keys.length) {
        return
    }
    const [key, ...rest] = keys
    const container = node as Record<string, unknown>
    const filter = parseFilter(key)
    const names = key === '*' || filter ? Object.keys(container) : [key]
    for (const name of names) {
        if (!Object.prototype.hasOwnProperty.call(container, name)) {
            continue
        }
        const child = container[name]
        if (filter && !how.ignoreFilters && !passesFilter(child, filter)) {
            continue
        }
        if (rest.length) {
            visit(child, rest, how)
        } else if (typeof child === 'string') {
            container[name] = how.fn(child)
        }
    }
}

/**
 * Replaces, in place, every string found at one of `paths` with `fn(value)`.
 * A path is dot-separated keys; `*` stands for every element of an array or
 * every key of an object: `chatgpt.profiles.*.apiKey`,
 * `chatgpt.mcp.servers.*.headers.*`. Missing parts and non-strings are skipped.
 *
 * A wildcard can take only some elements: `*[secret]` those whose `secret`
 * is `true`, `*[key=authorization|cookie]` those whose `key` is one of the
 * names (ignoring case and surrounding spaces; names can't contain dots).
 */
export function mapSecretPaths (root: unknown, paths: readonly string[], fn: (value: string) => string): void {
    for (const path of paths) {
        visit(root, path.split('.'), { fn, ignoreFilters: false })
    }
}

/**
 * `mapSecretPaths` with every filtered wildcard taken as a plain `*`. For
 * opening secrets: a value stays readable after its element stops matching
 * (a variable no longer marked secret, a renamed header).
 */
export function mapSecretPathsUnfiltered (root: unknown, paths: readonly string[], fn: (value: string) => string): void {
    for (const path of paths) {
        visit(root, path.split('.'), { fn, ignoreFilters: true })
    }
}

/**
 * The profile option names among `paths`: `profiles.*.options.password` →
 * `password`. These are what tab recovery leaves out of saved tab state. A
 * secret inside an option takes the whole option out:
 * `profiles.*.options.scripts.*.send` → `scripts`. Paths that only take some
 * profiles (`profiles.*[type=…]`) aren't profile secrets in this sense.
 */
export function profileSecretOptionKeys (paths: readonly string[]): string[] {
    const keys = new Set<string>()
    for (const path of paths) {
        const match = /^profiles\.\*\.options\.([^.*[\]]+)(?:\.|$)/.exec(path)
        if (match) {
            keys.add(match[1])
        }
    }
    return [...keys]
}

interface ProfileLike {
    id?: unknown
    type: string
    options: Record<string, unknown>
}

function isProfileLike (value: unknown): value is ProfileLike {
    const candidate = value as Partial<ProfileLike> | null
    return !!candidate && typeof candidate === 'object' && typeof candidate.type === 'string'
        && !!candidate.options && typeof candidate.options === 'object'
}

function eachProfile (value: unknown, fn: (profile: ProfileLike) => void, depth = 0): void {
    if (!value || typeof value !== 'object' || depth > 64) {
        return
    }
    if (isProfileLike(value)) {
        fn(value)
    }
    for (const child of Object.values(value as Record<string, unknown>)) {
        eachProfile(child, fn, depth + 1)
    }
}

/**
 * Removes, in place, the secret options (passwords, tokens) from every
 * profile found anywhere inside `value` — a tab's saved state, a split
 * layout, a workspace. Saved state is kept in places that aren't encrypted
 * (localStorage, workspace exports and share links), so secrets stay with
 * the profile and `restoreProfileSecrets` puts them back on restore.
 *
 * Only for plain data, such as parsed JSON. For a tab's own state, use
 * `withoutProfileSecrets`.
 */
export function stripProfileSecrets (value: unknown, keys: readonly string[]): void {
    if (!keys.length) {
        return
    }
    eachProfile(value, profile => {
        for (const key of keys) {
            if (!Reflect.deleteProperty(profile.options, key)) {
                throw new Error(`Cannot remove the secret option "${key}"`)
            }
        }
    })
}

/**
 * A plain copy of `value` without the secret options of its profiles. A new
 * tab's profile is a ConfigProxy: its options can't be deleted, and clone-deep
 * returns it as it is instead of copying it.
 */
export function withoutProfileSecrets<T> (value: T, keys: readonly string[]): T {
    const copy: T = JSON.parse(JSON.stringify(value))
    stripProfileSecrets(copy, keys)
    return copy
}

/** `stripProfileSecrets` for the tab states a config file holds: workspaces and split layouts. */
export function stripSavedTabSecrets (config: unknown, keys: readonly string[]): void {
    const { workspaces, profiles } = config as { workspaces?: unknown, profiles?: unknown }
    stripProfileSecrets(workspaces, keys)
    for (const profile of Array.isArray(profiles) ? profiles : []) {
        stripProfileSecrets(profile?.options?.recoveryToken, keys)
    }
}

/**
 * Puts secrets back, in place, into every profile inside `value` that has an
 * `id`, from the stored profile with that id (`lookup`). A value the profile
 * already has is kept; a profile that isn't stored (or has no id) stays
 * without, and the connection asks the user as for any unsaved password.
 */
export function restoreProfileSecrets (value: unknown, keys: readonly string[], lookup: (id: string) => Record<string, unknown> | undefined): void {
    if (!keys.length) {
        return
    }
    eachProfile(value, profile => {
        if (typeof profile.id !== 'string' || !profile.id) {
            return
        }
        const stored = lookup(profile.id)
        if (!stored) {
            return
        }
        for (const key of keys) {
            if (profile.options[key] === undefined && stored[key] !== undefined) {
                profile.options[key] = stored[key]
            }
        }
    })
}
