/* eslint-disable @typescript-eslint/explicit-module-boundary-types */
import { Component, EventEmitter, Input, OnDestroy, OnInit, Output } from '@angular/core'
import { PushSession } from '../push/pushSession'

/** "Push to the device": what would change, and how it goes. The form has the session: it outlives this tab of the form. */
@Component({
    standalone: false,
    selector: 'gnmi-device-push',
    templateUrl: './gnmiDevicePush.component.pug',
    styleUrls: ['./gnmiDevicePush.component.scss'],
})
export class GnmiDevicePushComponent implements OnInit, OnDestroy {
    @Input() push: PushSession | null = null
    /** Whose SSH login is used; null when there is none. */
    @Input() loginFrom: string | null = null
    @Input() host = ''
    /** What the user should know before confirming. */
    @Input() warnings: string[] = []
    /** What the user has to do before this can work. */
    @Input() first = ''
    /** What the profile was set to, once it's done. */
    @Input() settings = ''
    @Output() start = new EventEmitter<void>()

    showLog = false
    now = Date.now()
    private clock: ReturnType<typeof setInterval> | undefined

    ngOnInit (): void {
        this.clock = setInterval(() => { this.now = Date.now() }, 1000)
    }

    ngOnDestroy (): void {
        clearInterval(this.clock)
    }

    get busy (): string {
        switch (this.push?.state) {
            case 'comparing': return 'Logging in and comparing…'
            case 'applying': return 'Applying it on trial…'
            case 'testing': return 'Applied on trial. Testing telemetry…'
            case 'keeping': return 'Telemetry works. Keeping it…'
            case 'undoing': return 'Taking it back…'
            default: return ''
        }
    }

    /** Nothing left to do. */
    get isSetUp (): boolean {
        return this.push?.state === 'kept' || this.push?.state === 'same'
    }

    get lines (): { text: string, kind: 'added' | 'removed' | '' }[] {
        return (this.push?.difference ?? '').split('\n').map(text => ({
            text,
            kind: /^\s*\+/.test(text) ? 'added' : /^\s*-(?!-)/.test(text) ? 'removed' : '',
        }))
    }

    get removes (): boolean {
        return this.lines.some(line => line.kind === 'removed')
    }

    /** Until the device undoes it by itself. */
    get left (): string {
        const seconds = Math.max(0, Math.round(((this.push?.trialEnds ?? 0) - this.now) / 1000))
        return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
    }

    trackIndex (index: number): number {
        return index
    }
}
