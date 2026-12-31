/* eslint-disable @typescript-eslint/explicit-module-boundary-types */
import { Component, Injector, ViewChild } from '@angular/core'
import { NgbModal } from '@ng-bootstrap/ng-bootstrap'
import { firstBy } from 'thenby'

import { FileProvidersService, Platform, HostAppService, PromptModalComponent, PartialProfile, ProfilesService, NotificationsService, TranslateService } from 'tlink-core'
import { LoginScriptsSettingsComponent } from 'tlink-terminal'
import { PasswordStorageService } from '../services/passwordStorage.service'
import { SSHSession } from '../session/ssh'
import { ForwardedPortConfig, SSHAlgorithmType, SSHProfile, SSHProfileOptions } from '../api'
import { algorithmChoices, selectedAlgorithms, supportedAlgorithms } from '../algorithms'
import { jumpHostChoices } from '../settingsChecks'
import { authOrder } from '../authOrder'
import { ConnectionTestResult, ConnectionTestResults } from '../connectionTest'
import { ConnectionMode, connectionMode, connectionProblem, connectionSettings } from '../connectionForm'

function trimmedOrNull (value: string | null | undefined): string | null {
    return (value ?? '').trim() || null
}

/** @hidden */
@Component({
    standalone: false,
    templateUrl: './sshProfileSettings.component.pug',
    styleUrls: ['./sshProfileSettings.component.scss'],
})
export class SSHProfileSettingsComponent {
    Platform = Platform
    profile: SSHProfile
    hasSavedPassword = false
    testingConnection = false
    authMethodLabels: Record<string, string> = {
        publicKey: 'Public Key',
        agent: 'SSH Agent',
        password: 'Password',
        keyboardInteractive: 'Keyboard Interactive',
    }

    private originalUsername: string|null = null
    private testResults = new ConnectionTestResults()

    /** Set or forgotten in the form (null), stored when the form is saved. */
    private changedPassword?: string|null

    connectionMode: ConnectionMode = 'direct'

    /** The checkboxes per algorithm type, strongest first (strict kex isn't offered). */
    algorithmOptions = Object.fromEntries(Object.values(SSHAlgorithmType).map(k => [k, algorithmChoices(k, supportedAlgorithms[k])])) as Record<SSHAlgorithmType, string[]>
    algorithms: Record<string, Record<string, boolean>> = {}
    jumpHosts: PartialProfile<SSHProfile>[] = []
    @ViewChild('loginScriptsSettings') loginScriptsSettings: LoginScriptsSettingsComponent|null

    // eslint-disable-next-line @typescript-eslint/max-params -- Angular dependency injection
    constructor (
        public hostApp: HostAppService,
        private profilesService: ProfilesService,
        private passwordStorage: PasswordStorageService,
        private ngbModal: NgbModal,
        private fileProviders: FileProvidersService,
        private notifications: NotificationsService,
        private translate: TranslateService,
        private injector: Injector,
    ) { }

    async ngOnInit () {
        for (const k of Object.values(SSHAlgorithmType)) {
            this.algorithms[k] = {}
            for (const alg of this.profile.options.algorithms?.[k] ?? []) {
                this.algorithms[k][alg] = true
            }
        }

        this.profile.options.auth = this.profile.options.auth ?? null
        this.profile.options.privateKeys ??= []
        this.connectionMode = connectionMode(this.profile.options)
        this.originalUsername = trimmedOrNull(this.profile.options.user)

        this.passwordStorage.loadPassword(this.profile).then(password => {
            if (this.changedPassword === undefined) {
                this.hasSavedPassword = !!password
            }
        }).catch(e => console.error('Could not check for saved password', e))

        this.jumpHosts = jumpHostChoices(await this.profilesService.getProfiles({ includeBuiltin: false }) as PartialProfile<SSHProfile>[], this.profile.id)
        this.jumpHosts.sort(firstBy(x => this.getJumpHostLabel(x)))
    }

    getJumpHostLabel (p: PartialProfile<SSHProfile>) {
        return p.group ? `${this.profilesService.resolveProfileGroupName(p.group)} / ${p.name}` : p.name
    }

