/* eslint-disable @typescript-eslint/explicit-module-boundary-types */
import { Component, Injector, ViewChild } from '@angular/core'
import { NgbModal } from '@ng-bootstrap/ng-bootstrap'
import { firstBy } from 'thenby'

import { FileProvidersService, Platform, HostAppService, PromptModalComponent, PartialProfile, ProfilesService, NotificationsService } from 'tlink-core'
import { LoginScriptsSettingsComponent } from 'tlink-terminal'
import { PasswordStorageService } from '../services/passwordStorage.service'
import { SSHSession } from '../session/ssh'
import { ForwardedPortConfig, SSHAlgorithmType, SSHProfile } from '../api'
import { algorithmChoices, selectedAlgorithms, supportedAlgorithms } from '../algorithms'
import { jumpHostChoices } from '../settingsChecks'
import { authOrder } from '../authOrder'
import { ConnectionTestResult, ConnectionTestResults } from '../connectionTest'

function trimmedOrNull (value: string | null | undefined): string | null {
    return (value ?? '').trim() || null
}

/** @hidden */
@Component({
    templateUrl: './sshProfileSettings.component.pug',
    styleUrls: ['./sshProfileSettings.component.scss'],
})
export class SSHProfileSettingsComponent {
    Platform = Platform
    profile: SSHProfile
    hasSavedPassword: boolean
    testingConnection = false
    availableGroups: { id: string, name: string }[] = []
    authMethodLabels: Record<string, string> = {
        publicKey: 'Public Key',
        agent: 'SSH Agent',
        password: 'Password',
        keyboardInteractive: 'Keyboard Interactive',
    }

    tabColors = [
        { name: 'No color', value: null },
        { name: 'Blue', value: '#0275d8' },
        { name: 'Green', value: '#5cb85c' },
        { name: 'Orange', value: '#f0ad4e' },
        { name: 'Purple', value: '#613d7c' },
        { name: 'Red', value: '#d9534f' },
        { name: 'Yellow', value: '#ffd500' },
        { name: 'Cream', value: '#fdf6e3' },
    ]

    private originalUsername: string|null = null
    private testResults = new ConnectionTestResults()

    connectionMode: 'direct'|'proxyCommand'|'jumpHost'|'socksProxy'|'httpProxy' = 'direct'

    /** The checkboxes per algorithm type, strongest first (strict kex isn't offered). */
    algorithmOptions = Object.fromEntries(Object.values(SSHAlgorithmType).map(k => [k, algorithmChoices(k, supportedAlgorithms[k])])) as Record<SSHAlgorithmType, string[]>
    algorithms: Record<string, Record<string, boolean>> = {}
    jumpHosts: PartialProfile<SSHProfile>[]
    @ViewChild('loginScriptsSettings') loginScriptsSettings: LoginScriptsSettingsComponent|null

    // eslint-disable-next-line @typescript-eslint/max-params -- Angular dependency injection
    constructor (
        public hostApp: HostAppService,
        private profilesService: ProfilesService,
        private passwordStorage: PasswordStorageService,
        private ngbModal: NgbModal,
        private fileProviders: FileProvidersService,
        private notifications: NotificationsService,
        private injector: Injector,
    ) { }

    async ngOnInit () {
        this.jumpHosts = jumpHostChoices(await this.profilesService.getProfiles({ includeBuiltin: false }) as PartialProfile<SSHProfile>[], this.profile.id)
        this.jumpHosts.sort(firstBy(x => this.getJumpHostLabel(x)))

        for (const k of Object.values(SSHAlgorithmType)) {
            this.algorithms[k] = {}
            for (const alg of this.profile.options.algorithms?.[k] ?? []) {
                this.algorithms[k][alg] = true
            }
        }

        this.profile.options.auth = this.profile.options.auth ?? null
        this.profile.options.privateKeys ??= []

        if (this.profile.options.proxyCommand) {
            this.connectionMode = 'proxyCommand'
        } else if (this.profile.options.jumpHost) {
            this.connectionMode = 'jumpHost'
        } else if (this.profile.options.socksProxyHost) {
            this.connectionMode = 'socksProxy'
        } else if (this.profile.options.httpProxyHost) {
            this.connectionMode = 'httpProxy'
        }

        if (this.profile.options.user) {
            try {
                this.hasSavedPassword = !!await this.passwordStorage.loadPassword(this.profile)
            } catch (e) {
                console.error('Could not check for saved password', e)
            }
        }

        this.originalUsername = trimmedOrNull(this.profile.options.user)

        this.availableGroups = this.profilesService.getSyncProfileGroups().map(g => ({ id: g.id, name: g.name }))
    }

    getJumpHostLabel (p: PartialProfile<SSHProfile>) {
        return p.group ? `${this.profilesService.resolveProfileGroupName(p.group)} / ${p.name}` : p.name
    }

    async setPassword () {
        const modal = this.ngbModal.open(PromptModalComponent)
        modal.componentInstance.prompt = `Password for ${this.profile.options.user}@${this.profile.options.host}`
        modal.componentInstance.password = true
        try {
            const result = await modal.result.catch(() => null)
            if (result?.value) {
                await this.passwordStorage.savePassword(this.profile, result.value).catch(() => {
                    this.notifications.error('Failed to save password')
                })
                this.hasSavedPassword = true
            }
        } catch { }
    }

