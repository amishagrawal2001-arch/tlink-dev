import * as fs from 'mz/fs'
import * as crypto from 'crypto'
import colors from 'ansi-colors'
import stripAnsi from 'strip-ansi'
import * as shellQuote from 'shell-quote'
import { Injector } from '@angular/core'
import { NgbModal } from '@ng-bootstrap/ng-bootstrap'
import { ConfigService, FileProvidersService, NotificationsService, PromptModalComponent, LogService, Logger, TranslateService, Platform, HostAppService, ProfilesService, readableSecret } from 'tlink-core'
import { Socket } from 'net'
import { merge, Subject, Observable } from 'rxjs'
import { HostKeyPromptModalComponent } from '../components/hostKeyPromptModal.component'
import { PasswordStorageService } from '../services/passwordStorage.service'
import { SSHKnownHostsService } from '../services/sshKnownHosts.service'
import { SFTPSession } from './sftp'
import { FileAccess, RemoteCommand, ShellFiles } from './shellFiles'
import { SSHAlgorithmType, SSHProfile, AutoPrivateKeyLocator, PortForwardType } from '../api'
import { ForwardedPort } from './forwards'
import { X11Socket } from './x11'
import { orderAlgorithms, preferKnownHostKeyTypes, supportedAlgorithms } from '../algorithms'
import { noFileAccessMessage, sftpNoReplyMessage } from '../sftpErrors'
import { authOrder, sortAuthMethods, wasRefused } from '../authOrder'
import { keepaliveSeconds } from '../connectionForm'
import * as russh from 'russh'

const WINDOWS_OPENSSH_AGENT_PIPE = '\\\\.\\pipe\\openssh-ssh-agent'

export interface Prompt {
    prompt: string
    echo?: boolean
}

type AuthMethod = {
    type: 'none'|'prompt-password'|'hostbased'
} | {
    type: 'keyboard-interactive',
    savedPassword?: string
} | {
    type: 'saved-password',
    password: string
} | {
    type: 'publickey'
    name: string
    contents: Buffer
} | {
    type: 'agent',
    kind: 'unix-socket',
    path: string
} | {
    type: 'agent',
    kind: 'named-pipe',
    path: string
} | {
    type: 'agent',
    kind: 'pageant',
}

function sshAuthTypeForMethod (m: AuthMethod): string {
    switch (m.type) {
        case 'none': return 'none'
        case 'hostbased': return 'hostbased'
        case 'prompt-password': return 'password'
        case 'saved-password': return 'password'
        case 'keyboard-interactive': return 'keyboard-interactive'
        case 'publickey': return 'publickey'
        case 'agent': return 'publickey'
    }
}

/** The server refused every login method, or the user cancelled. */
export class SSHLoginError extends Error {
    constructor (public readonly cancelled: boolean) {
        super('Authentication rejected')
    }
}

export class KeyboardInteractivePrompt {
    readonly responses: string[] = []

    private _resolve: (value: string[]) => void
    private _reject: (reason: any) => void
    readonly promise = new Promise<string[]>((resolve, reject) => {
        this._resolve = resolve
        this._reject = reject
    })

    constructor (
        public name: string,
        public instruction: string,
        public prompts: Prompt[],
    ) {
        this.responses = new Array(this.prompts.length).fill('')
    }

    isAPasswordPrompt (index: number): boolean {
        return this.prompts[index].prompt.toLowerCase().includes('password') && !this.prompts[index].echo
    }

    respond (): void {
        this._resolve(this.responses)
    }

    reject (): void {
        this._reject(new Error('Keyboard-interactive auth rejected'))
    }
}

/** The server didn't answer the SFTP request, neither yes nor no. */
class SftpTimeout extends Error { }

export class SSHSession {
    shell?: russh.Channel
    ssh: russh.SSHClient|russh.AuthenticatedSSHClient
    /**
     * Whether start() got as far as asking about the host key and hearing no, or
     * as a login. A failure after that must not be tried again by itself: it would
     * ask again, or send the password again (switches lock accounts for that).
     */
    pastNetwork = false
    sftp?: FileAccess
    private sftpOpening: Promise<FileAccess>|null = null
    forwardedPorts: ForwardedPort[] = []
    jumpChannel: russh.NewChannel|null = null
    savedPassword?: string
    /** A connection test: nothing about the connection is changed or saved. */
    testOnly = false
    /** For a test after "Forget", before the form is saved. */
    ignoreSavedPassword = false
    /** What was tried to log in and how it went, for the message when it fails. */
    authDiagnostics: string[] = []
    get serviceMessage$ (): Observable<string> { return this.serviceMessage }
    get keyboardInteractivePrompt$ (): Observable<KeyboardInteractivePrompt> { return this.keyboardInteractivePrompt }
    get willDestroy$ (): Observable<void> { return this.willDestroy }
    get banner$ (): Observable<string> { return this.bannerSubject }

    activePrivateKey: russh.KeyPair|null = null
    authUsername: string|null = null

    // Set when this session asks the server for agent / X11 forwarding. The
    // server can open those channels whenever it likes; without a request
    // they're refused, so it can't use the user's keys or display unasked.
    private agentForwardingRequested = false
    private x11ForwardingRequested = false

    open = false
    private destroyed = false

    private logger: Logger
    private refCount = 0
    private allAuthMethods: AuthMethod[] = []
    private serviceMessage = new Subject<string>()
    private keyboardInteractivePrompt = new Subject<KeyboardInteractivePrompt>()
    private willDestroy = new Subject<void>()
    private bannerSubject = new Subject<string>()

    private passwordStorage: PasswordStorageService
    private ngbModal: NgbModal
    private hostApp: HostAppService
    private notifications: NotificationsService
    private fileProviders: FileProvidersService
    private config: ConfigService
    private profilesService: ProfilesService
    private translate: TranslateService
    private knownHosts: SSHKnownHostsService
    private privateKeyImporters: AutoPrivateKeyLocator[]
    private previouslyDisconnected = false
    private passwordPromptPromise: Promise<{ value: string, remember: boolean }|null>|null = null
    private passwordPrompted = false
    private prePromptedPassword: string|null = null
    private shouldRememberProfile = false
    private authAborted = false
    private passwordPromptDismissed = false
    /** The server refused the saved password, rather than something else going wrong. */
    private savedPasswordRejected = false
    private activePasswordModal: any|null = null

