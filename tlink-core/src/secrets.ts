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

export function isEncryptedSecret (value: unknown): value is string {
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

function visit (node: unknown, keys: string[], fn: (value: string) => string): void {
    if (!node || typeof node !== 'object' || !keys.length) {
        return
    }
    const [key, ...rest] = keys
    const container = node as Record<string, unknown>
    const names = key === '*' ? Object.keys(container) : [key]
    for (const name of names) {
        if (!Object.prototype.hasOwnProperty.call(container, name)) {
            continue
        }
        const child = container[name]
        if (rest.length) {
            visit(child, rest, fn)
        } else if (typeof child === 'string') {
            container[name] = fn(child)
        }
    }
}

/**
 * Replaces, in place, every string found at one of `paths` with `fn(value)`.
 * A path is dot-separated keys; `*` stands for every element of an array or
 * every key of an object: `chatgpt.profiles.*.apiKey`,
 * `chatgpt.mcp.servers.*.headers.*`. Missing parts and non-strings are skipped.
 */
export function mapSecretPaths (root: unknown, paths: readonly string[], fn: (value: string) => string): void {
    for (const path of paths) {
        visit(root, path.split('.'), fn)
    }
}
