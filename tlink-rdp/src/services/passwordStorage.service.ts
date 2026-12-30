import * as keytar from 'keytar'
import { Injectable } from '@angular/core'
import { KeychainStore, PlatformService, sealedItemsPlace, VaultService } from 'tlink-core'
import { RDPProfile } from '../api'

export const VAULT_SECRET_TYPE_RDP_PASSWORD = 'rdp:password'

@Injectable({ providedIn: 'root' })
export class RDPPasswordStorageService {
    /** The OS keychain; on a Mac a file locked with the app's one key, so that an update doesn't bring a question per password. */
    private keychain: KeychainStore

    constructor (private vault: VaultService, platform: PlatformService) {
        const place = sealedItemsPlace(platform, process.platform, {
            file: 'rdp-passwords.json',
            nameOf: (service, account) => `${service} ${account}`,
        })
        this.keychain = place ? place(keytar) : keytar
    }

    async savePassword (profile: RDPProfile, password: string): Promise<void> {
        const account = this.trimmed(profile.options.user)
        if (this.vault.isEnabled()) {
            const key = this.getVaultKey(profile, account)
            await this.vault.addSecret({ type: VAULT_SECRET_TYPE_RDP_PASSWORD, key, value: password })
        } else {
            if (!account) {
                throw new Error('Enter the user name first')
            }
            const keytarKey = this.getKeytarKey(profile)
            await this.keychain.setPassword(keytarKey, account, password)
        }
    }

    async deletePassword (profile: RDPProfile): Promise<void> {
        const account = this.trimmed(profile.options.user)
        if (this.vault.isEnabled()) {
            const key = this.getVaultKey(profile, account)
            await this.vault.removeSecret(VAULT_SECRET_TYPE_RDP_PASSWORD, key)
        } else {
            if (!account) {
                return
            }
            const keytarKey = this.getKeytarKey(profile)
            await this.keychain.deletePassword(keytarKey, account)
        }
    }

    async loadPassword (profile: RDPProfile): Promise<string|null> {
        const account = this.trimmed(profile.options.user)
        if (this.vault.isEnabled()) {
            const key = this.getVaultKey(profile, account)
            return (await this.vault.getSecret(VAULT_SECRET_TYPE_RDP_PASSWORD, key))?.value ?? null
        } else {
            if (!account) {
                return null
            }
            const keytarKey = this.getKeytarKey(profile)
            return this.keychain.getPassword(keytarKey, account)
        }
    }

    /** A new profile has no host or user yet, whatever its type says. */
    private trimmed (value: string|null|undefined): string|undefined {
        const text = value?.trim() ?? ''
        return text === '' ? undefined : text
    }

    private getKeytarKey (profile: RDPProfile): string {
        const host = this.trimmed(profile.options.host) ?? 'unknown'
        const port = profile.options.port ?? 3389
        return `rdp@${host}:${port}`
    }

    private getVaultKey (profile: RDPProfile, user?: string) {
        return {
            user: user,
            host: this.trimmed(profile.options.host),
            port: profile.options.port ?? 3389,
        }
    }
}