    constructor (
        private injector: Injector,
        public profile: SSHProfile,
    ) {
        this.logger = injector.get(LogService).create(`ssh-${profile.options.host}-${profile.options.port}`)

        this.passwordStorage = injector.get(PasswordStorageService)
        this.ngbModal = injector.get(NgbModal)
        this.hostApp = injector.get(HostAppService)
        this.notifications = injector.get(NotificationsService)
        this.fileProviders = injector.get(FileProvidersService)
        this.config = injector.get(ConfigService)
        this.profilesService = injector.get(ProfilesService)
        this.translate = injector.get(TranslateService)
        this.knownHosts = injector.get(SSHKnownHostsService)
        this.privateKeyImporters = injector.get(AutoPrivateKeyLocator, [])

        this.willDestroy$.subscribe(() => {
            this.authAborted = true
            // Dismiss any active password modal
            if (this.activePasswordModal) {
                this.activePasswordModal.dismiss('aborted')
                this.activePasswordModal = null
            }
            // Cancel any pending password prompt promise
            this.passwordPromptPromise = null
            // Reject any active keyboard-interactive prompts
            this.keyboardInteractivePrompt.complete()
            // Disconnect SSH client immediately
            this.safeDisconnect()
            // Stop port forwarding
            for (const port of this.forwardedPorts) {
                port.stopLocalListener()
            }
        })
    }

    private addPublicKeyAuthMethod (name: string, contents: Buffer) {
        this.allAuthMethods.push({
            type: 'publickey',
            name,
            contents,
        })
    }

    async init (): Promise<void> {
        // Load saved password from config store (handles stale profile objects from tab recovery)
        const savedPassword = this.ignoreSavedPassword ? null : await this.passwordStorage.loadPassword(this.profile)

        this.allAuthMethods = [{ type: 'none' }]
        this.authDiagnostics = []
        if (!this.profile.options.auth || this.profile.options.auth === 'publicKey') {
            if (this.profile.options.privateKeys?.length) {
                for (let pk of this.profile.options.privateKeys) {
                    // eslint-disable-next-line @typescript-eslint/init-declarations
                    let contents: Buffer
                    pk = pk.replace('%h', this.profile.options.host)
                    pk = pk.replace('%r', this.profile.options.user)
                    try {
                        contents = await this.fileProviders.retrieveFile(pk)
                    } catch (error) {
                        this.emitServiceMessage(colors.bgYellow.yellow.black(' ! ') + ` Could not load private key ${pk}: ${error}`)
                        continue
                    }

                    this.addPublicKeyAuthMethod(pk, contents)
                }
            } else {
                for (const importer of this.privateKeyImporters) {
                    for (const [name, contents] of await importer.getKeys()) {
                        this.addPublicKeyAuthMethod(name, contents)
                    }
                }
            }
            if (this.profile.options.auth && !this.allAuthMethods.some(x => x.type === 'publickey')) {
                this.authDiagnostics.push('publickey: no private key to try')
            }
        }

        if (!this.profile.options.auth || this.profile.options.auth === 'agent') {
            const spec = await this.getAgentConnectionSpec()
            if (!spec) {
                // With Auto, a computer without an agent is nothing to report.
                if (this.profile.options.auth) {
                    this.emitServiceMessage(colors.bgYellow.yellow.black(' ! ') + ` Agent auth selected, but no running Agent process is found`)
                    this.authDiagnostics.push('agent: none is running on this computer')
                }
            } else {
                this.allAuthMethods.push({
                    type: 'agent',
                    ...spec,
                })
            }
        }
        if (!this.profile.options.auth || this.profile.options.auth === 'password') {
            if (savedPassword) {
                this.allAuthMethods.push({ type: 'saved-password', password: savedPassword })
            }
        }
        if (!this.profile.options.auth || this.profile.options.auth === 'keyboardInteractive' || this.profile.options.auth === 'password') {
            if (savedPassword) {
                this.allAuthMethods.push({ type: 'keyboard-interactive', savedPassword })
            }
            this.allAuthMethods.push({ type: 'keyboard-interactive' })
        }
        if (!this.profile.options.auth || this.profile.options.auth === 'password') {
            this.allAuthMethods.push({ type: 'prompt-password' })
        }
        this.allAuthMethods.push({ type: 'hostbased' })

        this.allAuthMethods = sortAuthMethods(this.allAuthMethods, authOrder(this.profile.options))
    }

    private async populateStoredPasswordsForResolvedUsername (): Promise<void> {
        if (!this.authUsername || this.ignoreSavedPassword) {
            return
        }

        const storedPassword = await this.passwordStorage.loadPassword(this.profile, this.authUsername)
        if (!storedPassword) {
            // Debug: Log why password wasn't found
            this.logger.debug(`No saved password found for ${this.authUsername}@${this.profile.options.host}:${this.profile.options.port ?? 22}`)
            return
        }

        this.logger.debug(`Found saved password for ${this.authUsername}@${this.profile.options.host}:${this.profile.options.port ?? 22}`)

        if (!this.profile.options.auth || this.profile.options.auth === 'password') {
            const hasSavedPassword = this.allAuthMethods.some(method => method.type === 'saved-password' && method.password === storedPassword)
            if (!hasSavedPassword) {
                this.allAuthMethods.push({ type: 'saved-password', password: storedPassword })
            }
        }

        if (!this.profile.options.auth || this.profile.options.auth === 'keyboardInteractive' || this.profile.options.auth === 'password') {
            const existingSaved = this.allAuthMethods.find(method => method.type === 'keyboard-interactive' && method.savedPassword === storedPassword)
            if (!existingSaved) {
                const updatable = this.allAuthMethods.find(method => method.type === 'keyboard-interactive' && method.savedPassword === undefined)
                if (updatable && updatable.type === 'keyboard-interactive') {
                    updatable.savedPassword = storedPassword
                } else {
                    this.allAuthMethods.push({ type: 'keyboard-interactive', savedPassword: storedPassword })
                }
            }
        }
        this.allAuthMethods = sortAuthMethods(this.allAuthMethods, authOrder(this.profile.options))
    }

    private async getAgentConnectionSpec (): Promise<russh.AgentConnectionSpec|null> {
        if (this.hostApp.platform === Platform.Windows) {
            if (this.config.store.ssh.agentType === 'auto') {
                if (await fs.exists(WINDOWS_OPENSSH_AGENT_PIPE)) {
                    return {
                        kind: 'named-pipe',
                        path: WINDOWS_OPENSSH_AGENT_PIPE,
                    }
                } else if (russh.isPageantRunning()) {
                    return {
                        kind: 'pageant',
                    }
                }
            } else if (this.config.store.ssh.agentType === 'pageant') {
                return {
                    kind: 'pageant',
                }
            } else {
                return {
                    kind: 'named-pipe',
                    path: this.config.store.ssh.agentPath || WINDOWS_OPENSSH_AGENT_PIPE,
                }
            }
        } else if (process.env.SSH_AUTH_SOCK) {
            return {
                kind: 'unix-socket',
                path: process.env.SSH_AUTH_SOCK,
            }
        }
        return null
    }

