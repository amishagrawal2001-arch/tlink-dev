import * as russh from 'russh'
import { promises as fs } from 'fs'
import * as path from 'path'
import { marker as _ } from '@biesbjerg/ngx-translate-extract-marker'
import colors from 'ansi-colors'
import { Component, HostBinding, Injector } from '@angular/core'
import { NgbModal } from '@ng-bootstrap/ng-bootstrap'
import { Platform, ProfilesService, NotificationsService, HostAppService, SyncedCodeService } from 'tlink-core'
import { BaseTerminalTabComponent, ConnectableTerminalTabComponent } from 'tlink-terminal'
import { SSHService } from '../services/ssh.service'
import { KeyboardInteractivePrompt, SSHLoginError, SSHSession } from '../session/ssh'
import { SSHPortForwardingModalComponent } from './sshPortForwardingModal.component'
import { NetworkSnippetsModalComponent } from './networkSnippetsModal.component'
import { HelpModalComponent } from './helpModal.component'
import { SSH_HELP_CONTENT } from './sshHelp.content'
import { SSHProfile } from '../api'
import { SSHShellSession } from '../session/shell'
import { SSHMultiplexerService } from '../services/sshMultiplexer.service'
import { NetworkSnippet } from '../services/networkSnippets'

/** @hidden */
@Component({
    selector: 'ssh-tab',
    template: `${BaseTerminalTabComponent.template} ${require('./sshTab.component.pug')}`,
    styles: [
        ...BaseTerminalTabComponent.styles,
        require('./sshTab.component.scss'),
    ],
    animations: BaseTerminalTabComponent.animations,
})
export class SSHTabComponent extends ConnectableTerminalTabComponent<SSHProfile> {
    Platform = Platform
    sshSession: SSHSession|null = null
    session: SSHShellSession|null = null
    sftpPanelVisible = false
    sftpPath = '/'
    enableToolbar = true
    startInSFTP = false
    @HostBinding('class.sftp-only') sftpOnly = false
    activeKIPrompt: KeyboardInteractivePrompt|null = null
    /** The session asking: a jump host's prompt must not be saved on (or sent to) this tab's host. */
    activeKISession: SSHSession|null = null
    openingLogDir = false
    openingLogFile = false
    private suppressAutoReconnect = false
    /** Whether the last connection failed on the network alone (see SSHSession.pastNetwork). */
    private networkFailed = false
    private sftpAutostarted = false
    /** The connection an SFTP-only tab holds. */
    private sftpOnlySession: SSHSession|null = null
    /** While reconnecting: the connection to get away from, which other tabs may still use. */
    private leftSession: SSHSession|null = null
    /** Sessions still logging in: only this tab knows them, so it has to end them when it closes. */
    private startingSessions = new Set<SSHSession>()
    private initializationPromise: Promise<void>|null = null
    sessionStartTime: Date | null = null
    private durationTimer: ReturnType<typeof setInterval> | null = null
    private healthCheckTimer: ReturnType<typeof setInterval> | null = null
    connectionStale = false
    bytesReceived = 0
    bytesSent = 0

    // eslint-disable-next-line @typescript-eslint/max-params -- Angular DI constructor; refactoring would split the class apart
    constructor (
        injector: Injector,
        public ssh: SSHService,
        private ngbModal: NgbModal,
        private profilesService: ProfilesService,
        private sshMultiplexer: SSHMultiplexerService,
        private sshNotifications: NotificationsService,
        private sshHostApp: HostAppService,
    ) {
        super(injector)
        this.sessionChanged$.subscribe(() => {
            this.activeKIPrompt = null
            if (this.session?.open) {
                this.startDurationTracking()
                this.startHealthCheck()
                // Track bandwidth
                this.session.binaryOutput$.subscribe(data => {
                    this.bytesReceived += data.length
                })
            } else {
                this.stopHealthCheck()
            }
            if (this.startInSFTP && this.session?.open && !this.sftpAutostarted) {
                this.sftpAutostarted = true
                void this.openSFTP()
            }
        })
    }

