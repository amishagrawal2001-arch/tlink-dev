import { Component, HostBinding, Injector, OnDestroy } from '@angular/core'
import { X11Socket } from '../session/x11'
import { ConfigService, HostAppService, NotificationsService, Platform, PlatformService, ProfilesService, VaultService } from 'tlink-core'
import { SSHProfileImporter } from '../api/importer'
import { SSHProfile } from '../api'
import { PasswordStorageService } from '../services/passwordStorage.service'
import { KnownHost } from '../services/sshKnownHosts.service'
import { knownHostFingerprint } from '../settingsChecks'

interface SavedCredentialEntry {
    profile: SSHProfile
    name: string
    hasSavedPassword: boolean
}

interface DuplicateGroup {
    key: string
    profiles: SSHProfile[]
}

/** Stored profiles can lack options that a full profile always has. */
function textOf (value: string | null | undefined): string {
    return value ?? ''
}

/** @hidden */
@Component({
    standalone: false,
    templateUrl: './sshSettingsTab.component.pug',
})
export class SSHSettingsTabComponent implements OnDestroy {
    Platform = Platform
    defaultX11Display: string
    reimporting = false
    lastImportInfo: { count: number, time: string } | null = null

    // Saved credentials
    savedCredentials: SavedCredentialEntry[] = []
    loadingCredentials = false
    storageBackend = ''

    // Migration
    migrating = false
    migrationResult: string | null = null

    // Dedup
    duplicateGroups: DuplicateGroup[] = []
    scanningDuplicates = false

    @HostBinding('class.content-box') true

    private importers: SSHProfileImporter[] = []
    private autoImportTimer: ReturnType<typeof setInterval> | null = null

    // eslint-disable-next-line @typescript-eslint/max-params -- Angular dependency injection
    constructor (
        public config: ConfigService,
        public hostApp: HostAppService,
        private injector: Injector,
        private notifications: NotificationsService,
        private profilesService: ProfilesService,
        private passwordStorage: PasswordStorageService,
        private vault: VaultService,
        private platform: PlatformService,
    ) {
        const spec = X11Socket.resolveDisplaySpec()
        if ('path' in spec) {
            this.defaultX11Display = spec.path
        } else {
            this.defaultX11Display = `${spec.host}:${spec.port}`
        }

        this.importers = this.injector.get<SSHProfileImporter[]>(SSHProfileImporter as any, [], { optional: true })

        // Show last import info from the OpenSSH importer
        for (const importer of this.importers) {
            if ((importer as any).lastImportedAt) {
                this.lastImportInfo = {
                    count: (importer as any).lastImportedCount ?? 0,
                    time: (importer as any).lastImportedAt?.toLocaleTimeString() ?? '',
                }
            }
        }

        this.setupAutoImport()
        this.updateStorageBackend()
        void this.loadSavedCredentials()
        void this.scanForDuplicates()
    }

    ngOnDestroy (): void {
        this.clearAutoImport()
    }

    private setupAutoImport (): void {
        this.clearAutoImport()
        if (this.config.store.ssh.autoImportConfig) {
            this.autoImportTimer = setInterval(() => {
                this.silentReimport()
            }, 30000)
        }
    }

    onAutoImportChanged (): void {
        this.config.save()
        this.setupAutoImport()
    }

    private clearAutoImport (): void {
        if (this.autoImportTimer) {
            clearInterval(this.autoImportTimer)
            this.autoImportTimer = null
        }
    }

    private async silentReimport (): Promise<void> {
        if (this.reimporting) {
            return
        }
        try {
            for (const importer of this.importers) {
                await importer.getProfiles()
            }
        } catch {
            // Silent failure for background sync
        }
    }

    async reimportSSHConfig (): Promise<void> {
        if (this.reimporting) {
            return
        }
        this.reimporting = true
        let totalCount = 0
        try {
            for (const importer of this.importers) {
                const profiles = await importer.getProfiles()
                totalCount += profiles.length
            }
            this.lastImportInfo = {
                count: totalCount,
                time: new Date().toLocaleTimeString(),
            }
            this.notifications.info(`Imported ${totalCount} SSH hosts from config`)
            this.config.save()
        } catch (error: any) {
            this.notifications.error('Failed to import: ' + (error?.message ?? ''))
        } finally {
            this.reimporting = false
        }
    }

    async onVerifyHostKeysChanged (enabled: boolean): Promise<void> {
        if (!enabled) {
            const { response } = await this.platform.showMessageBox({
                type: 'warning',
                message: 'Turn off host key verification?',
                detail: 'Connections will no longer check that the server is the one you connected to before. Someone on the network could then intercept a connection, and the password sent over it, without any warning.',
                buttons: ['Cancel', 'Turn off'],
                defaultId: 0,
                cancelId: 0,
            })
            if (response !== 1) {
                this.config.store.ssh.verifyHostKeys = true
                return
            }
        }
        await this.config.save()
    }