    private promptForPassword (): Promise<{ value: string, remember: boolean }|null> {
        if (this.passwordPromptPromise) {
            // If there's already a pending prompt, check if it should be aborted
            if (this.isAuthAborted()) {
                // Cancel the existing promise and return null
                this.activePasswordModal?.dismiss?.('aborted')
                this.passwordPromptPromise = null
                this.activePasswordModal = null
                return Promise.resolve(null)
            }
            return this.passwordPromptPromise
        }
        if (this.isAuthAborted()) {
            return Promise.resolve(null)
        }
        // Note: passwordPrompted is now set in the caller before calling this method
        // to prevent race conditions where multiple prompts could be opened
        const modal = this.ngbModal.open(PromptModalComponent)
        this.activePasswordModal = modal
        const isEphemeralProfile = !this.profile.id
        if (isEphemeralProfile) {
            modal.componentInstance.prompt = `Password for ${this.profile.options.host}`
            modal.componentInstance.secondaryPrompt = 'Username'
            modal.componentInstance.secondaryPlaceholder = 'Username'
            // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- options.user is unset on quick-connect profiles
            modal.componentInstance.secondaryValue = this.authUsername ?? this.profile.options.user ?? ''
            modal.componentInstance.focusSecondary = !this.authUsername || this.authUsername === 'root'
        } else {
            modal.componentInstance.prompt = `Password for ${this.authUsername}@${this.profile.options.host}`
        }
        modal.componentInstance.password = true
        modal.componentInstance.showRememberCheckbox = true

        this.passwordPromptPromise = modal.result
            .then(res => {
                // Check authAborted after modal resolves
                if (this.isAuthAborted()) {
                    return null
                }
                // If user cancelled (res is null), mark as aborted to prevent retries
                if (!res) {
                    this.authAborted = true
                    this.passwordPromptDismissed = true
                }
                const enteredUsername = typeof res?.secondaryValue === 'string' ? res.secondaryValue.trim() : ''
                if (enteredUsername) {
                    this.authUsername = enteredUsername
                    if (!this.profile.id && this.authUsername) {
                        this.profile.options.user = this.authUsername
                    }
                    if (this.authUsername?.startsWith('$')) {
                        try {
                            const result = process.env[this.authUsername.slice(1)]
                            this.authUsername = result ?? this.authUsername
                        } catch {
                            this.authUsername = 'root'
                        }
                    }
                }
                return res ?? null
            })
            .catch(() => {
                // User dismissed the modal - abort authentication
                this.authAborted = true
                this.passwordPromptDismissed = true
                return null
            })
            .finally(() => {
                this.passwordPromptPromise = null
                this.activePasswordModal = null
            }) as Promise<{ value: string, remember: boolean }|null>

        return this.passwordPromptPromise
    }

    private async saveEphemeralProfileIfNeeded (): Promise<void> {
        if (!this.shouldRememberProfile || this.profile.id || this.testOnly) {
            return
        }
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- quick-connect profiles may lack fields
        const host = this.profile.options.host?.trim()
        const username = (this.authUsername ?? '').trim()
        if (!host || !username) {
            return
        }
        const port = this.profile.options.port ?? 22
        // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing, @typescript-eslint/no-unnecessary-condition -- an empty saved password falls back to the profile's
        const rememberedPassword = this.savedPassword || readableSecret(this.profile.options?.password) || undefined
        try {
            const existingProfiles = await this.profilesService.getProfiles({ includeBuiltin: false, clone: true })
            const existing = existingProfiles.find(p =>
                p.type === 'ssh' &&
                p.options?.host?.trim() === host &&
                // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- stored profiles may lack options
                (p.options?.port ?? 22) === port &&
                // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- stored profiles may lack options
                p.options?.user?.trim() === username,
            )
            if (existing) {
                // Profile already exists — persist password to it if we have one
                if (rememberedPassword && existing.id) {
                    this.profile.id = existing.id
                    await this.passwordStorage.savePassword(this.profile, rememberedPassword, username)
                }
                return
            }

            const newProfile: any = {
                name: `${username}@${host}:${port}`,
                type: 'ssh',
                options: {
                    host,
                    port,
                    user: username,
                    // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing -- '' means no password
                    password: rememberedPassword || undefined,
                },
            }
            await this.profilesService.newProfile(newProfile)
            // Sync the assigned ID back to this session's profile so future saves work
            if (newProfile.id) {
                this.profile.id = newProfile.id
            }
            await this.config.save()
        } catch (error) {
            this.logger.warn('Failed to save quick-connect profile', error)
        } finally {
            this.shouldRememberProfile = false
        }
    }

    async openSFTP (): Promise<SFTPSession> {
        if (!(this.ssh instanceof russh.AuthenticatedSSHClient)) {
            throw new Error('Cannot open SFTP session before auth')
        }
        // One channel for all who ask while it opens: after a reconnect that's
        // the panel and every transfer waiting to go on
        this.sftpOpening ??= this.openSharedSFTP().finally(() => { this.sftpOpening = null })
        const session = new SFTPSession(await this.sftpOpening, this.injector)
        this.willDestroy$.subscribe(() => { session.connectionEnded() })
        return session
    }

    private async openSharedSFTP (): Promise<FileAccess> {
        if (this.sftp) {
            return this.sftp
        }
        const timeoutMs = this.getSftpTimeoutMs()
        try {
            this.sftp = await this.openSftpWithTimeout(timeoutMs)
        } catch (error) {
            this.logger.warn('SFTP session open failed', error)
            if (error instanceof SftpTimeout) {
                throw error
            }
            // No SFTP service there: the shell can do the same
            this.sftp = await this.openShellFiles()
        }
        this.sftp.closed$.subscribe(() => {
            this.sftp = undefined
        })
        return this.sftp
    }

    private async openShellFiles (): Promise<FileAccess> {
        try {
            const files = await ShellFiles.open(() => this.newRemoteCommand())
            this.logger.info('No SFTP service on the server: using shell commands for files')
            return files
        } catch (error) {
            this.logger.warn('No file access through the shell either', error)
            throw new Error(noFileAccessMessage(this.profile.options.host, error.message))
        }
    }

    /** A channel to run one command on, without a terminal. */
    private async newRemoteCommand (): Promise<RemoteCommand> {
        const ssh = this.ssh as russh.AuthenticatedSSHClient
        const channel = await ssh.activateChannel(await ssh.openSessionChannel())
        return {
            data$: channel.data$,
            ended$: merge(channel.eof$, channel.closed$),
            start: command => channel.requestExec(command),
            write: data => channel.write(data),
            eof: () => channel.eof(),
            close: () => channel.close(),
        }
    }

    private getSftpTimeoutMs (): number {
        if (typeof this.profile.options.readyTimeout === 'number' && this.profile.options.readyTimeout > 0) {
            return this.profile.options.readyTimeout
        }
        return 15000
    }

