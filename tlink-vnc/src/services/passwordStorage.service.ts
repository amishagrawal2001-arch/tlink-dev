import * as keytar from 'keytar'
import { Injectable } from '@angular/core'
import { KeychainStore, PlatformService, sealedItemsPlace, VaultService } from 'tlink-core'
import { VNCProfile } from '../api'

export const VAULT_SECRET_TYPE_VNC_PASSWORD = 'vnc:password'

/** The name under which the password for this computer's own screen is kept. */
const OWN_SCREEN = { service: 'vnc-own-screen', account: 'password' }

@Injectable({ providedIn: 'root' })
export class VNCPasswordStorageService {
    /** The system's keychain; on a Mac a file locked with the app's one key, so that an update doesn't bring a question per password. */
    private keychain: KeychainStore

    constructor (private vault: VaultService, platform: PlatformService) {
        const place = sealedItemsPlace(platform, process.platform, {
            file: 'vnc-passwords.json',
            nameOf: (service, account) => `${service} ${account}`,
        })
        this.keychain = place ? place(keytar) : keytar
    }

    async save (profile: VNCProfile, password: string): Promise<void> {
        if (this.vault.isEnabled()) {
            await this.vault.addSecret({ type: VAULT_SECRET_TYPE_VNC_PASSWORD, key: this.vaultKey(profile), value: password })
        } else {
            await this.keychain.setPassword(this.service(profile), this.account(profile), password)
        }
    }

    async load (profile: VNCProfile): Promise<string | null> {
        if (this.vault.isEnabled()) {
            return (await this.vault.getSecret(VAULT_SECRET_TYPE_VNC_PASSWORD, this.vaultKey(profile)))?.value ?? null
        }
        return this.keychain.getPassword(this.service(profile), this.account(profile))
    }

    async forget (profile: VNCProfile): Promise<void> {
        if (this.vault.isEnabled()) {
            await this.vault.removeSecret(VAULT_SECRET_TYPE_VNC_PASSWORD, this.vaultKey(profile))
        } else {
            await this.keychain.deletePassword(this.service(profile), this.account(profile))
        }
    }

    /** The password others need for this computer's screen. */
    async loadOwn (): Promise<string> {
        return await this.keychain.getPassword(OWN_SCREEN.service, OWN_SCREEN.account) ?? ''
    }

    async saveOwn (password: string): Promise<void> {
        await this.keychain.setPassword(OWN_SCREEN.service, OWN_SCREEN.account, password)
    }

    private service ({ options }: VNCProfile): string {
        // "localhost" behind one SSH server isn't "localhost" behind another.
        return `vnc@${options.host}:${options.port}${options.sshProfile ? ` via ${options.sshProfile}` : ''}`
    }

    private account ({ options }: VNCProfile): string {
        return options.user || '-'
    }

    private vaultKey ({ options }: VNCProfile) {
        return { host: options.host, port: options.port, user: options.user, via: options.sshProfile ?? undefined }
    }
}
