/** The keychain functions the license storage uses (keytar's own signatures). */
export interface KeychainItems {
    getPassword: (service: string, account: string) => Promise<string | null>
    setPassword: (service: string, account: string, value: string) => Promise<void>
    deletePassword: (service: string, account: string) => Promise<boolean>
}

/** Encrypts and decrypts with the app's one key in the OS keychain; null when it can't. */
export interface SealedItemsCipher {
    encrypt: (plain: string) => string | null
    decrypt: (data: string) => string | null
}

/**
 * The license's items, encrypted in a file with the key that also protects
 * the saved passwords ("NexTerm Safe Storage").
 *
 * macOS ties every keychain item to the build that saved it, so after each
 * update it asked for each license item on its own: up to three questions
 * besides the one for the passwords, and one "Deny" left the user without a
 * license. With one key there is one question.
 *
 * An item still in the keychain moves here when it is first read. Without
 * the key (access denied) the keychain is used as before.
 */
export class SealedItems implements KeychainItems {
    constructor (
        private keychain: KeychainItems,
        private store: { file: string, cipher: SealedItemsCipher, fs: typeof import('fs') },
    ) { }

    async getPassword (service: string, account: string): Promise<string | null> {
        const sealed = this.read()[account]
        if (sealed) {
            const plain = this.store.cipher.decrypt(sealed)
            if (plain !== null) {return plain}
            // Can't encrypt either: the keychain refused the app. Otherwise the
            // file is from another computer, and there is nothing to use in it.
            if (this.store.cipher.encrypt('probe') === null) {
                throw new Error('the system keychain refused access')
            }
        }
        const old = await this.keychain.getPassword(service, account)
        if (old !== null && this.put(account, old)) {
            await this.forget(service, account)
        }
        return old
    }

    async setPassword (service: string, account: string, value: string): Promise<void> {
        if (this.put(account, value)) {
            await this.forget(service, account)
            return
        }
        await this.keychain.setPassword(service, account, value)
        // The older value in the file would be read first.
        this.drop(account)
    }

    async deletePassword (service: string, account: string): Promise<boolean> {
        const had = this.drop(account)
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
            const { items } = JSON.parse(this.store.fs.readFileSync(this.store.file, 'utf8'))
            return items && typeof items === 'object' ? items : {}
        } catch {
            return {}
        }
    }

    private put (account: string, value: string): boolean {
        const sealed = this.store.cipher.encrypt(value)
        if (sealed === null) {return false}
        try {
            this.write({ ...this.read(), [account]: sealed })
            return true
        } catch {
            return false
        }
    }

    private drop (account: string): boolean {
        const { [account]: had, ...rest } = this.read()
        if (!had) {return false}
        this.write(rest)
        return true
    }

    /** Whole or not at all: a half-written file would sign the user out. */
    private write (items: Record<string, string | undefined>): void {
        const part = `${this.store.file}.${process.pid}.part`
        this.store.fs.writeFileSync(part, JSON.stringify({ v: 1, items }), { mode: 0o600 })
        this.store.fs.renameSync(part, this.store.file)
    }
}
