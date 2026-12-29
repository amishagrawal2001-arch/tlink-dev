import { DeviceSetup } from '../deviceSetup'
import { GnmiProfileOptions } from '../api'
import { Cli, CliRunner, Quiet } from './cliRunner'
import { pushDevice, PushDevice, Refused } from './devices'

export type PushState =
    /** Logging in and entering the configuration, without using it. */
    'comparing' |
    /** The difference is shown. Nothing has changed on the device. */
    'review' |
    'applying' |
    /** On trial. */
    'testing' |
    /** On trial, and telemetry didn't work: the user decides. */
    'undecided' |
    'keeping' | 'undoing' |
    /** The ends. */
    'same' | 'kept' | 'undone' | 'cancelled' | 'failed'

const ENDS: PushState[] = ['same', 'kept', 'undone', 'cancelled', 'failed']

export interface PushSettings {
    vendor: GnmiProfileOptions['vendor']
    setup: DeviceSetup
    openCli: () => Promise<Cli>
    /** Whether telemetry works now; throws with the reason. */
    test: () => Promise<void>
    /** Trying again can't help: a refused login, for example. */
    isFinal: (reason: string) => boolean
    onChange: () => void
    /** gRPC takes a moment to start. */
    testForMs?: number
    testEveryMs?: number
    quiet?: Quiet
}

const message = (error: unknown) => error instanceof Error ? error.message : String(error)

/**
 * Sets a device up over SSH. Nothing is used before `apply()`, then it's on
 * trial: kept when telemetry works, and otherwise the user decides, or the
 * device undoes it by itself.
 */
export class PushSession {
    state: PushState = 'comparing'
    /** What would change. */
    difference = ''
    /** Why it failed, or why telemetry doesn't work. */
    problem = ''
    /** When the device undoes the trial by itself. */
    trialEnds: number | null = null
    /** The device uses it, on trial or for good. */
    applied = false

    private device: PushDevice | null = null
    private runner: CliRunner | null = null
    private trialTimer: ReturnType<typeof setTimeout> | undefined
    private unattended = false

    constructor (private settings: PushSettings) { }

    get ended (): boolean {
        return ENDS.includes(this.state)
    }

    /** It has the device's configuration on trial. */
    get onTrial (): boolean {
        return ['testing', 'undecided', 'keeping', 'undoing'].includes(this.state)
    }

    get transcript (): string {
        return this.runner?.transcript ?? ''
    }

    get keepNote (): string {
        return this.device?.keepNote ?? ''
    }

    get undoesOnlyByItself (): boolean {
        return !!this.device?.undoesOnlyByItself
    }

    get trialMinutes (): number | null {
        return this.device?.trialMinutes ?? null
    }

    async compare (): Promise<void> {
        try {
            const cli = await this.settings.openCli()
            const { device, runner } = pushDevice(this.settings, cli)
            this.runner = runner
            this.device = device
            await device.open()
            this.difference = await device.preview()
            if (this.difference && !this.isUnattended()) {
                this.go('review')
                return
            }
            await device.cancel()
            await this.end(this.isUnattended() ? 'cancelled' : 'same')
        } catch (error) {
            await this.drop(error)
            await this.fail(error)
        }
    }

    async cancel (): Promise<void> {
        if (this.state !== 'review') { return }
        this.go('undoing')
        await this.device!.cancel().catch(() => null)
        await this.end('cancelled')
    }

    async apply (): Promise<void> {
        if (this.state !== 'review') { return }
        this.go('applying')
        try {
            await this.device!.apply()
        } catch (error) {
            await this.drop(error)
            await this.fail(error)
            return
        }
        this.applied = true
        const minutes = this.device!.trialMinutes
        if (minutes) {
            this.trialEnds = Date.now() + minutes * 60000
            this.trialTimer = setTimeout(() => void this.expired(), minutes * 60000)
        }
        await this.test()
    }

    /** Also again, after the user changed something. */
    async test (): Promise<void> {
        if (this.state !== 'applying' && this.state !== 'undecided') { return }
        this.problem = ''
        this.go('testing')
        const until = Date.now() + (this.settings.testForMs ?? 45000)
        for (;;) {
            try {
                await this.settings.test()
                break
            } catch (error) {
                this.problem = message(error)
            }
            if (!this.isTesting()) { return }
            if (Date.now() >= until || this.settings.isFinal(this.problem)) {
                if (this.isUnattended()) {
                    this.go('undecided')
                    await this.undo()
                } else {
                    this.go('undecided')
                }
                return
            }
            await new Promise(resolve => setTimeout(resolve, this.settings.testEveryMs ?? 3000))
        }
        if (this.isTesting()) {
            this.problem = ''
            await this.keepIt()
        }
    }

    /** Although telemetry doesn't work yet. */
    async keep (): Promise<void> {
        if (this.state === 'undecided') { await this.keepIt() }
    }

    async undo (): Promise<void> {
        if (this.state !== 'undecided') { return }
        this.go('undoing')
        try {
            await this.device!.undo()
        } catch (error) {
            await this.fail(error)
            return
        }
        this.applied = false
        await this.end('undone')
    }

    /** The form was closed: what the user saw and didn't confirm goes, what is on trial is decided by the test. */
    async leaveAlone (): Promise<void> {
        this.unattended = true
        await this.cancel()
        await this.undo()
    }

    // As calls, since both change while something is awaited.
    private isTesting (): boolean {
        return this.state === 'testing'
    }

    private isUnattended (): boolean {
        return this.unattended
    }

    /** After a refused line, what was entered before it. Otherwise closing the connection does that. */
    private async drop (error: unknown): Promise<void> {
        if (error instanceof Refused) { await this.device?.cancel().catch(() => null) }
    }

    private async keepIt (): Promise<void> {
        this.go('keeping')
        try {
            await this.device!.keep()
        } catch (error) {
            await this.fail(error)
            return
        }
        await this.end('kept')
    }

    /** The device's own timer ran out before anybody decided. */
    private async expired (): Promise<void> {
        if (this.state !== 'undecided' && this.state !== 'testing') { return }
        this.applied = false
        await this.end('undone')
    }

    private async fail (error: unknown): Promise<void> {
        this.problem = message(error)
        await this.end('failed')
    }

    private async end (state: PushState): Promise<void> {
        clearTimeout(this.trialTimer)
        // Before closing: a device that hangs up first isn't a problem anymore.
        this.go(state)
        await this.runner?.close().catch(() => null)
    }

    private go (state: PushState): void {
        this.state = state
        this.settings.onChange()
    }
}