    private async openSftpWithTimeout (timeoutMs: number): Promise<russh.SFTP> {
        const ssh = this.ssh as russh.AuthenticatedSSHClient
        let channel: russh.NewChannel | null = null
        let timedOut = false
        const openPromise = (async () => {
            channel = await ssh.openSessionChannel()
            return ssh.activateSFTP(channel)
        })()
        openPromise.catch(error => {
            if (timedOut) {
                this.logger.warn('SFTP open failed after timeout', error)
            }
        })
        const timeoutPromise = new Promise<russh.SFTP>((_, reject) => {
            const timer = setTimeout(() => {
                timedOut = true
                reject(new SftpTimeout(sftpNoReplyMessage(this.profile.options.host, timeoutMs)))
            }, timeoutMs)
            openPromise.finally(() => clearTimeout(timer)).catch(() => null)
        })
        try {
            return await Promise.race([openPromise, timeoutPromise])
        } catch (error) {
            // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- set inside openPromise, which TypeScript can't see
            if (channel) {
                await (channel as any).close?.().catch(() => null)
                await (channel as any).reject?.().catch(() => null)
            }
            throw error
        }
    }

    async start (): Promise<void> {
        await this.init()

        if (this.isAuthAborted()) {
            return
        }

        const t0 = Date.now()

        // The server takes the first entry of each list it supports: strongest
        // first (saved lists can predate that order), and host key types
        // already verified for this host ahead of the rest, so the server
        // shows the key that was checked before rather than an unknown one.
        const port = this.profile.options.port ?? 22
        const knownHosts: { host: string, port: number, type: string }[] = this.config.store.ssh.knownHosts ?? []
        const knownTypes = knownHosts.filter(x => x.host === this.profile.options.host && x.port === port).map(x => x.type)
        const preferredList = (key: SSHAlgorithmType): string[]|undefined => {
            const list: string[]|undefined = this.profile.options.algorithms?.[key]
            if (!list) {
                return undefined
            }
            const ordered = orderAlgorithms(key, list.filter(x => supportedAlgorithms[key].includes(x)))
            return key === SSHAlgorithmType.HOSTKEY ? preferKnownHostKeyTypes(ordered, knownTypes) : ordered
        }

        this.emitServiceMessage(colors.bgBlue.black(' 1/4 ') + ` Connecting to ${this.profile.options.host}:${this.profile.options.port ?? 22}...`)

        // eslint-disable-next-line @typescript-eslint/init-declarations
        let transport: russh.SshTransport
        if (this.profile.options.proxyCommand) {
            this.emitServiceMessage(colors.bgBlue.black(' Proxy command ') + ` Using ${this.profile.options.proxyCommand}`)

            // parse() can also return operator objects (|, &&). The proxy command runs
            // without a shell, so only a plain command line is supported here.
            const argv = shellQuote.parse(this.profile.options.proxyCommand) as string[]
            transport = await russh.SshTransport.newCommand(argv[0], argv.slice(1))
        } else if (this.jumpChannel) {
            transport = await russh.SshTransport.newSshChannel(this.jumpChannel.take())
            this.jumpChannel = null
        } else if (this.profile.options.socksProxyHost) {
            this.emitServiceMessage(colors.bgBlue.black(' Proxy ') + ` Using ${this.profile.options.socksProxyHost}:${this.profile.options.socksProxyPort}`)
            transport = await russh.SshTransport.newSocksProxy(
                this.profile.options.socksProxyHost,
                this.profile.options.socksProxyPort ?? 1080,
                this.profile.options.host,
                this.profile.options.port ?? 22,
            )
        } else if (this.profile.options.httpProxyHost) {
            this.emitServiceMessage(colors.bgBlue.black(' Proxy ') + ` Using ${this.profile.options.httpProxyHost}:${this.profile.options.httpProxyPort}`)
            transport = await russh.SshTransport.newHttpProxy(
                this.profile.options.httpProxyHost,
                this.profile.options.httpProxyPort ?? 8080,
                this.profile.options.host,
                this.profile.options.port ?? 22,
            )
        } else {
            transport = await russh.SshTransport.newSocket(`${this.profile.options.host.trim()}:${this.profile.options.port ?? 22}`)
        }

        if (this.isAuthAborted()) {
            void transport.close()
            return
        }

        this.emitServiceMessage(colors.bgBlue.black(' 1/4 ') + ` Connected (${Date.now() - t0}ms)`)

        const t1 = Date.now()
        this.emitServiceMessage(colors.bgBlue.black(' 2/4 ') + ' Key exchange...')

        this.ssh = await russh.SSHClient.connect(
            transport,
            async key => {
                if (this.isAuthAborted()) {
                    return false
                }
                if (!await this.verifyHostKey(key)) {
                    this.pastNetwork = true
                    return false
                }
                if (this.isAuthAborted()) {
                    return false
                }
                this.logger.info('Host key verified')
                return true
            },
            {
                preferred: {
                    ciphers: preferredList(SSHAlgorithmType.CIPHER),
                    kex: preferredList(SSHAlgorithmType.KEX),
                    mac: preferredList(SSHAlgorithmType.HMAC),
                    key: preferredList(SSHAlgorithmType.HOSTKEY),
                    compression: preferredList(SSHAlgorithmType.COMPRESSION),
                },
                keepaliveIntervalSeconds: keepaliveSeconds(this.profile.options.keepaliveInterval),
                keepaliveCountMax: this.profile.options.keepaliveCountMax,
                // Default to 30s so a stalled handshake (algo negotiation hung on a
                // legacy sshd, dead peer mid-kex) fails with a visible error instead
                // of leaving the user staring at "2/4 Key exchange..." forever.
                connectionTimeoutSeconds: this.profile.options.readyTimeout ? Math.round(this.profile.options.readyTimeout / 1000) : 30,
            },
        )

        this.emitServiceMessage(colors.bgBlue.black(' 2/4 ') + ` Key exchange complete (${Date.now() - t1}ms)`)

        if (this.isAuthAborted()) {
            this.safeDisconnect()
            return
        }

        this.ssh.banner$.subscribe(banner => {
            if (!this.profile.options.skipBanner) {
                this.bannerSubject.next(banner)
            }
        })

        this.previouslyDisconnected = false
        this.ssh.disconnect$.subscribe(() => {
            if (!this.previouslyDisconnected) {
                this.previouslyDisconnected = true
                // Let service messages drain
                setTimeout(() => {
                    this.destroy()
                })
            }
        })

        // Authentication
        this.pastNetwork = true

        if (this.isAuthAborted()) {
            this.safeDisconnect()
            return
        }

        this.authUsername ??= this.profile.options.user
        if (!this.authUsername) {
            if (this.isAuthAborted()) {
                this.safeDisconnect()
                return
            }
            const modal = this.ngbModal.open(PromptModalComponent)
            modal.componentInstance.prompt = `Username for ${this.profile.options.host}`
            try {
                const result = await modal.result.catch(() => null)
                this.authUsername = result?.value ?? null
            } catch {
                this.authUsername = 'root'
            }
            if (this.isAuthAborted()) {
                this.safeDisconnect()
                return
            }
        }

        if (this.authUsername?.startsWith('$')) {
            try {
                const result = process.env[this.authUsername.slice(1)]
                this.authUsername = result ?? this.authUsername
            } catch {
                this.authUsername = 'root'
            }
        }

        if (this.isAuthAborted()) {
            this.safeDisconnect()
            return
        }

        const isEphemeralProfile = !this.profile.id
        if (isEphemeralProfile && this.allAuthMethods.some(method => method.type === 'prompt-password')) {
            const currentUser = this.authUsername ?? ''
            if (!currentUser || currentUser === 'root') {
                // Pre-prompt credentials so we don't auth with a default username first
                this.passwordPrompted = true
                const promptResult = await this.promptForPassword()
                if (this.isAuthAborted() || !promptResult) {
                    this.safeDisconnect()
                    return
                }
                if (promptResult.remember) {
                    this.savedPassword = promptResult.value
                    this.shouldRememberProfile = true
                    this.passwordStorage.savePassword(this.profile, promptResult.value, this.authUsername ?? undefined).catch(e => {
                        this.logger.warn('Failed to eagerly save password', e)
                    })
                }
                this.prePromptedPassword = promptResult.value
            }
        }

        await this.populateStoredPasswordsForResolvedUsername()

        if (this.isAuthAborted()) {
            this.safeDisconnect()
            return
        }

        const t2 = Date.now()
        this.emitServiceMessage(colors.bgBlue.black(' 3/4 ') + ' Authenticating...')

        const authenticatedClient = await this.handleAuth()
        if (authenticatedClient) {
            this.ssh = authenticatedClient
            this.emitServiceMessage(colors.bgBlue.black(' 3/4 ') + ` Authenticated (${Date.now() - t2}ms)`)
        } else {
            this.safeDisconnect()
            // Only a password that was tried and refused: a closed tab, another
            // method or a connection test says nothing about it.
            if (this.savedPasswordRejected && !this.testOnly) {
                this.emitServiceMessage(this.translate.instant('The server rejected the saved password, so it was removed'))
                await this.passwordStorage.deletePassword(this.profile, this.authUsername ?? undefined)
            }
            throw new SSHLoginError(this.isAuthAborted())
        }

        // auth success

        if (this.savedPassword) {
            try {
                await this.passwordStorage.savePassword(this.profile, this.savedPassword, this.authUsername ?? undefined)
            } catch (error) {
                this.logger.warn('Failed to persist remembered SSH password', error)
                this.notifications.error('Failed to save the password')
            }
        }
        await this.saveEphemeralProfileIfNeeded()

        if (this.isAuthAborted()) {
            this.safeDisconnect()
            return
        }

        for (const fw of this.profile.options.forwardedPorts ?? []) {
            this.addPortForward(Object.assign(new ForwardedPort(), fw))
        }

        this.open = true
        this.emitServiceMessage(colors.bgGreen.black(' 4/4 ') + ` Session ready (total ${Date.now() - t0}ms)`)

        this.ssh.tcpChannelOpen$.subscribe(async event => {
            this.logger.info(`Incoming forwarded connection: ${event.clientAddress}:${event.clientPort} -> ${event.targetAddress}:${event.targetPort}`)

            if (!(this.ssh instanceof russh.AuthenticatedSSHClient) || this.destroyed) {
                return
            }

            // eslint-disable-next-line @typescript-eslint/init-declarations
            let channel: russh.Channel
            try {
                channel = await this.ssh.activateChannel(event.channel)
            } catch {
                return // Connection already closed
            }

            // Only a remote forward this session set up: a local forward on the
            // same address and port must not let the server reach its target.
            const forward = this.forwardedPorts.find(x => x.type === PortForwardType.Remote && x.port === event.targetPort && x.host === event.targetAddress)
            if (!forward) {
                this.emitServiceMessage(colors.bgRed.black(' X ') + ` Rejected incoming forwarded connection for unrecognized port ${event.targetAddress}:${event.targetPort}`)
                channel.close()
                return
            }

            const socket = new Socket()
            socket.connect(forward.targetPort, forward.targetAddress)
            socket.on('error', e => {
                // eslint-disable-next-line @typescript-eslint/no-base-to-string
                this.emitServiceMessage(colors.bgRed.black(' X ') + ` Could not forward the remote connection to ${forward.targetAddress}:${forward.targetPort}: ${e}`)
                channel.close()
            })
            channel.data$.subscribe(data => socket.write(data))
            socket.on('data', data => channel.write(Uint8Array.from(data)))
            channel.closed$.subscribe(() => socket.destroy())
            socket.on('close', () => channel.close())
            socket.on('connect', () => {
                this.logger.info('Connection forwarded')
            })
        })

        this.ssh.x11ChannelOpen$.subscribe(async event => {
            this.logger.info(`Incoming X11 connection from ${event.clientAddress}:${event.clientPort}`)
            const displaySpec = (this.config.store.ssh.x11Display || process.env.DISPLAY) ?? 'localhost:0'
            this.logger.debug(`Trying display ${displaySpec}`)

            if (!(this.ssh instanceof russh.AuthenticatedSSHClient) || this.destroyed) {
                return
            }

            // eslint-disable-next-line @typescript-eslint/init-declarations
            let channel: russh.Channel
            try {
                channel = await this.ssh.activateChannel(event.channel)
            } catch {
                return
            }

            if (!this.x11ForwardingRequested) {
                this.emitServiceMessage(colors.bgRed.black(' X ') + ' Refused an X11 connection from the server: X11 forwarding is off for this profile')
                await channel.close()
                return
            }

            const socket = new X11Socket()
            try {
                const x11Stream = await socket.connect(displaySpec)
                this.logger.info('Connection forwarded')

                channel.data$.subscribe(data => {
                    x11Stream.write(data)
                })
                x11Stream.on('data', data => {
                    channel.write(Uint8Array.from(data))
                })
                channel.closed$.subscribe(() => {
                    socket.destroy()
                })
                x11Stream.on('close', () => {
                    channel.close()
                })
            } catch (e) {
                // eslint-disable-next-line @typescript-eslint/no-base-to-string
                this.emitServiceMessage(colors.bgRed.black(' X ') + ` Could not connect to the X server: ${e}`)
                this.emitServiceMessage(`    NexTerm tried to connect to ${JSON.stringify(X11Socket.resolveDisplaySpec(displaySpec))} based on the DISPLAY environment var (${displaySpec})`)
                if (process.platform === 'win32') {
                    this.emitServiceMessage('    To use X forwarding, you need a local X server, e.g.:')
                    this.emitServiceMessage('    * VcXsrv: https://sourceforge.net/projects/vcxsrv/')
                    this.emitServiceMessage('    * Xming: https://sourceforge.net/projects/xming/')
                }
                channel.close()
            }
        })

        this.ssh.agentChannelOpen$.subscribe(async newChannel => {
            if (!(this.ssh instanceof russh.AuthenticatedSSHClient) || this.destroyed) {
                return
            }

            // eslint-disable-next-line @typescript-eslint/init-declarations
            let channel: russh.Channel
            try {
                channel = await this.ssh.activateChannel(newChannel)
            } catch {
                return
            }

            if (!this.agentForwardingRequested) {
                this.emitServiceMessage(colors.bgRed.black(' X ') + ' Refused the server\'s request to use your SSH agent: agent forwarding is off for this profile')
                await channel.close()
                return
            }

            const spec = await this.getAgentConnectionSpec()
            if (!spec) {
                await channel.close()
                return
            }

            const agent = await russh.SSHAgentStream.connect(spec)
            channel.data$.subscribe(data => agent.write(data))
            agent.data$.subscribe(data => channel.write(data), undefined, () => channel.close())
            channel.closed$.subscribe(() => agent.close())
        })
    }

