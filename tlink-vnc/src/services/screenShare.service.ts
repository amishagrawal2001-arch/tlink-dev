import * as os from 'os'
import { Injectable, NgZone } from '@angular/core'
import { NgbModal } from '@ng-bootstrap/ng-bootstrap'
import { Subscription } from 'rxjs'
import { ConfigService, HostWindowService, Logger, LogService, PlatformService } from 'tlink-core'
import { AllowViewerModalComponent } from '../components/allowViewerModal.component'
import { Display, DisplayCapture, encodeJpeg, ScreenSource } from '../server/screenCapture'
import { Robot, ScreenInput } from '../server/screenInput'
import { ScreenServer } from '../server/screenServer'
import { Viewer } from '../server/viewer'
import { SharingBadge } from '../server/sharingBadge'
import { VNCPasswordStorageService } from './passwordStorage.service'

/** How often the clipboard is looked at while it is shared. */
const CLIPBOARD_INTERVAL = 1000

export interface SharingEvent { time: Date, text: string }

/** Sharing this computer's screen: on only while the user wants it, never by itself. */
@Injectable({ providedIn: 'root' })
export class ScreenShareService {
    server: ScreenServer | null = null
    starting = false
    viewers: Viewer[] = []
    events: SharingEvent[] = []

    private logger: Logger
    private subscriptions = new Subscription()
    private badge: SharingBadge | null = null
    private input: ScreenInput | null = null
    private unshifted: Set<string> | null = null
    private clipboard: string | null = null
    private clipboardTimer: ReturnType<typeof setInterval> | null = null

    // eslint-disable-next-line @typescript-eslint/max-params
    constructor (
        private config: ConfigService,
        private passwords: VNCPasswordStorageService,
        private platform: PlatformService,
        private hostWindow: HostWindowService,
        private ngbModal: NgbModal,
        private zone: NgZone,
        log: LogService,
    ) {
        this.logger = log.create('vnc-server')
        window.addEventListener('beforeunload', () => this.server?.stop())
    }

    get settings (): { port: number, network: boolean, control: boolean, clipboard: boolean, ask: boolean } {
        return this.config.store.vnc.server
    }

    private get remote (): any {
        return require('@electron/remote')
    }

    displays (): Display[] {
        return this.remote.screen.getAllDisplays()
    }

    /** The screen NexTerm is on. */
    currentDisplay (): Display {
        return this.remote.screen.getDisplayMatching(this.remote.getCurrentWindow().getBounds())
    }

    /** This computer's addresses in its networks. */
    addresses (): string[] {
        return Object.values(os.networkInterfaces()).flat()
            .filter(x => x && !x.internal && x.family === 'IPv4' && !x.address.startsWith('169.254.'))
            .map(x => x!.address)
    }

    /** What the system still has to allow: seeing the screen, using keyboard and pointer. */
    missingPermissions (): ('screen' | 'control')[] {
        if (process.platform !== 'darwin') {
            return []
        }
        const { systemPreferences } = this.remote
        return [
            ...systemPreferences.getMediaAccessStatus('screen') === 'granted' ? [] : ['screen' as const],
            ...!this.settings.control || systemPreferences.isTrustedAccessibilityClient(false) ? [] : ['control' as const],
        ]
    }

    openPermission (which: 'screen' | 'control'): void {
        this.platform.openExternal(`x-apple.systempreferences:com.apple.preference.security?Privacy_${which === 'screen' ? 'ScreenCapture' : 'Accessibility'}`)
    }

    /** Why others can't use keyboard and pointer here, or null. */
    controlProblem (): string | null {
        if (process.platform === 'linux' && process.env.XDG_SESSION_TYPE === 'wayland') {
            return 'This desktop runs on Wayland, which lets no program type or click for someone else. Others can only look.'
        }
        try {
            this.loadRobot()
            return null
        } catch (error) {
            this.logger.warn('No keyboard and pointer control', error)
            return 'Keyboard and pointer control doesn\'t work on this computer. Others can only look.'
        }
    }

    private loadRobot (): Robot {
        return require('robotjs')
    }

    /** What the keys of this computer's keyboard make without Shift. */
    private async keyboard (): Promise<Set<string> | null> {
        try {
            const keys: Map<string, string> = await (navigator as any).keyboard.getLayoutMap()
            return keys.size ? new Set(keys.values()) : null
        } catch {
            return null
        }
    }