    clearSavedPassword () {
        this.hasSavedPassword = false
        this.passwordStorage.deletePassword(this.profile).catch(() => {
            this.notifications.error('Failed to remove saved password')
        })
    }

    /** The result for the login method and settings the form shows now. */
    get testResult (): ConnectionTestResult|null {
        return this.testResults.get(this.profile.options, this.hasSavedPassword)
    }

    async testConnection () {
        const finish = this.testResults.start(this.profile.options, this.hasSavedPassword)
        if (this.profile.options.jumpHost) {
            // A direct test would offer this profile's password and keys to
            // whatever answers at that address from here, not via the jump host.
            finish({ success: false, message: 'Test doesn\'t go through a jump host. Open the profile to check the connection.' })
            return
        }
        this.testingConnection = true
        const t0 = Date.now()
        let session: SSHSession | null = null
        try {
            // No port forwards: a test only checks that the login works.
            session = new SSHSession(this.injector, { ...this.profile, options: { ...this.profile.options, forwardedPorts: [] } })
            session.testOnly = true
            const asking = session.keyboardInteractivePrompt$
            const needsAnswers = new Promise<never>((_, reject) => {
                asking.subscribe(() => reject(new Error('The server asks questions to log in. Open the profile to answer them')))
            })
            const started = session.start()
            started.catch(() => undefined) // reported through the race below
            await Promise.race([started, needsAnswers])
            const elapsed = Date.now() - t0
            finish({ success: true, message: `Connected in ${elapsed}ms` })
        } catch (e) {
            const elapsed = Date.now() - t0
            const msg = e?.message ?? e?.toString() ?? 'Unknown error'
            finish({ success: false, message: `${msg} (${elapsed}ms)`, details: session?.authDiagnostics.join('; ') })
        } finally {
            if (session) {
                await session.destroy()
            }
            this.testingConnection = false
        }
    }

    moveAuthMethod (index: number, direction: number): void {
        const order = [...this.authOrder]
        const newIndex = index + direction
        if (newIndex < 0 || newIndex >= order.length) { return }
        const temp = order[index]
        order[index] = order[newIndex]
        order[newIndex] = temp
        this.profile.options.authOrder = order
    }

    /** The order Auto uses, the user's own or the usual one. */
    get authOrder (): string[] {
        return authOrder(this.profile.options)
    }

    async addPrivateKey () {
        const ref = await this.fileProviders.selectAndStoreFile(`private key for ${this.profile.name}`).catch(() => null)
        if (ref) {
            this.profile.options.privateKeys = [
                ...this.profile.options.privateKeys!,
                ref,
            ]
        }
    }

    removePrivateKey (path: string) {
        this.profile.options.privateKeys = this.profile.options.privateKeys?.filter(x => x !== path)
    }

    save () {
        void this.migrateSavedPasswordOnUsernameChange()
        // Stored strongest first whatever order they were ticked in: the order
        // is the preference sent to the server.
        for (const k of Object.values(SSHAlgorithmType)) {
            const ticked = Object.entries(this.algorithms[k])
                .filter(([_, v]) => !!v)
                .map(([key, _]) => key)
            this.profile.options.algorithms![k] = selectedAlgorithms(k, ticked)
        }

        if (this.connectionMode !== 'jumpHost') {
            this.profile.options.jumpHost = undefined
        }
        if (this.connectionMode !== 'proxyCommand') {
            this.profile.options.proxyCommand = undefined
        }
        if (this.connectionMode !== 'socksProxy') {
            this.profile.options.socksProxyHost = undefined
            this.profile.options.socksProxyPort = undefined
        }
        if (this.connectionMode !== 'httpProxy') {
            this.profile.options.httpProxyHost = undefined
            this.profile.options.httpProxyPort = undefined
        }

        this.loginScriptsSettings?.save()
    }

    private async migrateSavedPasswordOnUsernameChange (): Promise<void> {
        const previous = trimmedOrNull(this.originalUsername)
        const current = trimmedOrNull(this.profile.options.user)
        if (!previous || !current || previous === current || !this.hasSavedPassword) {
            this.originalUsername = current
            return
        }

        try {
            const existing = await this.passwordStorage.loadPassword(this.profile, previous)
            if (existing) {
                await this.passwordStorage.savePassword(this.profile, existing, current)
                await this.passwordStorage.deletePassword(this.profile, previous)
                this.hasSavedPassword = true
            } else {
                this.hasSavedPassword = false
            }
        } catch (e) {
            console.error('Could not migrate saved password to new username', e)
        } finally {
            this.originalUsername = current
        }
    }

    onForwardAdded (fw: ForwardedPortConfig) {
        this.profile.options.forwardedPorts = this.profile.options.forwardedPorts ?? []
        this.profile.options.forwardedPorts.push(fw)
    }

    onForwardRemoved (fw: ForwardedPortConfig) {
        this.profile.options.forwardedPorts = this.profile.options.forwardedPorts?.filter(x => x !== fw)
    }

    getConnectionDropdownTitle () {
        return {
            direct: 'Direct',
            proxyCommand: 'Proxy command',
            jumpHost: 'Jump host',
            socksProxy: 'SOCKS proxy',
            httpProxy: 'HTTP proxy',
        }[this.connectionMode]
    }
}