    private async verifyHostKey (key: russh.SshPublicKey): Promise<boolean> {
        this.emitServiceMessage('Host key fingerprint:')
        this.emitServiceMessage(colors.white.bgBlack(` ${key.algorithm()} `) + colors.bgBlackBright(' ' + key.fingerprint() + ' '))
        if (!this.config.store.ssh.verifyHostKeys) {
            return true
        }
        const selector = {
            host: this.profile.options.host,
            port: this.profile.options.port ?? 22,
            type: key.algorithm(),
        }

        const keyDigest = crypto.createHash('sha256').update(key.bytes()).digest('base64')

        const knownHost = this.knownHosts.getFor(selector)
        if (!knownHost || knownHost.digest !== keyDigest) {
            const modal = this.ngbModal.open(HostKeyPromptModalComponent)
            modal.componentInstance.selector = selector
            modal.componentInstance.digest = keyDigest
            return modal.result.catch(() => false)
        }
        return true
    }

    emitServiceMessage (msg: string): void {
        this.serviceMessage.next(msg)
        this.logger.info(stripAnsi(msg))
    }

    emitKeyboardInteractivePrompt (prompt: KeyboardInteractivePrompt): void {
        this.logger.info('Keyboard-interactive auth:', prompt.name, prompt.instruction)
        this.emitServiceMessage(colors.bgBlackBright(' ') + ` Keyboard-interactive auth requested: ${prompt.name}`)
        if (prompt.instruction) {
            for (const line of prompt.instruction.split('\n')) {
                this.emitServiceMessage(line)
            }
        }
        this.keyboardInteractivePrompt.next(prompt)
    }

