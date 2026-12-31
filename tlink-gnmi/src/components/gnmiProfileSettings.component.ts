/* eslint-disable @typescript-eslint/explicit-module-boundary-types */
import { Component, NgZone, OnDestroy, OnInit } from '@angular/core'
import { NotificationsService, PlatformService, ProfileSettingsComponent, TranslateService } from 'tlink-core'
import { DeviceCliService } from 'tlink-ssh'
import { GnmiProfile, GnmiProfileOptions } from '../api'
import { deviceSetup, DeviceSetup, encryptionCanBeOff, loginCanBeOff, OPEN_TO_ALL, USUAL_PORTS } from '../deviceSetup'
import { terminalFor } from '../push/devices'
import { PushSession } from '../push/pushSession'
import { GnmiService } from '../services/gnmi.service'
import { GnmiLoginService } from '../services/login.service'
import { GnmiHistoryRetentionService } from '../services/historyRetention.service'
import { explainProblem, hintFor, plainProblem, problemFromLog } from '../services/problems'

/**
 * The New Target dialog body — rendered by the Profiles UI when the
 * user picks "New profile → gNMI target" (or edits an existing one).
 *
 * State beyond the profile itself lives here rather than in the
 * service because it's dialog-scoped: the visible-password toggle,
 * the "Test connection" in-flight flag, and the last test result.
 * None of it needs to survive dialog close.
 */
@Component({
    standalone: false,
    templateUrl: './gnmiProfileSettings.component.pug',
    styleUrls: ['./gnmiProfileSettings.component.scss'],
})
export class GnmiProfileSettingsComponent implements ProfileSettingsComponent<GnmiProfile>, OnInit, OnDestroy {
    profile: GnmiProfile
    showPassword = false

    testing = false
    testResult: {
        success: boolean
        message?: string
        /** One-line human hint derived from error-pattern matching; empty when no pattern matched. */
        hint?: string
        gnmiVersion?: string
        modelCount?: number
        encodings?: string
        latencyMs?: number
    } | null = null

    /**
     * On-disk history usage for this profile — refreshed on component
     * init and after any Clear operation. Null while pending, zero
     * fileCount when retention is disabled or no data recorded yet.
     */
    historySize: { totalBytes: number; fileCount: number; oldestDate: string | null } | null = null

    /** Two-step confirmation state for Clear (first click flips to "Really?"). */
    clearHistoryConfirming = false
    private clearConfirmTimer: ReturnType<typeof setTimeout> | null = null

    /** What to configure on the device is shown. */
    setupOpen = false
    /** With TLS or, for a lab, without. Null: as this profile has it. */
    setupEncrypted: boolean | null = null
    /** The device asks for a login or, for a lab, for none. Null: as this profile has it. */
    setupLogin: boolean | null = null
    /** Pushing it to the device, and what became of it. */
    push: PushSession | null = null
    /** What this profile was set to after that. */
    pushSettings = ''
    /** The port that came with a vendor. */
    private vendorPort = 6030
    private setupOf = ''
    private lastSetup: DeviceSetup | null = null

    // eslint-disable-next-line @typescript-eslint/max-params
    constructor (
        private gnmi: GnmiService,
        private login: GnmiLoginService,
        private notifications: NotificationsService,
        private retention: GnmiHistoryRetentionService,
        private platform: PlatformService,
        private translate: TranslateService,
        private deviceCli: DeviceCliService,
        private zone: NgZone,
    ) { }

    ngOnInit (): void {
        this.vendorPort = USUAL_PORTS[this.profile.options.vendor ?? 'other'] ?? this.vendorPort
        this.refreshHistorySize()
    }

    ngOnDestroy (): void {
        void this.push?.leaveAlone()
    }

    /**
     * Another vendor, another port. Only that of the vendor before is replaced
     * (a new target starts with Arista's); any other is the user's own and
     * stays, also when it is what a third vendor uses: 50051 is common.
     */
    onVendorChange (): void {
        const { port, vendor } = this.profile.options
        const usual = USUAL_PORTS[vendor ?? 'other']
        if (usual && (!port || port === this.vendorPort)) {
            this.profile.options.port = usual
            this.vendorPort = usual
        }
    }

    // ─── What the device needs ──────────────────────────────────────