    // --- Known hosts ---

    get knownHosts (): KnownHost[] {
        return this.config.store.ssh.knownHosts
    }

    fingerprint (host: KnownHost): string {
        return knownHostFingerprint(host.digest)
    }

    async removeKnownHost (host: KnownHost): Promise<void> {
        this.config.store.ssh.knownHosts = this.knownHosts.filter(x => x !== host)
        await this.config.save()
    }

    // --- Saved Credentials ---

    private updateStorageBackend (): void {
        // Passwords live in config.yaml (ConfigProvider.secretPaths), not in
        // the keychain: the keychain only holds the key that encrypts them.
        const encrypted = this.platform.encryptSecretData('check') !== null
        this.storageBackend = encrypted
            ? 'Passwords are saved in config.yaml, encrypted with a key kept in the system keychain.'
            : 'Passwords are saved in config.yaml as plain text: encryption isn\'t available on this computer.'
        if (this.vault.isEnabled()) {
            this.storageBackend += ' The vault keeps a copy too.'
        }
    }

    async loadSavedCredentials (): Promise<void> {
        this.loadingCredentials = true
        this.savedCredentials = []
        try {
            const profiles = await this.profilesService.getProfiles({ includeBuiltin: false })
            const sshProfiles = profiles.filter(p => p.type === 'ssh') as SSHProfile[]
            for (const profile of sshProfiles) {
                try {
                    const pw = await this.passwordStorage.loadPassword(profile)
                    if (pw) {
                        this.savedCredentials.push({
                            profile,
                            name: `${textOf(profile.options.user)}@${profile.options.host}:${profile.options.port ?? 22}`,
                            hasSavedPassword: true,
                        })
                    }
                } catch {
                    // Skip profiles with load errors
                }
            }
        } catch {
            // Failed to load profiles
        } finally {
            this.loadingCredentials = false
        }
    }

    async forgetCredential (entry: SavedCredentialEntry): Promise<void> {
        await this.passwordStorage.deletePassword(entry.profile).catch(() => {
            this.notifications.error('Failed to remove saved password')
        })
        this.savedCredentials = this.savedCredentials.filter(c => c !== entry)
    }

    // --- Migration ---

    get vaultEnabled (): boolean {
        return this.vault.isEnabled()
    }

    async migrateToVault (): Promise<void> {
        if (this.migrating || !this.vault.isEnabled()) {
            return
        }
        this.migrating = true
        this.migrationResult = null
        try {
            const count = await this.passwordStorage.migrateAllToVault()
            this.migrationResult = count > 0
                ? `Migrated ${count} password${count > 1 ? 's' : ''} to vault`
                : 'No passwords to migrate'
            if (count > 0) {
                this.notifications.info(this.migrationResult)
            }
            this.updateStorageBackend()
            await this.loadSavedCredentials()
        } catch (e: any) {
            this.migrationResult = `Migration failed: ${e?.message ?? ''}`
            this.notifications.error(this.migrationResult)
        } finally {
            this.migrating = false
        }
    }

    // --- Profile Dedup ---

    async scanForDuplicates (): Promise<void> {
        this.scanningDuplicates = true
        this.duplicateGroups = []
        try {
            const profiles = await this.profilesService.getProfiles({ includeBuiltin: false })
            const sshProfiles = profiles.filter(p => p.type === 'ssh') as SSHProfile[]
            const groups = new Map<string, SSHProfile[]>()

            for (const p of sshProfiles) {
                const key = `${textOf(p.options.user).trim().toLowerCase()}@${textOf(p.options.host).trim().toLowerCase()}:${p.options.port ?? 22}`
                if (!groups.has(key)) {
                    groups.set(key, [])
                }
                groups.get(key)!.push(p)
            }

            for (const [key, profileList] of groups) {
                if (profileList.length > 1) {
                    this.duplicateGroups.push({ key, profiles: profileList })
                }
            }
        } catch {
            // Failed to scan
        } finally {
            this.scanningDuplicates = false
        }
    }

    async removeDuplicate (group: DuplicateGroup, profile: SSHProfile): Promise<void> {
        const { response } = await this.platform.showMessageBox({
            type: 'warning',
            message: `Delete the profile "${profile.name}"?`,
            detail: 'Its saved password is deleted too. This can\'t be undone.',
            buttons: ['Cancel', 'Delete'],
            defaultId: 0,
            cancelId: 0,
        })
        if (response !== 1) {
            return
        }
        await this.profilesService.deleteProfile(profile)
        group.profiles = group.profiles.filter(p => p !== profile)
        if (group.profiles.length <= 1) {
            this.duplicateGroups = this.duplicateGroups.filter(g => g !== group)
        }
        this.config.save()
    }
}