    async handleAuth (): Promise<russh.AuthenticatedSSHClient|null> {
        const subscription = this.ssh.disconnect$.subscribe(() => {
            // Auto auth and >=3 keys found
            if (!this.profile.options.auth && this.allAuthMethods.filter(x => x.type === 'publickey').length >= 3) {
                this.emitServiceMessage('The server has disconnected during authentication.')
                this.emitServiceMessage('This may happen if too many private key authentication attemps are made.')
                this.emitServiceMessage('You can set the specific private key for authentication in the profile settings.')
            }
        })
        try {
            return await this._handleAuth()
        } finally {
            subscription.unsubscribe()
        }
    }

    private async _handleAuth (): Promise<russh.AuthenticatedSSHClient|null> {
        this.activePrivateKey = null
        const { authDiagnostics } = this

        if (!(this.ssh instanceof russh.SSHClient)) {
            throw new Error('Wrong state for auth handling')
        }

        if (!this.authUsername) {
            throw new Error('No username')
        }

        // 'none' is tried below, and hostbased logins aren't supported.
        let remainingMethods = this.allAuthMethods.filter(x => x.type !== 'none' && x.type !== 'hostbased')
        let methodsLeft: string[] = []

        function maybeSetRemainingMethods (r: russh.AuthFailure) {
            if (r.remainingMethods.length) {
                methodsLeft = r.remainingMethods
            }
        }

        if (this.prePromptedPassword) {
            const result = await this.ssh.authenticateWithPassword(this.authUsername, this.prePromptedPassword)
            this.prePromptedPassword = null
            if (this.isAuthAborted()) {
                return null
            }
            if (result instanceof russh.AuthenticatedSSHClient) {
                return result
            }
            authDiagnostics.push('password (pre-prompted): server rejected')
            maybeSetRemainingMethods(result)
            if (!this.isAuthAborted()) {
                this.passwordPrompted = false
            }
        } else {
            const noneResult = await this.ssh.authenticateNone(this.authUsername)
            if (this.isAuthAborted()) {
                return null
            }
            if (noneResult instanceof russh.AuthenticatedSSHClient) {
                return noneResult
            }
            maybeSetRemainingMethods(noneResult)
        }

        while (true) {
            if (this.isAuthAborted()) {
                return null
            }
            const m = methodsLeft
            const method = remainingMethods.find(x => m.length === 0 || m.includes(sshAuthTypeForMethod(x)))

            if (this.previouslyDisconnected || !method) {
                // Log methods that were never tried because server didn't offer them
                if (m.length > 0) {
                    for (const skipped of remainingMethods) {
                        if (!m.includes(sshAuthTypeForMethod(skipped))) {
                            authDiagnostics.push(`${skipped.type}: skipped, not offered by server`)
                        }
                    }
                }
                if (!this.isAuthAborted() && authDiagnostics.length > 0) {
                    this.emitServiceMessage(colors.bgRed.black(' Auth ') + ' Authentication failed. Methods attempted:')
                    for (const diag of authDiagnostics) {
                        this.emitServiceMessage(colors.dim('  \u2192 ') + diag)
                    }
                    if (methodsLeft.length > 0) {
                        this.emitServiceMessage(colors.dim('  Server accepted methods: ') + methodsLeft.join(', '))
                    }
                }
                return null
            }

            remainingMethods = remainingMethods.filter(x => x !== method)

            if (method.type === 'saved-password') {
                if (this.isAuthAborted()) {
                    return null
                }
                this.emitServiceMessage(this.translate.instant('Using saved password'))
                const result = await this.ssh.authenticateWithPassword(this.authUsername, method.password)
                if (this.isAuthAborted()) {
                    return null
                }
                if (result instanceof russh.AuthenticatedSSHClient) {
                    return result
                }
                this.savedPasswordRejected ||= wasRefused(result.remainingMethods, 'password')
                authDiagnostics.push('password (saved): server rejected')
                maybeSetRemainingMethods(result)
            }
            if (method.type === 'prompt-password') {
                // If we've already prompted or aborted, skip password authentication
                if (this.passwordPrompted || this.isAuthAborted()) {
                    authDiagnostics.push('password (prompt): skipped, already prompted')
                    continue
                }
                // Mark as prompted BEFORE showing the modal to prevent race conditions
                this.passwordPrompted = true
                const promptResult = await this.promptForPassword()
                // Check authAborted immediately after prompt returns
                if (this.isAuthAborted()) {
                    return null
                }
                if (promptResult) {
                    if (promptResult.remember) {
                        this.savedPassword = promptResult.value
                        this.shouldRememberProfile = true
                        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- the prompt may have set authUsername
                        this.passwordStorage.savePassword(this.profile, promptResult.value, this.authUsername ?? undefined).catch(e => {
                            this.logger.warn('Failed to eagerly save password', e)
                        })
                    }
                    const result = await this.ssh.authenticateWithPassword(this.authUsername, promptResult.value)
                    if (result instanceof russh.AuthenticatedSSHClient) {
                        return result
                    }
                    authDiagnostics.push('password (entered): server rejected')
                    maybeSetRemainingMethods(result)
                    // If authentication failed, reset passwordPrompted to allow retry with new password
                    // But only if auth wasn't aborted
                    if (!this.isAuthAborted()) {
                        this.passwordPrompted = false
                    }
                } else {
                    // User cancelled the password prompt - abort authentication immediately
                    this.authAborted = true
                    // Remove password methods from remaining methods to prevent retries
                    remainingMethods = remainingMethods.filter(x => x.type !== 'prompt-password' && x.type !== 'saved-password')
                    // Disconnect SSH to stop any ongoing authentication attempts
                    this.safeDisconnect()
                    return null
                }
            }
            if (method.type === 'publickey') {
                if (this.isAuthAborted()) {
                    return null
                }
                try {
                    const key = await this.loadPrivateKey(method.name, method.contents)
                    if (this.isAuthAborted()) {
                        return null
                    }
                    this.emitServiceMessage(`Trying private key: ${method.name}`)
                    const result = await this.ssh.authenticateWithKeyPair(this.authUsername, key, null)
                    if (this.isAuthAborted()) {
                        return null
                    }
                    if (result instanceof russh.AuthenticatedSSHClient) {
                        return result
                    }
                    authDiagnostics.push(`publickey: server rejected key ${method.name}`)
                    maybeSetRemainingMethods(result)
                } catch (e) {
                    if (this.isAuthAborted()) {
                        return null
                    }
                    authDiagnostics.push(`publickey: failed to load ${method.name}: ${e}`)
                    this.emitServiceMessage(colors.bgYellow.yellow.black(' ! ') + ` Failed to load private key ${method.name}: ${e}`)
                    continue
                }
            }
            if (method.type === 'keyboard-interactive') {
                if ((this.passwordPrompted || this.isAuthAborted()) && !method.savedPassword) {
                    // Avoid double-prompting the user if we've already shown a password dialog
                    authDiagnostics.push('keyboard-interactive: skipped, already prompted')
                    continue
                }
                let kiAuthFailed = false
                let answeredWithSavedPassword = false
                let state: russh.AuthenticatedSSHClient|russh.KeyboardInteractiveAuthenticationState = await this.ssh.startKeyboardInteractiveAuthentication(this.authUsername)

                while (true) {
                    if (state.state === 'failure') {
                        kiAuthFailed = true
                        this.savedPasswordRejected ||= answeredWithSavedPassword && wasRefused(state.remainingMethods, 'keyboard-interactive')
                        maybeSetRemainingMethods(state)
                        break
                    }

                    const prompts = state.prompts()

                    let responses: string[] = []
                    // OpenSSH can send a k-i request without prompts
                    // just respond ok to it
                    if (prompts.length > 0) {
                        const prompt = new KeyboardInteractivePrompt(
                            state.name,
                            state.instructions,
                            state.prompts(),
                        )

                        let shouldPromptUser = true
                        if (method.savedPassword) {
                            // eslint-disable-next-line max-depth
                            for (let i = 0; i < prompt.prompts.length; i++) {
                                // eslint-disable-next-line max-depth
                                if (prompt.isAPasswordPrompt(i)) {
                                    prompt.responses[i] = method.savedPassword
                                }
                            }
                            // If all prompts are password prompts, auto-respond using the saved password
                            const hasNonPasswordPrompt = prompt.prompts.some((_, i) => !prompt.isAPasswordPrompt(i))
                            if (!hasNonPasswordPrompt) {
                                shouldPromptUser = false
                            }
                        }

                        if (shouldPromptUser) {
                            this.emitKeyboardInteractivePrompt(prompt)
                        } else {
                            ({ responses } = prompt)
                            answeredWithSavedPassword = true
                            this.emitServiceMessage(this.translate.instant('Using saved password'))
                        }

                        try {
                            if (shouldPromptUser) {
                                // eslint-disable-next-line @typescript-eslint/await-thenable
                                responses = await prompt.promise
                                // Check authAborted after prompt resolves
                                if (this.isAuthAborted()) {
                                    return null
                                }
                            }
                        } catch {
                            break // this loop
                        }
                    }

                    if (this.isAuthAborted()) {
                        return null
                    }

                    state = await this.ssh.continueKeyboardInteractiveAuthentication(responses)

                    if (this.isAuthAborted()) {
                        return null
                    }

                    if (state instanceof russh.AuthenticatedSSHClient) {
                        return state
                    }
                }
                if (kiAuthFailed) {
                    authDiagnostics.push(`keyboard-interactive${answeredWithSavedPassword ? ' (saved password)' : ''}: server rejected`)
                }
            }
            if (method.type === 'agent') {
                if (this.isAuthAborted()) {
                    return null
                }
                try {
                    const result = await this.ssh.authenticateWithAgent(this.authUsername, method)
                    if (this.isAuthAborted()) {
                        return null
                    }
                    if (result instanceof russh.AuthenticatedSSHClient) {
                        return result
                    }
                    authDiagnostics.push('agent: server accepted none of its keys (the agent may have none)')
                    maybeSetRemainingMethods(result)
                } catch (e) {
                    if (this.isAuthAborted()) {
                        return null
                    }
                    authDiagnostics.push(`agent: ${e}`)
                    this.emitServiceMessage(colors.bgYellow.yellow.black(' ! ') + ` Failed to authenticate using agent: ${e}`)
                    continue
                }
            }
        }
        return null
    }