    get encrypted (): boolean {
        return !this.encryptionCanBeOff || (this.setupEncrypted ?? this.profile.options.security !== 'insecure')
    }

    get encryptionCanBeOff (): boolean {
        return encryptionCanBeOff(this.profile.options.vendor)
    }

    get loginCanBeOff (): boolean {
        return loginCanBeOff(this.profile.options.vendor)
    }

    get asksForLogin (): boolean {
        return !this.loginCanBeOff || (this.setupLogin ?? !this.profile.options.noLogin)
    }

    /** The same object until something in it changes. */
    get setup (): DeviceSetup | null {
        const { vendor, host, port } = this.profile.options
        const of = JSON.stringify([vendor, host, port, this.encrypted, this.asksForLogin])
        if (of !== this.setupOf) {
            this.setupOf = of
            this.lastSetup = deviceSetup(this.profile.options, this.encrypted, this.asksForLogin)
        }
        return this.lastSetup
    }

    /** What to choose under Security for a device that is set up like this. */
    get matchingSecurity (): string {
        return this.encrypted ? 'TLS · skip cert verification' : 'Insecure (plaintext gRPC)'
    }

    trackIndex (index: number): number {
        return index
    }

    // ─── Pushing it to the device ───────────────────────────────────

    /** While it runs, what it is about stays as it is. */
    get pushing (): boolean {
        return !!this.push && !this.push.ended
    }

    /** Whose login is used for the command line. */
    get pushLoginFrom (): string | null {
        const ssh = this.login.commandLineLogin(this.profile)
        return !ssh ? null : ssh.id === 'gnmi:device-setup' ? this.translate.instant('this target') : `"${ssh.name}"`
    }

    get pushWarnings (): string[] {
        return [
            ...this.asksForLogin ? [] : [OPEN_TO_ALL],
            ...this.encrypted || !this.asksForLogin ? [] : ['Without encryption the password can be read on the network.'],
        ]
    }

    startPush (): void {
        const ssh = this.login.commandLineLogin(this.profile)
        const { setup, encrypted, asksForLogin } = this
        const { vendor, host, port } = this.profile.options
        if (this.pushing || !setup || !ssh) { return }
        this.pushSettings = ''
        const push: PushSession = new PushSession({
            vendor,
            setup,
            openCli: async () => this.deviceCli.open(ssh, terminalFor(vendor)),
            // With this form's login, which the user may change in between.
            test: async () => this.testSetup({ vendor, host, port }, encrypted, asksForLogin),
            isFinal: reason => this.finalReasons.has(reason),
            onChange: () => {
                // From the network, so outside of Angular's sight.
                this.zone.run(() => {
                    if (push.state === 'kept' && !push.problem) { this.testResult = null }
                })
            },
        })
        this.push = push
        void push.compare()
    }

    private finalReasons = new Set<string>()

    /** Whether telemetry works with the settings that go with this set-up. The profile gets them when it does. */
    private async testSetup (target: Partial<GnmiProfileOptions>, encrypted: boolean, asksForLogin: boolean): Promise<void> {
        const { security } = this.profile.options
        // The device's own certificate isn't signed by anybody.
        const ways: GnmiProfileOptions['security'][] = !encrypted ? ['insecure'] : security === 'insecure' ? ['skip-verify'] : security === 'tls' ? ['tls', 'skip-verify'] : [security]
        const noLogin = !asksForLogin
        for (const way of ways) {
            try {
                await this.gnmi.capabilities({ ...this.profile, options: { ...this.profile.options, ...target, security: way, noLogin } })
            } catch (error) {
                const { message } = error as Error
                if (way !== ways[ways.length - 1] && /x509|certificate/i.test(message)) { continue }
                const reason = explainProblem(message)
                if (problemFromLog(message)?.final) { this.finalReasons.add(reason) }
                throw new Error(reason)
            }
            const { options } = this.profile
            if (options.security !== way || !!options.noLogin !== noLogin) {
                options.security = way
                options.noLogin = noLogin
                const label = way === 'insecure' ? 'Insecure (plaintext gRPC)' : way === 'skip-verify' ? 'TLS · skip cert verification' : 'TLS'
                this.pushSettings = [label, ...noLogin ? [this.translate.instant('No login')] : []].join(', ')
            }
            return
        }
    }