    ngOnInit (): void {
        this.subscribeUntilDestroyed(this.hotkeys.hotkey$, hotkey => {
            if (!this.hasFocus) {
                return
            }
            switch (hotkey) {
                case 'home':
                    this.sendInput('\x1bOH' )
                    break
                case 'end':
                    this.sendInput('\x1bOF' )
                    break
                case 'restart-ssh-session':
                    this.reconnect()
                    break
                case 'launch-winscp':
                    if (this.sshSession) {
                        this.ssh.launchWinSCP(this.sshSession)
                    }
                    break
                case 'ssh-snippets':
                    this.showSnippetPicker()
                    break
                case 'ssh-help':
                    this.openHelp()
                    break
            }
        })

        this.sftpOnly = this.startInSFTP
        super.ngOnInit()

        if (!this.session?.open) {
            void this.initializeSession()
        }
    }

    async openSessionLogDirectory (): Promise<void> {
        if (this.openingLogDir) {
            return
        }
        this.openingLogDir = true
        try {
            const dir = this.resolveLogDirectory()
            await fs.mkdir(dir, { recursive: true })
            this.platform.openPath(dir)
        } catch (error) {
            this.notifications.error(this.translate.instant(_('Failed to open session log directory')))
            this.logger.error('Failed to open session log directory', error)
        } finally {
            this.openingLogDir = false
        }
    }

    private resolveLogDirectory (): string {
        const baseDir = this.getBaseDirectory()
        const settings = this.profile.sessionLog
        const trimmed = settings?.directory?.trim() ?? ''
        let resolved = trimmed.length > 0 ? trimmed : path.join(baseDir, 'session-logs')
        resolved = this.expandPathVars(resolved)
        if (!path.isAbsolute(resolved)) {
            resolved = path.join(baseDir, resolved)
        }
        return resolved
    }

    private expandPathVars (value: string): string {
        let result = value
        const home = process.env.HOME ?? process.env.USERPROFILE
        if (home && result.startsWith('~')) {
            result = path.join(home, result.slice(1))
        }
        result = result.replace(/\$([A-Z0-9_]+)/gi, (_match, key) => process.env[key] ?? `$${key}`)
        result = result.replace(/%([^%]+)%/g, (_match, key) => process.env[key] ?? `%${key}%`)
        return result
    }

    private getBaseDirectory (): string {
        const configPath = this.platform.getConfigPath()
        if (configPath) {
            return path.dirname(configPath)
        }
        const home = process.env.HOME ?? process.env.USERPROFILE
        if (home) {
            return path.join(home, '.tlink')
        }
        return process.cwd()
    }

    async openSessionLogFile (): Promise<void> {
        if (this.openingLogFile) {
            return
        }
        this.openingLogFile = true
        try {
            const filePath = (this as any).sessionLogPath as string | undefined
            if (!filePath) {
                // Session log isn't configured for this tab yet. Instead of
                // dead-ending with "Session log file is not available yet",
                // open the same Session Log settings modal that the
                // Edit-menu / context-menu uses, so the user can enable +
                // configure the log right from the toolbar button. The
                // modal is wired through HostAppService.requestSessionLogFile
                // → TabContextMenu listener → SessionLogSettingsModal.
                this.sshHostApp.requestSessionLogFile()
                return
            }
            await fs.mkdir(path.dirname(filePath), { recursive: true })
            try {
                const stats = await fs.stat(filePath)
                if (!stats.isFile()) {
                    throw new Error('Not a file')
                }
            } catch {
                // If the file is not there yet, still attempt to open the path
            }
            this.platform.openPath(filePath)
        } catch (error) {
            this.notifications.error(this.translate.instant(_('Failed to open session log file')))
            this.logger.error('Failed to open session log file', error)
        } finally {
            this.openingLogFile = false
        }
    }