    async addPortForward (fw: ForwardedPort): Promise<void> {
        if (fw.type === PortForwardType.Local || fw.type === PortForwardType.Dynamic) {
            // eslint-disable-next-line @typescript-eslint/max-params -- the listener API's callback signature
            await fw.startLocalListener(async (accept, reject, sourceAddress, sourcePort, targetAddress, targetPort) => {
                this.logger.info(`New connection on ${fw}`)
                if (!(this.ssh instanceof russh.AuthenticatedSSHClient) || this.destroyed) {
                    this.logger.error(`Connection while unauthenticated or destroyed on ${fw}`)
                    reject()
                    return
                }
                // eslint-disable-next-line @typescript-eslint/init-declarations
                let channel: russh.Channel
                try {
                    channel = await this.ssh.activateChannel(await this.ssh.openTCPForwardChannel({
                        addressToConnectTo: targetAddress,
                        portToConnectTo: targetPort,
                        originatorAddress: sourceAddress ?? '127.0.0.1',
                        originatorPort: sourcePort ?? 0,
                    }))
                } catch (err) {
                    // Reported here; nothing awaits this listener callback, so
                    // rethrowing only produced an unhandled rejection.
                    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- may change while the channel opens
                    if (!this.destroyed) {
                        this.emitServiceMessage(colors.bgRed.black(' X ') + ` Remote has rejected the forwarded connection to ${targetAddress}:${targetPort} via ${fw}: ${err}`)
                    }
                    reject()
                    return
                }
                const socket = accept()
                channel.data$.subscribe(data => socket.write(data))
                socket.on('data', data => channel.write(Uint8Array.from(data)))
                channel.closed$.subscribe(() => socket.destroy())
                socket.on('close', () => channel.close())
            }).then(() => {
                this.emitServiceMessage(colors.bgGreen.black(' -> ') + ` Forwarded ${fw}`)
                this.forwardedPorts.push(fw)
            }).catch(e => {
                this.emitServiceMessage(colors.bgRed.black(' X ') + ` Failed to forward port ${fw}: ${e}`)
                throw e
            })
        }
        if (fw.type === PortForwardType.Remote) {
            if (!(this.ssh instanceof russh.AuthenticatedSSHClient)) {
                throw new Error('Cannot add remote port forward before auth')
            }
            try {
                await this.ssh.forwardTCPPort(fw.host, fw.port)
            } catch (err) {
                // eslint-disable-next-line @typescript-eslint/no-base-to-string
                this.emitServiceMessage(colors.bgRed.black(' X ') + ` Remote rejected port forwarding for ${fw}: ${err}`)
                return
            }
            this.emitServiceMessage(colors.bgGreen.black(' <- ') + ` Forwarded ${fw}`)
            this.forwardedPorts.push(fw)
        }
    }