    copy (commands: string): void {
        this.platform.setClipboard({ text: commands })
        this.notifications.info(this.translate.instant('Copied'))
    }

    /** Three ways, one question. What the others have stays saved. */
    get loginWith (): 'own' | 'ssh' | 'none' {
        const { noLogin, useSshLogin } = this.profile.options
        return noLogin ? 'none' : useSshLogin ? 'ssh' : 'own'
    }

    set loginWith (how: 'own' | 'ssh' | 'none') {
        this.profile.options.noLogin = how === 'none'
        if (how !== 'none') { this.profile.options.useSshLogin = how === 'ssh' }
    }

    /** A new connection that is dropped at once has another reason than one that was up. */
    private hintForTest (message: string): string {
        return !this.profile.options.noLogin && /error reading from server|connection reset|transport is closing/i.test(message)
            ? 'The device dropped the connection at once. If it asks for no login (Junos: skip-authentication), choose "No login" in the Auth settings.'
            : hintFor(message)
    }

    /** The SSH profile whose login would be used, by name. */
    get sshLoginFrom (): string | null {
        return this.login.sshProfileFor(this.profile)?.name ?? null
    }

    /** Whether a password would cross the network readable by others. */
    get passwordInClear (): boolean {
        const o = this.profile.options
        return o.security === 'insecure' && !o.noLogin && (o.useSshLogin === true || !!o.password)
    }

    async testConnection (): Promise<void> {
        if (this.testing || !this.profile.options.host) { return }
        this.testing = true
        this.testResult = null

        const startedAt = Date.now()
        try {
            const cap = await this.gnmi.capabilities(this.profile)
            this.testResult = {
                success: true,
                gnmiVersion: cap.gnmiVersion,
                modelCount: cap.supportedModels.length,
                encodings: cap.supportedEncodings.join(', '),
                latencyMs: Date.now() - startedAt,
            }
        } catch (err) {
            const { message } = err as Error
            this.testResult = {
                success: false,
                message: plainProblem(message),
                hint: this.hintForTest(message),
                latencyMs: Date.now() - startedAt,
            }
            // It answers, but not with gNMI.
            if (/connection refused/i.test(message)) { this.setupOpen = true }
        } finally {
            this.testing = false
        }
    }

    // ─── On-disk history retention ──────────────────────────────────

    /**
     * Refresh the size display — user-triggered via a small icon, and
     * fired once from ngOnInit so the initial render isn't stuck on
     * "loading".
     */
    refreshHistorySize (): void {
        this.historySize = this.retention.sizeOf(this.profile)
    }

    /**
     * Two-step Clear — first click flips the button to a "Really?"
     * state that auto-reverts after 3 s. Second click within that
     * window performs the delete. Better than a native confirm()
     * modal because it stays visually consistent with the rest of
     * the profile dialog.
     */
    clearHistory (): void {
        if (!this.clearHistoryConfirming) {
            this.clearHistoryConfirming = true
            this.clearConfirmTimer = setTimeout(() => {
                this.clearHistoryConfirming = false
                this.clearConfirmTimer = null
            }, 3000)
            return
        }
        if (this.clearConfirmTimer) {
            clearTimeout(this.clearConfirmTimer)
            this.clearConfirmTimer = null
        }
        this.clearHistoryConfirming = false
        const removed = this.retention.clearAll(this.profile)
        this.refreshHistorySize()
        if (removed > 0) {
            this.notifications.info(`Cleared ${removed} history file${removed === 1 ? '' : 's'}`)
        } else {
            this.notifications.info('No retained history to clear')
        }
    }

    /**
     * Format a byte count as a compact human string (KB / MB / GB).
     * Used by the template — kept here so it doesn't fight with the
     * ExpressionChangedAfterItHasBeenCheckedError checker (a pure
     * function of its args, no this.now / Date.now dependencies).
     */
    formatSize (bytes: number): string {
        if (bytes < 1024) { return `${bytes} B` }
        const units = ['KB', 'MB', 'GB', 'TB']
        let v = bytes / 1024
        let i = 0
        while (v >= 1024 && i < units.length - 1) { v /= 1024; i += 1 }
        const digits = v >= 100 ? 0 : v >= 10 ? 1 : 2
        return `${v.toFixed(digits)} ${units[i]}`
    }
}