    async setupOneSession (injector: Injector, profile: SSHProfile, multiplex = true): Promise<SSHSession> {
        this.networkFailed = false
        let session = await this.sshMultiplexer.getSession(profile)
        if (!multiplex || !session || session === this.leftSession || !profile.options.reuseSession) {
            session = new SSHSession(injector, profile)

            if (profile.options.jumpHost) {
                const jumpConnection = (await this.profilesService.getProfiles()).find(x => x.id === profile.options.jumpHost)

                if (!jumpConnection) {
                    throw new Error(`${profile.options.host}: jump host "${profile.options.jumpHost}" not found in your config`)
                }

                const jumpProfile = this.profilesService.getConfigProxyForProfile<SSHProfile>(jumpConnection)
                // The jump host is connected here, not opened as a profile, so the
                // check for commands that came from config sync (a proxy command,
                // agent forwarding) has to happen here too.
                if (!await injector.get(SyncedCodeService).confirm(JSON.parse(JSON.stringify(jumpProfile)), `The jump host "${jumpConnection.name}"`)) {
                    throw new Error(`Not connected: you chose not to run the settings of the jump host "${jumpConnection.name}" that came from config sync`)
                }

                const jumpSession = await this.setupOneSession(
                    this.injector,
                    jumpProfile,
                )

                jumpSession.ref()
                session.willDestroy$.subscribe(() => jumpSession.unref())
                jumpSession.willDestroy$.subscribe(() => {
                    if (session?.open) {
                        session.destroy()
                    }
                })

                if (!(jumpSession.ssh instanceof russh.AuthenticatedSSHClient)) {
                    throw new Error('Jump session is not authenticated yet somehow')
                }

                try {
                    session.jumpChannel = await jumpSession.ssh.openTCPForwardChannel({
                        addressToConnectTo: profile.options.host,
                        portToConnectTo: profile.options.port ?? 22,
                        originatorAddress: '127.0.0.1',
                        originatorPort: 0,
                    })
                } catch (err) {
                    this.networkFailed = true
                    void session.destroy() // Lets go of the jump host
                    jumpSession.emitServiceMessage(colors.bgRed.black(' X ') + ` Could not set up port forward on ${jumpConnection.name}`)
                    throw err
                }
            }
        }

        this.attachSessionHandler(session.serviceMessage$, msg => {
            msg = msg.replace(/\n/g, '\r\n      ')
            if (this.frontendIsReady) {
                this.write(`\r${colors.black.bgWhite(' SSH ')} ${msg}\r\n`)
            }
        })

        this.attachSessionHandler(session.banner$, banner => {
            const trimmed = banner.trim()
            if (!trimmed) {return}
            // Banner goes to the terminal scroll-back only. The prior toast
            // popup covered the terminal on every connect (visible even for
            // trivial "Welcome" banners) and duplicated content the user
            // could already see in the terminal — the truncated summary
            // added noise without info. Users who want the full banner see
            // it in-terminal below the ` BANNER ` marker; users who want
            // to suppress it entirely can flip the "Skip MoTD/banner"
            // profile setting.
            if (this.frontendIsReady) {
                const formatted = trimmed.replace(/\r?\n/g, '\r\n')
                this.write(`\r\n${colors.black.bgYellow(' BANNER ')} ${profile.options.host}\r\n${formatted}\r\n`)
            }
        })

        this.attachSessionHandler(session.willDestroy$, () => {
            this.activeKIPrompt = null
        })

        this.attachSessionHandler(session.keyboardInteractivePrompt$, prompt => {
            this.activeKIPrompt = prompt
            this.activeKISession = session
            setTimeout(() => {
                this.frontend?.scrollToBottom()
            })
        })

        if (!session.open) {
            if (this.frontendIsReady) {
                this.write('\r\n' + colors.black.bgWhite(' SSH ') + ` Connecting to ${session.profile.name}\r\n`)
                this.startSpinner(this.translate.instant(_('Connecting')))
            }

            this.startingSessions.add(session)
            try {
                this.throwIfClosed()
                await session.start()
                this.throwIfClosed()
            } catch (error) {
                this.networkFailed = !session.pastNetwork
                void session.destroy() // Lets go of its jump host
                throw error
            } finally {
                this.startingSessions.delete(session)
                if (this.frontendIsReady) {
                    this.stopSpinner()
                }
            }

            // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- TS narrows .open to false here, but it flips to true inside session.start()
            if (session.open) {
                this.sshMultiplexer.addSession(session)
            }
        }

        // Successful start – clear any previous reconnect throttle
        this.suppressAutoReconnect = false
        this.reconnectTimestamps = []

        // Display connection info banner
        if (session.open && this.frontendIsReady) {
            const { host } = session.profile.options
            const port = session.profile.options.port ?? 22
            this.write(`\r${colors.black.bgGreen(' Connected ')} ${host}:${port}\r\n`)
        }

        return session
    }

    async destroy (): Promise<void> {
        this.isDisconnectedByHand = true
        this.releaseSftpOnlySession()
        for (const session of this.startingSessions) {
            void session.destroy()
        }
        await super.destroy()
    }

    /** The tab can close at any time while it connects, and must not leave a connection behind. */
    private throwIfClosed (): void {
        if (this.isDestroyed) {
            throw new Error('The tab was closed')
        }
    }

