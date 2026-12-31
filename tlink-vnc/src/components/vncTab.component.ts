import { createHash } from 'crypto'
import { AfterViewInit, Component, ElementRef, HostListener, Injector, NgZone, OnDestroy, ViewChild } from '@angular/core'
import { marker as _ } from '@biesbjerg/ngx-translate-extract-marker'
import { Observable, Subscription } from 'rxjs'
import { BaseTabComponent, GetRecoveryTokenOptions, HotkeysService, NotificationsService, PlatformService, RecoveryToken, TranslateService } from 'tlink-core'
import { addressOf, VNCProfile, VNCScaling } from '../api'
import { Credentials, VNCClient } from '../client/vncClient'
import { VNCLinkService } from '../services/link.service'
import { VNCPasswordStorageService } from '../services/passwordStorage.service'

type State = 'connecting' | 'login' | 'key' | 'connected' | 'ended'

/** Nothing heard from the other computer for so long: it is stuck, or no VNC server. */
const SILENCE = 20000
const RECONNECT_AFTER = 3000
const RECONNECTS_IN_A_ROW = 5

/** @hidden */
@Component({
    standalone: false,
    selector: 'vnc-tab',
    templateUrl: './vncTab.component.pug',
    styleUrls: ['./vncTab.component.scss'],
})
export class VNCTabComponent extends BaseTabComponent implements AfterViewInit, OnDestroy {
    @ViewChild('screen', { 'static': true }) screen: ElementRef<HTMLElement>

    profile: VNCProfile
    state: State = 'connecting'
    waiting = ''
    message: string | null = null
    address = ''
    /** Name of the SSH profile it goes through. */
    via: string | null = null
    viewOnly = false
    scaling: VNCScaling = 'fit'
    fullscreen = false
    client: VNCClient | null = null

    asks: ('username' | 'password')[] = []
    username = ''
    password = ''
    remember = false

    fingerprint = ''
    keyChanged = false

    /** What was given in the form, saved once it worked. */
    private given: Credentials | null = null
    /** After a refused login the saved password isn't tried again. */
    private askAgain = false
    private subscriptions = new Subscription()
    private silence: ReturnType<typeof setTimeout> | null = null
    private again: ReturnType<typeof setTimeout> | null = null
    private reconnects = 0
    /** The clipboard as both sides know it. */
    private clipboard: string | null = null

    private zone: NgZone
    private platform: PlatformService
    private translate: TranslateService
    private notifications: NotificationsService
    private links: VNCLinkService
    private passwords: VNCPasswordStorageService

    constructor (injector: Injector, private element: ElementRef<HTMLElement>) {
        super(injector)
        this.zone = injector.get(NgZone)
        this.platform = injector.get(PlatformService)
        this.translate = injector.get(TranslateService)
        this.notifications = injector.get(NotificationsService)
        this.links = injector.get(VNCLinkService)
        this.passwords = injector.get(VNCPasswordStorageService)
        this.subscribeUntilDestroyed(injector.get(HotkeysService).hotkey$, hotkey => {
            if (hotkey === 'restart-vnc-session' && this.hasFocus) {
                this.disconnect()
                void this.connect()
            }
        })
        this.subscribeUntilDestroyed(this.focused$, () => this.client?.focus())
        this.subscribeUntilDestroyed(this.blurred$, () => this.client?.blur())
    }

    ngAfterViewInit (): void {
        const { options } = this.profile
        this.viewOnly = options.viewOnly
        this.scaling = options.scaling
        this.username = options.user
        // Not while the window is still being drawn.
        setTimeout(() => {
            this.setTitle(this.profile.name || `VNC: ${addressOf(options)}`)
            void this.connect()
        })
    }

    ngOnDestroy (): void {
        this.stop()
        super.ngOnDestroy()
    }