    async start (display: Display): Promise<void> {
        if (this.server || this.starting) {
            return
        }
        this.starting = true
        try {
            const password = await this.passwords.loadOwn()
            if (!password) {
                throw new Error('Set a password first.')
            }
            this.unshifted = await this.keyboard()
            this.input = null
            const { port, network } = this.settings
            const server = new ScreenServer({ port, network, password, name: os.hostname() }, {
                source: () => this.capture(display),
                jpeg: encodeJpeg,
                approve: viewer => this.zone.run(() => this.approve(viewer)),
                input: () => this.settings.control ? this.getInput() : null,
                clipboard: text => this.takeClipboard(text),
            })
            await server.start()
            this.server = server
            this.events = []
            this.note(network ? `Sharing on port ${server.port}` : `Sharing on port ${server.port}, for this computer only`)
            this.subscriptions = new Subscription()
            this.subscriptions.add(server.event$.subscribe(text => this.zone.run(() => this.note(text))))
            this.subscriptions.add(server.failed$.subscribe(error => this.zone.run(() => {
                this.note(error.message)
                this.stop()
            })))
            this.subscriptions.add(server.viewers$.subscribe(viewers => this.zone.run(() => {
                this.viewers = viewers
                this.badge?.update(viewers.length)
                this.watchClipboard()
            })))
            this.badge = new SharingBadge(() => this.zone.run(() => this.stop()))
        } finally {
            this.starting = false
        }
    }

    stop (): void {
        const { server } = this
        this.server = null
        server?.stop()
        this.subscriptions.unsubscribe()
        this.viewers = []
        this.watchClipboard()
        this.badge?.remove()
        this.badge = null
        if (server) {
            this.note('Sharing stopped')
        }
    }

    /** After a change of what viewers may do. */
    settingsChanged (): void {
        if (!this.settings.control) {
            this.server?.releaseControl()
        }
        this.watchClipboard()
    }

    /** For tests: something else than the real screen. */
    protected capture (display: Display): ScreenSource {
        return new DisplayCapture(this.remote, display)
    }

    private getInput (): ScreenInput | null {
        if (!this.input) {
            try {
                this.input = new ScreenInput(this.loadRobot(), process.platform, this.unshifted)
            } catch (error) {
                this.logger.warn('No keyboard and pointer control', error)
            }
        }
        return this.input
    }

    private async approve (viewer: Viewer): Promise<boolean> {
        if (!this.settings.ask) {
            return true
        }
        this.note(`${viewer.address} asks to watch`)
        this.hostWindow.bringToFront()
        const modal = this.ngbModal.open(AllowViewerModalComponent, { backdrop: 'static', keyboard: false })
        modal.componentInstance.address = viewer.address
        modal.componentInstance.control = this.settings.control
        const gone = this.server?.event$.subscribe(() => {
            if (viewer.closed) { // hung up while the question was open
                modal.dismiss()
            }
        })
        try {
            return await modal.result.catch(() => false) === true
        } finally {
            gone?.unsubscribe()
        }
    }

    private note (text: string): void {
        this.logger.info(text)
        this.events = [{ time: new Date(), text }, ...this.events].slice(0, 100)
    }

    private takeClipboard (text: string): void {
        if (this.settings.clipboard) {
            this.clipboard = text
            this.platform.setClipboard({ text })
        }
    }

    /** What is copied here goes to the viewers, if the user wants that. */
    private watchClipboard (): void {
        const wanted = !!this.server && this.settings.clipboard && this.viewers.length > 0
        if (wanted === !!this.clipboardTimer) {
            return
        }
        if (!wanted) {
            clearInterval(this.clipboardTimer!)
            this.clipboardTimer = null
            return
        }
        // What was copied before someone watched stays here.
        this.clipboard = this.platform.readClipboard()
        this.zone.runOutsideAngular(() => {
            this.clipboardTimer = setInterval(() => {
                const text = this.platform.readClipboard()
                if (text && text !== this.clipboard) {
                    this.clipboard = text
                    this.server?.sendClipboard(text)
                }
            }, CLIPBOARD_INTERVAL)
        })
    }
}
