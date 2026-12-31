import { Component, HostBinding, OnInit } from '@angular/core'
import { ConfigService } from 'tlink-core'
import { Display } from '../server/screenCapture'
import { passwordProblem } from '../server/vncAuth'
import { VNCPasswordStorageService } from '../services/passwordStorage.service'
import { ScreenShareService } from '../services/screenShare.service'

/** @hidden */
@Component({
    standalone: false,
    templateUrl: './screenShareSettingsTab.component.pug',
    // Room for the sign at the bottom, which would cover the last lines.
    styles: [':host { display: block; padding-bottom: 4rem; }'],
})
export class ScreenShareSettingsTabComponent implements OnInit {
    @HostBinding('class.content-box') contentBox = true

    displays: Display[] = []
    display: Display | null = null
    password = ''
    hasPassword = false
    editing = false
    error: string | null = null
    controlProblem: string | null = null

    constructor (
        public config: ConfigService,
        public sharing: ScreenShareService,
        private passwords: VNCPasswordStorageService,
    ) { }

    async ngOnInit (): Promise<void> {
        this.displays = this.sharing.displays()
        const current = this.sharing.currentDisplay()
        this.display = this.displays.find(x => x.id === current.id) ?? this.displays[0]
        this.controlProblem = this.sharing.controlProblem()
        this.hasPassword = !!await this.passwords.loadOwn().catch(() => '')
        this.editing = !this.hasPassword
    }

    get missing (): ('screen' | 'control')[] {
        return this.sharing.missingPermissions()
    }

    /** What another computer enters. */
    get addresses (): string[] {
        const port = this.sharing.server?.port ?? this.sharing.settings.port
        return this.sharing.settings.network ? this.sharing.addresses().map(x => `${x}:${port}`) : [`127.0.0.1:${port}`]
    }

    get passwordProblem (): string | null {
        return this.password ? passwordProblem(this.password) : null
    }

    describe (display: Display, index: number): string {
        const { width, height } = display.bounds
        return `${display.label || `Screen ${index + 1}`} (${width} × ${height})`
    }

    async savePassword (): Promise<void> {
        this.error = null
        try {
            await this.passwords.saveOwn(this.password)
            this.password = ''
            this.hasPassword = true
            this.editing = false
        } catch (error) {
            this.error = `The password could not be saved: ${error instanceof Error ? error.message : String(error)}`
        }
    }

    save (): void {
        void this.config.save()
        this.sharing.settingsChanged()
    }

    async start (): Promise<void> {
        this.error = null
        try {
            await this.sharing.start(this.display!)
        } catch (error) {
            this.error = error instanceof Error ? error.message : String(error)
        }
    }
}