    async removePortForward (fw: ForwardedPort): Promise<void> {
        if (fw.type === PortForwardType.Local || fw.type === PortForwardType.Dynamic) {
            fw.stopLocalListener()
            this.forwardedPorts = this.forwardedPorts.filter(x => x !== fw)
        }
        if (fw.type === PortForwardType.Remote) {
            if (!(this.ssh instanceof russh.AuthenticatedSSHClient)) {
                throw new Error('Cannot remove remote port forward before auth')
            }
            this.ssh.stopForwardingTCPPort(fw.host, fw.port)
            this.forwardedPorts = this.forwardedPorts.filter(x => x !== fw)
        }
        this.emitServiceMessage(`Stopped forwarding ${fw}`)
    }

    /**
     * The cancel handlers set authAborted while auth awaits a prompt or the
     * server; reading it through a method keeps TypeScript from narrowing
     * `this.authAborted` to false after an earlier check.
     */
    private isAuthAborted (): boolean {
        return this.authAborted
    }

    private safeDisconnect (): void {
        try {
            // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- called before the client connects too
            const p = this.ssh?.disconnect()
            // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition, @typescript-eslint/no-misused-promises -- disconnect() may return nothing
            if (p && typeof p.catch === 'function') {
                p.catch(() => { /* already disconnected */ })
            }
        } catch {
            // already disconnected
        }
    }

    async destroy (): Promise<void> {
        if (this.destroyed) {
            return
        }
        this.destroyed = true
        this.logger.info('Destroying')
        this.open = false
        this.willDestroy.next()
        this.willDestroy.complete()
        this.serviceMessage.complete()
        this.safeDisconnect()
    }

    async openShellChannel (options: { x11: boolean, terminal?: string, columns?: number, rows?: number }): Promise<russh.Channel> {
        if (!(this.ssh instanceof russh.AuthenticatedSSHClient)) {
            throw new Error('Cannot open shell channel before auth')
        }
        const ch = await this.ssh.activateChannel(await this.ssh.openSessionChannel())
        await ch.requestPTY(options.terminal ?? 'xterm-256color', {
            columns: options.columns ?? 80,
            rows: options.rows ?? 24,
            pixHeight: 0,
            pixWidth: 0,
        })
        if (options.x11) {
            this.x11ForwardingRequested = true
            await ch.requestX11Forwarding({
                singleConnection: false,
                authProtocol: 'MIT-MAGIC-COOKIE-1',
                authCookie: crypto.randomBytes(16).toString('hex'),
                screenNumber: 0,
            })
        }
        if (this.profile.options.agentForward) {
            this.agentForwardingRequested = true
            await ch.requestAgentForwarding()
        }
        await ch.requestShell()
        return ch
    }

    async loadPrivateKey (name: string, privateKeyContents: Buffer): Promise<russh.KeyPair> {
        this.activePrivateKey = await this.loadPrivateKeyWithPassphraseMaybe(privateKeyContents.toString())
        return this.activePrivateKey
    }

    async loadPrivateKeyWithPassphraseMaybe (privateKey: string): Promise<russh.KeyPair> {
        const keyHash = crypto.createHash('sha512').update(privateKey).digest('hex')

        privateKey = privateKey.replaceAll('EC PRIVATE KEY', 'PRIVATE KEY')

        let triedSavedPassphrase = false
        let passphrase: string|null = null
        while (true) {
            try {
                return await russh.KeyPair.parse(privateKey, passphrase ?? undefined)
            } catch (e) {
                if (!triedSavedPassphrase) {
                    passphrase = await this.passwordStorage.loadPrivateKeyPassword(keyHash)
                    triedSavedPassphrase = true
                    continue
                }
                if ([
                    'Error: Keys(KeyIsEncrypted)',
                    'Error: Keys(SshKey(Ppk(Encrypted)))',
                    'Error: Keys(SshKey(Ppk(IncorrectMac)))',
                    'Error: Keys(SshKey(Crypto))',
                ].includes(e.toString())) {
                    await this.passwordStorage.deletePrivateKeyPassword(keyHash)

                    const modal = this.ngbModal.open(PromptModalComponent)
                    modal.componentInstance.prompt = 'Private key passphrase'
                    modal.componentInstance.password = true
                    modal.componentInstance.showRememberCheckbox = true

                    const result = await modal.result.catch(() => {
                        throw new Error('Passphrase prompt cancelled')
                    })

                    passphrase = result?.value
                    if (passphrase && result.remember) {
                        this.passwordStorage.savePrivateKeyPassword(keyHash, passphrase)
                    }
                } else {
                    this.notifications.error('Could not read the private key', e.toString())
                    throw e
                }
            }
        }
    }

    ref (): void {
        this.refCount++
    }

    unref (): void {
        this.refCount--
        if (this.refCount === 0) {
            this.destroy()
        }
    }

    wasPasswordPromptDismissed (): boolean {
        return this.passwordPromptDismissed
    }
}