    protected onSessionDestroyed (): void {
        this.stopDurationTracking()
        this.stopHealthCheck()
        this.forgetTriesAfterStableConnection()

        if (this.reconnecting) {
            this.setSession(null)
            return
        }

        const passwordPromptDismissed = this.sshSession?.wasPasswordPromptDismissed() ?? false
        if (passwordPromptDismissed) {
            this.suppressAutoReconnect = true
        }

        const shouldAutoReconnect = !this.isDisconnectedByHand &&
            !this.isSessionExplicitlyTerminated() &&
            !passwordPromptDismissed &&
            (this.profile.behaviorOnSessionEnd === 'auto' || this.profile.behaviorOnSessionEnd === 'reconnect')

        const disconnectedHost = this.sshSession?.profile.options.host ?? this.profile.options.host

        if (this.frontendIsReady) {
            // Session was closed abruptly
            this.write('\r\n' + colors.black.bgWhite(' SSH ') + ` ${disconnectedHost}: session closed\r\n`)
        }

        this.setSession(null)

        if (shouldAutoReconnect && !this.suppressAutoReconnect) {
            const now = Date.now()
            const windowMs = 10000
            this.reconnectTimestamps = this.reconnectTimestamps.filter(ts => now - ts < windowMs)
            this.reconnectTimestamps.push(now)

            if (this.reconnectTimestamps.length > 5) {
                this.suppressAutoReconnect = true
                if (this.frontendIsReady) {
                    this.write('\r\n' + colors.black.bgRed(' X ') + ' ' + colors.red('Auto-reconnect paused after repeated failures. Use Reconnect to retry.') + '\r\n')
                }
                return
            }

            setTimeout(() => {
                if (this.isDisconnectedByHand && !this.isDestroyed) { // While waiting
                    this.offerReconnection()
                } else {
                    this.reconnect()
                }
            }, 1000)
        } else if (this.profile.behaviorOnSessionEnd === 'keep' && this.frontendIsReady) {
            this.sshNotifications.actionable(
                `SSH disconnected from ${disconnectedHost}`,
                'Click to reconnect',
                () => this.reconnect(),
                15000,
            )
            this.offerReconnection()
        }
    }

    private async initializeSessionMaybeMultiplex (multiplex = true): Promise<void> {
        this.sshSession = await this.setupOneSession(this.injector, this.profile, multiplex)
        if (this.sshSession.wasPasswordPromptDismissed()) {
            return
        }
        const session = new SSHShellSession(this.injector, this.sshSession, this.profile)

        this.setSession(session)
        this.attachSessionHandler(session.serviceMessage$, msg => {
            msg = msg.replace(/\n/g, '\r\n      ')
            if (this.frontendIsReady) {
                this.write(`\r${colors.black.bgWhite(' SSH ')} ${msg}\r\n`)
            }
            // `this.size` is only populated after the frontend mounts +
            // measures itself; during session-startup it can still be
            // undefined. Lint flagged the optional chain as redundant
            // because the *type* is non-optional, but runtime says
            // otherwise — keep the guard.
            // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
            if (this.size?.columns && this.size?.rows) {
                session.resize(this.size.columns, this.size.rows)
            }
        })

        try {
            await session.start()
            this.throwIfClosed()
        } catch (error) {
            await session.destroy() // Lets go of the connection
            throw error
        }

        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
        if (this.size?.columns && this.size?.rows) {
            this.session?.resize(this.size.columns, this.size.rows)
        }
    }

    private async initializeSftpOnlySession (multiplex = true): Promise<void> {
        this.sshSession = await this.setupOneSession(this.injector, this.profile, multiplex)
        if (this.sshSession.wasPasswordPromptDismissed()) {
            return
        }
        this.sftpAutostarted = true
        this.holdSftpOnlySession(this.sshSession)
        if (this.isDestroyed) {
            this.releaseSftpOnlySession()
            return
        }
        await this.openSFTP()
    }

    /** Without a shell, nothing else ends this tab's connection with the tab, or notices when it drops. */
    private holdSftpOnlySession (session: SSHSession): void {
        this.releaseSftpOnlySession()
        session.ref()
        this.sftpOnlySession = session
        this.noteConnection()
        session.willDestroy$.subscribe(() => {
            if (this.sftpOnlySession !== session) {
                return
            }
            this.sftpOnlySession = null
            this.forgetTriesAfterStableConnection()
            if (!this.reconnecting) {
                this.onConnectionFailed()
            }
        })
    }