    async connect (): Promise<void> {
        this.stop()
        const { options } = this.profile
        const client = this.client = new VNCClient()
        const isCurrent = () => this.client === client
        this.address = addressOf({ ...options, host: options.host || '127.0.0.1' })
        this.message = null
        this.state = 'connecting'
        this.setProgress(0.5)
        try {
            const sshProfile = this.links.sshProfileOf(this.profile)
            this.via = sshProfile?.name ?? null
            this.waiting = this.via
                ? this.translate.instant(_('Connecting to {address} through {via}…'), { address: this.address, via: this.via })
                : this.translate.instant(_('Connecting to {address}…'), { address: this.address })
            const credentials: Credentials = {}
            if (!this.askAgain) {
                const saved = await this.passwords.load(this.profile).catch(() => null) // the keychain may refuse; then it asks
                if (saved) {
                    Object.assign(credentials, options.user ? { username: options.user } : {}, { password: saved })
                }
            }
            const link = await this.links.open(this.profile)
            if (!isCurrent()) { // cancelled meanwhile
                link.close()
                return
            }
            this.listen(client)
            this.watchSilence()
            await client.open(link, this.screen.nativeElement, { ...options, viewOnly: this.viewOnly, scaling: this.scaling, credentials })
        } catch (error) {
            if (isCurrent()) {
                this.ended(error instanceof Error ? error.message : String(error))
            }
        }
    }

    private listen (client: VNCClient): void {
        this.subscriptions = new Subscription()
        // The network reports outside of Angular, which then doesn't redraw the tab.
        const on = <T>(event$: Observable<T>, handler: (value: T) => void) => {
            this.subscriptions.add(event$.subscribe(value => this.zone.run(() => handler(value))))
        }
        on(client.credentialsNeeded$, types => {
            this.quiet()
            this.asks = types.filter(x => ['username', 'password'].includes(x))
            this.message = this.askAgain ? this.message : null
            this.state = 'login'
            this.setProgress(null)
        })
        on(client.serverKey$, key => this.showKey(key))
        on(client.connected$, () => void this.connected())
        on(client.name$, name => {
            if (!this.profile.name) {
                this.setTitle(`VNC: ${name}`)
            }
        })
        on(client.clipboard$, text => {
            if (this.profile.options.clipboard && text !== this.clipboard) {
                this.clipboard = text
                this.platform.setClipboard({ text })
            }
        })
        on(client.ended$, ({ reason, clean }) => {
            const wasConnected = this.state === 'connected'
            this.askAgain = client.loginFailed
            if (client.loginFailed) {
                this.given = null
            }
            this.ended(reason)
            const behavior = this.profile.behaviorOnSessionEnd
            if (wasConnected && clean && behavior === 'close') {
                this.destroy()
            } else if (wasConnected && behavior === 'reconnect' && this.reconnects < RECONNECTS_IN_A_ROW) {
                this.reconnects++
                this.message = `${reason} ${this.translate.instant(_('Connecting again…'))}`
                this.again = setTimeout(() => void this.connect(), RECONNECT_AFTER)
            }
        })
    }

    private async connected (): Promise<void> {
        this.quiet()
        this.state = 'connected'
        this.askAgain = false
        this.setProgress(null)
        const { given } = this
        this.given = null
        // A connection that holds isn't one of those that drop at once.
        this.again = setTimeout(() => { this.reconnects = 0 }, 30000)
        if (this.hasFocus) {
            setTimeout(() => this.client?.focus())
        }
        this.sendClipboard()
        if (given?.password && this.remember) {
            try {
                if (given.username && given.username !== this.profile.options.user) {
                    this.rememberUser(given.username)
                }
                await this.passwords.save(this.profile, given.password)
            } catch (error) {
                this.notifications.error(this.translate.instant(_('The password could not be saved')), error instanceof Error ? error.message : String(error))
            }
        }
        this.password = ''
    }

    /** Without it the saved password wouldn't be found again. */
    private rememberUser (user: string): void {
        this.profile.options.user = user
        const saved = (this.config.store.profiles as VNCProfile[]).find(x => x.id === this.profile.id)
        if (saved) {
            saved.options.user = user
            void this.config.save()
        }
    }

    get canLogIn (): boolean {
        return this.asks.every(x => x === 'username' ? this.username : this.password)
    }

    logIn (): void {
        this.given = { username: this.asks.includes('username') ? this.username : undefined, password: this.password }
        this.state = 'connecting'
        this.message = null
        // No time limit here: someone may have to allow it over there.
        this.waiting = this.translate.instant(_('Waiting for the other computer. Someone there may have to allow it…'))
        this.client?.sendCredentials(this.given)
    }

