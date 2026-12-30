import * as fs from 'fs'
import * as path from 'path'
import type { PlatformService } from './api/platform'
import type { SecretCipher } from './secrets'

/** The keychain functions an item's owner uses (keytar's own signatures). */
export interface KeychainStore {
    getPassword: (service: string, account: string) => Promise<string | null>
    setPassword: (service: string, account: string, value: string) => Promise<void>
    deletePassword: (service: string, account: string) => Promise<boolean>
}

/** The file for the items, and an item's name in it. */
export interface SealedFile {
    file: string
    nameOf: (service: string, account: string) => string
}

/**
 * Items that would be in the keychain one by one, encrypted in a file with the
 * key that also protects the saved passwords ("NexTerm Safe Storage").
 *
 * macOS ties every keychain item to the build that saved it, so after each
 * update it asks for each item on its own, and one "Deny" leaves the user
 * without what was in it. With one key there is one question.
 *
 * An item still in the keychain moves here when it is first read. Without
 * the key (access denied) the keychain is used as before.
 */
class SealedItems implements KeychainStore {
    constructor (
        private keychain: KeychainStore,
        private place: SealedFile,
        private cipher: SecretCipher,
    ) { }

    async getPassword (service: string, account: string): Promise<string | null> {
        const name = this.place.nameOf(service, account)
        const sealed = this.read()[name]
        if (sealed) {
            const plain = this.cipher.decrypt(sealed)
            if (plain !== null) {return plain}
            // Can't encrypt either: the keychain refused the app. Otherwise the
            // file is from another computer, and there is nothing to use in it.
            if (this.cipher.encrypt('probe') === null) {
                throw new Error('the system keychain refused access')
            }
        }
        const old = await this.keychain.getPassword(service, account)
        if (old !== null && this.put(name, old)) {
            await this.forget(service, account)
        }
        return old
    }

    async setPassword (service: string, account: string, value: string): Promise<void> {
        const name = this.place.nameOf(service, account)
        if (this.put(name, value)) {
            await this.forget(service, account)
            return
        }
        await this.keychain.setPassword(service, account, value)
        // The older value in the file would be read first.
        this.drop(name)
    }

    async deletePassword (service: string, account: string): Promise<boolean> {
        const had = this.drop(this.place.nameOf(service, account))
        return await this.keychain.deletePassword(service, account) || had
    }

    /** Deleting an item doesn't make macOS ask. A leftover does no harm: the file is read first. */
    private async forget (service: string, account: string): Promise<void> {
        try {
            await this.keychain.deletePassword(service, account)
        } catch {
            // Stays in the keychain.
        }
    }

    private read (): Record<string, string | undefined> {
        try {
            const { items } = JSON.parse(fs.readFileSync(this.place.file, 'utf8'))
            return items && typeof items === 'object' ? items : {}
        } catch {
            return {}
        }
    }

    private put (name: string, value: string): boolean {
        const sealed = this.cipher.encrypt(value)
        if (sealed === null) {return false}
        try {
            this.write({ ...this.read(), [name]: sealed })
            return true
        } catch {
            return false
        }
    }

    private drop (name: string): boolean {
        const { [name]: had, ...rest } = this.read()
        if (!had) {return false}
        this.write(rest)
        return true
    }

    /** Whole or not at all: a half-written file would sign the user out. */
    private write (items: Record<string, string | undefined>): void {
        const part = `${this.place.file}.${process.pid}.part`
        fs.writeFileSync(part, JSON.stringify({ v: 1, items }), { mode: 0o600 })
        fs.renameSync(part, this.place.file)
    }
}

/**
 * Where a Mac keeps items, given the keychain: in `place.file` next to the
 * settings. Null elsewhere: Windows and Linux don't ask, and keep them in
 * their own store.
 */
export function sealedItemsPlace (
    platform: Pick<PlatformService, 'getConfigPath'|'encryptSecretData'|'decryptSecretData'>,
    os: string,
    place: SealedFile,
): ((keychain: KeychainStore) => KeychainStore) | null {
    const config = platform.getConfigPath()
    if (os !== 'darwin' || !config) {
        return null
    }
    const file = path.join(path.dirname(config), place.file)
    const cipher: SecretCipher = {
        encrypt: plain => platform.encryptSecretData(plain),
        decrypt: data => platform.decryptSecretData(data),
    }
    return keychain => new SealedItems(keychain, { ...place, file }, cipher)
}