    private releaseSftpOnlySession (): void {
        const session = this.sftpOnlySession
        this.sftpOnlySession = null
        session?.unref()
    }

    /** Always over a new connection: the old one can be dead without a sign of it. */
    async reconnect (): Promise<void> {
        if (this.reconnecting || this.isDestroyed) {
            return
        }
        this.leftSession = this.sshSession
        this.releaseSftpOnlySession()
        try {
            await super.reconnect()
        } finally {
            this.leftSession = null
        }
    }

    protected isConnected (): boolean {
        return super.isConnected() || !!this.sftpOnlySession?.open
    }

    protected reconnectsByItself (): boolean {
        return this.profile.behaviorOnSessionEnd === 'auto' || super.reconnectsByItself()
    }

    /** After a failed connection: again later when only the network failed, else when the user says so. */
    private afterFailedConnection (error: Error): void {
        if (this.isDestroyed) {
            return
        }
        this.showConnectionError(error)
        if (this.networkFailed) {
            this.onConnectionFailed()
        } else if (this.frontend) {
            this.offerReconnection()
        }
    }

    private showConnectionError (error: Error): void {
        if (this.frontendIsReady) {
            this.write(colors.black.bgRed(' X ') + ' ' + colors.red(error.message) + '\r\n')
        }
    }

    /**
     * A failed connection is tried once more without a shared session. Not
     * after a refused login: that would send every refused password and key
     * again (switches lock accounts for that), or ask again after a cancel,
     * and not once the tab is closed.
     */
    private stopAfterFailedLogin (error: unknown): boolean {
        if (this.isDestroyed) {
            return true
        }
        if (!(error instanceof SSHLoginError)) {
            return false
        }
        if (!error.cancelled) {
            this.showConnectionError(error)
        }
        return true
    }

    async initializeSession (): Promise<void> {
        if (this.initializationPromise) {
            return this.initializationPromise
        }
        this.initializationPromise = (async () => {
            // Not sshSession: another tab can keep that one open
            if (this.isConnected()) {
                return
            }
            await super.initializeSession()
            if (this.startInSFTP) {
                try {
                    await this.initializeSftpOnlySession(true)
                } catch (error) {
                    if (this.stopAfterFailedLogin(error)) {
                        return
                    }
                    try {
                        await this.initializeSftpOnlySession(false)
                    } catch (e) {
                        console.error('SFTP-only session initialization failed', e)
                        this.afterFailedConnection(e)
                    }
                }
                return
            }
            try {
                await this.initializeSessionMaybeMultiplex(true)
            } catch (error) {
                if (this.stopAfterFailedLogin(error)) {
                    return
                }
                try {
                    await this.initializeSessionMaybeMultiplex(false)
                } catch (e) {
                    console.error('SSH session initialization failed', e)
                    this.afterFailedConnection(e)
                }
            }
        })().finally(() => {
            this.initializationPromise = null
        })
        return this.initializationPromise
    }

    showPortForwarding (): void {
        const modal = this.ngbModal.open(SSHPortForwardingModalComponent).componentInstance as SSHPortForwardingModalComponent
        modal.session = this.sshSession!
    }

    /**
     * Open the network-vendor snippet picker for the active session.
     *
     * Wired to:
     *  - the `ssh-snippets` hotkey (registered in hotkeys.ts)
     *  - the toolbar button on the SSH tab
     *
     * The modal reads the auto-detected platform via NetworkPlatformService
     * (keyed by SSHShellSession.platformSessionId) and lets the user pick
     * a curated command. We insert the chosen template at the prompt — we
     * intentionally DON'T append a newline so the user can review / tweak
     * before pressing Enter (these are mostly platform commands that
     * affect running config; surprise-execute would be hostile).
     */
    showSnippetPicker (): void {
        if (!this.session?.open) {
            return
        }
        const ref = this.ngbModal.open(NetworkSnippetsModalComponent, { size: 'lg' })
        const modal = ref.componentInstance as NetworkSnippetsModalComponent
        modal.sessionId = this.session.platformSessionId
        ref.result.then(
            (result: { snippet: NetworkSnippet } | null) => {
                if (!result?.snippet || !this.session?.open) {
                    return
                }
                // Stage the command at the prompt without auto-running it.
                this.session.write(Buffer.from(result.snippet.template))
                this.frontend?.focus()
            },
            () => { /* dismissed — no-op */ },
        )
    }