    private showKey (key: Uint8Array): void {
        this.quiet()
        this.fingerprint = 'SHA256:' + createHash('sha256').update(key).digest('base64').replace(/=+$/, '')
        const known = this.config.store.vnc.knownServers[this.keyName]
        if (known === this.fingerprint) {
            this.client?.acceptServer()
            return
        }
        this.keyChanged = !!known
        this.state = 'key'
        this.setProgress(null)
    }

    acceptKey (): void {
        this.config.store.vnc.knownServers = { ...this.config.store.vnc.knownServers, [this.keyName]: this.fingerprint }
        void this.config.save()
        this.state = 'connecting'
        this.client?.acceptServer()
    }

    private get keyName (): string {
        const { host, port, sshProfile } = this.profile.options
        return `${host}:${port}${sshProfile ? ` via ${sshProfile}` : ''}`
    }

    toggleViewOnly (): void {
        this.viewOnly = !this.viewOnly
        this.client?.setViewOnly(this.viewOnly)
        this.client?.focus()
    }

    setScaling (scaling: VNCScaling): void {
        this.scaling = scaling
        this.client?.setScaling(scaling)
        this.client?.focus()
    }

    sendCtrlAltDel (): void {
        this.client?.sendCtrlAltDel()
        this.client?.focus()
    }

    async toggleFullscreen (): Promise<void> {
        if (document.fullscreenElement) {
            await document.exitFullscreen()
        } else {
            await this.element.nativeElement.requestFullscreen()
            // Escape goes to the other computer; holding it leaves full screen.
            await (navigator as any).keyboard?.lock?.(['Escape']).catch(() => undefined)
        }
        this.client?.focus()
    }

    @HostListener('document:fullscreenchange')
    onFullscreenChange (): void {
        this.fullscreen = document.fullscreenElement === this.element.nativeElement
        if (!this.fullscreen) {
            (navigator as any).keyboard?.unlock?.()
        }
    }

    /** What was copied elsewhere goes along when the user comes back to this screen. */
    @HostListener('focusin')
    @HostListener('window:focus')
    sendClipboard (): void {
        if (!this.hasFocus || this.state !== 'connected' || this.viewOnly || !this.profile.options.clipboard) {
            return
        }
        const text = this.platform.readClipboard()
        if (text && text !== this.clipboard) {
            this.clipboard = text
            this.client?.sendClipboard(text)
        }
    }

    disconnect (): void {
        this.stop()
        this.ended(null)
    }

    /** Ends the connection without a word. */
    private stop (): void {
        this.quiet()
        if (this.again) {
            clearTimeout(this.again)
            this.again = null
        }
        this.subscriptions.unsubscribe()
        this.client?.close()
        this.client = null
        if (this.fullscreen) {
            void document.exitFullscreen()
        }
    }

    private ended (reason: string | null): void {
        this.quiet()
        this.client = null
        this.state = 'ended'
        this.message = reason
        this.setProgress(null)
    }

    private watchSilence (): void {
        this.silence = setTimeout(() => {
            this.stop()
            this.ended(this.translate.instant(_('{address} took the connection but says nothing. Is this the port of a VNC server?'), { address: this.address }))
        }, SILENCE)
    }

    private quiet (): void {
        if (this.silence) {
            clearTimeout(this.silence)
            this.silence = null
        }
    }

    async getRecoveryToken (_options?: GetRecoveryTokenOptions): Promise<RecoveryToken | null> {
        return {
            type: 'app:vnc-tab',
            profile: this.profile,
        }
    }

    async canClose (): Promise<boolean> {
        if (this.state !== 'connected') {
            return true
        }
        return (await this.platform.showMessageBox({
            type: 'warning',
            message: this.translate.instant(_('Disconnect from {host}?'), { host: this.address }),
            buttons: [
                this.translate.instant(_('Disconnect')),
                this.translate.instant(_('Do not close')),
            ],
            defaultId: 0,
            cancelId: 1,
        })).response === 0
    }
}