    async setPassword () {
        const modal = this.ngbModal.open(PromptModalComponent)
        modal.componentInstance.prompt = `Password for ${this.profile.options.user}@${this.profile.options.host}`
        modal.componentInstance.password = true
        const result = await modal.result.catch(() => null)
        if (result?.value) {
            this.changePassword(result.value)
        }
    }

    clearSavedPassword () {
        this.changePassword(null)
    }

    private changePassword (password: string|null): void {
        this.changedPassword = password
        this.hasSavedPassword = !!password
        this.testResults = new ConnectionTestResults()
    }

    /** What the form holds, as it will be stored (the password aside). */
    private get formOptions (): SSHProfileOptions {
        return {
            ...this.profile.options,
            ...connectionSettings(this.profile.options, this.connectionMode),
            algorithms: this.selectedAlgorithms,
        }
    }

    /** Stored strongest first whatever order they were ticked in: the order is the preference sent to the server. */
    private get selectedAlgorithms (): Record<string, string[]> {
        return Object.fromEntries(Object.values(SSHAlgorithmType).map(k => [k, selectedAlgorithms(k, this.tickedAlgorithms(k))]))
    }

    private tickedAlgorithms (type: SSHAlgorithmType): string[] {
        return Object.entries(this.algorithms[type] ?? {}).filter(([_, ticked]) => ticked).map(([name, _]) => name)
    }

    get canTest (): boolean {
        return !!(this.connectionMode === 'proxyCommand' ? this.profile.options.proxyCommand : this.profile.options.host)
    }

    /** Why the form can't be saved or tested as it is, or null. */
    problem (): string|null {
        const names: Partial<Record<SSHAlgorithmType, string>> = {
            [SSHAlgorithmType.CIPHER]: 'Ciphers',
            [SSHAlgorithmType.KEX]: 'Key exchange',
            [SSHAlgorithmType.HMAC]: 'HMAC',
            [SSHAlgorithmType.HOSTKEY]: 'Host key',
        }
        for (const [type, name] of Object.entries(names)) {
            if (!this.tickedAlgorithms(type as SSHAlgorithmType).length) {
                return this.translate.instant('Tick at least one algorithm on the Ciphers tab, under {name}.', { name: this.translate.instant(name) })
            }
        }
        const problem = connectionProblem(this.formOptions, this.connectionMode)
        return problem && this.translate.instant(problem)
    }

    /** The result for the login method and settings the form shows now. */
    get testResult (): ConnectionTestResult|null {
        return this.testResults.get(this.formOptions, this.hasSavedPassword)
    }

    async testConnection () {
        const options = this.formOptions
        const finish = this.testResults.start(options, this.hasSavedPassword)
        const problem = this.problem()
        if (problem) {
            finish({ success: false, message: problem })
            return
        }
        if (options.jumpHost) {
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
            const password = this.changedPassword === undefined ? options.password : this.changedPassword ?? undefined
            session = new SSHSession(this.injector, { ...this.profile, options: { ...options, password, forwardedPorts: [] } })
            session.testOnly = true
            session.ignoreSavedPassword = !this.hasSavedPassword
            const asking = session.keyboardInteractivePrompt$
            const needsAnswers = new Promise<never>((_, reject) => {
                asking.subscribe(() => reject(new Error(this.hasSavedPassword || options.auth === 'keyboardInteractive' ? 'The server asks questions to log in. Open the profile to answer them' : 'The server asks for a password, and none is saved')))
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

    async save (): Promise<void> {
        const { profile } = this
        Object.assign(profile.options, connectionSettings(profile.options, this.connectionMode))
        for (const [type, list] of Object.entries(this.selectedAlgorithms)) {
            profile.options.algorithms![type] = list
        }
        this.loginScriptsSettings?.save()
        try {
            await this.storePassword()
        } catch (e) {
            console.error('Could not store the password', e)
            this.notifications.error(this.translate.instant('Failed to save password'))
        }
    }

    private async storePassword (): Promise<void> {
        const previous = this.originalUsername
        const current = trimmedOrNull(this.profile.options.user)
        if (this.changedPassword === null) {
            await this.passwordStorage.deletePassword(this.profile, previous ?? undefined)
        } else if (this.changedPassword) {
            await this.passwordStorage.savePassword(this.profile, this.changedPassword)
        } else if (previous && current && previous !== current) {
            await this.passwordStorage.movePassword(this.profile, previous, current)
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