    /**
     * Open the SSH-specific help dialog. Same generic modal that
     * Telnet + Serial use; the content is defined in sshHelp.content.ts.
     */
    openHelp (): void {
        const ref = this.ngbModal.open(HelpModalComponent, { size: 'lg', scrollable: true })
        const modal = ref.componentInstance as HelpModalComponent
        modal.content = SSH_HELP_CONTENT
    }

    async canClose (): Promise<boolean> {
        if (!this.session?.open) {
            return true
        }
        if (!(this.profile.options.warnOnClose ?? this.config.store.ssh.warnOnClose)) {
            return true
        }
        return (await this.platform.showMessageBox(
            {
                type: 'warning',
                message: this.translate.instant(_('Disconnect from {host}?'), this.profile.options),
                buttons: [
                    this.translate.instant(_('Disconnect')),
                    this.translate.instant(_('Do not close')),
                ],
                defaultId: 0,
                cancelId: 1,
            },
        )).response === 0
    }

    /**
     * The connection a stopped SFTP transfer can go on with: null while there's
     * none, undefined when none will come (tab closed, disconnected by hand).
     */
    readonly sessionForTransfers = (): SSHSession|null|undefined => {
        if (this.isDestroyed || this.isDisconnectedByHand && !this.reconnecting) {
            return undefined
        }
        return this.sshSession?.open ? this.sshSession : null
    }

    async openSFTP (): Promise<void> {
        this.sftpPath = await this.session?.getWorkingDirectory() ?? this.sftpPath
        setTimeout(() => {
            this.sftpPanelVisible = true
        }, 100)
    }

    private startDurationTracking (): void {
        this.sessionStartTime = new Date()
        this.bytesReceived = 0
        this.bytesSent = 0
        this.stopDurationTracking()
        this.durationTimer = setInterval(() => {
            if (this.sessionStartTime && this.session?.open) {
                const elapsed = Date.now() - this.sessionStartTime.getTime()
                const h = Math.floor(elapsed / 3600000)
                const m = Math.floor((elapsed % 3600000) / 60000)
                const s = Math.floor((elapsed % 60000) / 1000)
                const duration = h > 0 ? `${h}h${m}m` : `${m}m${s}s`
                this.setTitle(`SSH: ${this.profile.options.user.trim()}@${this.profile.options.host.trim()} [${duration}]`)
            }
        }, 10000) // Update every 10 seconds
    }

    private stopDurationTracking (): void {
        if (this.durationTimer) {
            clearInterval(this.durationTimer)
            this.durationTimer = null
        }
    }

    private startHealthCheck (): void {
        this.connectionStale = false
        this.stopHealthCheck()
        const keepaliveMs = Math.min(Math.max(this.profile.options.keepaliveInterval ?? 5000, 1000), 60000)
        const staleThresholdMs = keepaliveMs * 3
        this.healthCheckTimer = setInterval(() => {
            if (this.session instanceof SSHShellSession && this.session.open) {
                this.connectionStale = Date.now() - this.session.lastDataTime > staleThresholdMs
            } else {
                this.connectionStale = false
            }
        }, 5000)
    }

    private stopHealthCheck (): void {
        this.connectionStale = false
        if (this.healthCheckTimer) {
            clearInterval(this.healthCheckTimer)
            this.healthCheckTimer = null
        }
    }

    getSessionDuration (): string {
        if (!this.sessionStartTime) {
            return ''
        }
        const elapsed = Date.now() - this.sessionStartTime.getTime()
        const h = Math.floor(elapsed / 3600000)
        const m = Math.floor((elapsed % 3600000) / 60000)
        return h > 0 ? `${h}h ${m}m` : `${m}m`
    }

    getFormattedBandwidth (): string {
        const format = (bytes: number) => {
            if (bytes < 1024) {return `${bytes}B`}
            if (bytes < 1048576) {return `${(bytes / 1024).toFixed(1)}KB`}
            return `${(bytes / 1048576).toFixed(1)}MB`
        }
        return `${format(this.bytesReceived)} / ${format(this.bytesSent)}`
    }

    protected isSessionExplicitlyTerminated (): boolean {
        return super.isSessionExplicitlyTerminated() ||
        this.recentInputs.charCodeAt(this.recentInputs.length - 1) === 4 ||
        this.recentInputs.endsWith('exit\r')
    }
}
