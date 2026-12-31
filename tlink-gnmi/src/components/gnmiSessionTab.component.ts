/* eslint-disable @typescript-eslint/explicit-module-boundary-types */
import { ChangeDetectionStrategy, ChangeDetectorRef, Component, Injector, Input, NgZone, OnDestroy, OnInit } from '@angular/core'
import { Subscription } from 'rxjs'
import { BaseTabComponent, NotificationsService, PlatformService, ProfilesService, TelemetryReportOptions, TelemetrySample, TelemetrySourceRef, TelemetryViewMode, TelemetryViews, downloadReport, pathUnder, telemetryReport } from 'tlink-core'
import { GnmiCapabilities, GnmiNotification, GnmiProfile, GnmiSavedSubscription, GnmiSetOperation, GnmiStreamMode, GnmiSubscribeMode } from '../api'
import { GnmiService } from '../services/gnmi.service'
import { GnmiTelemetryBroker } from '../services/telemetryBroker.service'
import { GnmiCatalogEntry, GnmiCatalogGroup, GnmiPathCatalogService } from '../services/pathCatalog.service'
import { GnmiHistoryRetentionService } from '../services/historyRetention.service'
import { hintFor, plainProblem } from '../services/problems'
import { GnmiGetDataType, gnmicRpcError, parseSetValue, validateSetChanges } from '../services/gnmicOutput'
import { GnmiChangeLogService, GnmiValueBefore } from '../services/changeLog.service'

/** The Get data types offered in the RPC pane (gnmic `--type`). */
const GET_DATA_TYPES: GnmiGetDataType[] = ['ALL', 'CONFIG', 'STATE', 'OPERATIONAL']
const SET_OPERATIONS: { value: GnmiSetOperation, label: string }[] = [
    { value: 'update', label: 'Update (merge)' },
    { value: 'replace', label: 'Replace' },
    { value: 'delete', label: 'Delete' },
]

/** Where the Change panel is: editing, reading the current value, reviewing, sending, done. */
type SetStage = 'edit' | 'reading' | 'review' | 'applying' | 'done'

/** Most Get values the RPC pane lists; Copy as JSON has them all. */
const GET_ROWS_SHOWN = 200

/** One value of a Get, with its display text worked out once. */
interface GetRow {
    path: string
    text: string
}

/** The last Get shown in the RPC pane. */
interface GetResult {
    path: string
    dataType: GnmiGetDataType
    notifications: GnmiNotification[]
    shown: GetRow[]
}

/** What a subscription asks for. */
export interface GnmiRecoveredSubscription {
    path: string
    mode: GnmiSubscribeMode
    streamMode: GnmiStreamMode
    sampleIntervalSec: number
}

/** Saved with the tab, so that it goes on after a restart. The values received aren't. */
export interface GnmiRecoverySavedState {
    activeSubscriptions: (GnmiRecoveredSubscription & { paused?: boolean })[]
    viewMode?: TelemetryViewMode
}

interface ActiveSubscription extends GnmiRecoveredSubscription {
    id: number
    running: boolean
    receiveCount: number
    startedAt: number
    /** Our share of the subscription; others (dashboard tiles) may have theirs. */
    brokerSub: Subscription | null
    brokerErrorSub: Subscription | null
    lastError?: string
    /** Reconnects and refusals since the last value that came. */
    transientErrorCount: number
}

/** The screen follows the values at most this often. */
const CHECK_INTERVAL_MS = 200

function specOf (s: GnmiRecoveredSubscription): GnmiRecoveredSubscription {
    return { path: s.path, mode: s.mode, streamMode: s.streamMode, sampleIntervalSec: s.sampleIntervalSec }
}

/** The sub-mode only means something for STREAM. */
function modeText (s: GnmiRecoveredSubscription): string {
    return s.mode === 'STREAM' ? `${s.mode} · ${s.streamMode}` : s.mode
}

function hasInterval (s: GnmiRecoveredSubscription): boolean {
    return s.mode === 'POLL' || s.mode === 'STREAM' && s.streamMode === 'SAMPLE'
}

function sameSpec (a: GnmiRecoveredSubscription, b: GnmiRecoveredSubscription): boolean {
    return a.path === b.path && modeText(a) === modeText(b) && (!hasInterval(a) || a.sampleIntervalSec === b.sampleIntervalSec)
}

/**
 * The tab of one gNMI target: its subscriptions on the left, what they
 * deliver in the middle (`<telemetry-views>`), single requests on the right.
 */
@Component({
    standalone: false,
    selector: 'gnmi-session-tab',
    templateUrl: './gnmiSessionTab.component.pug',
    styleUrls: ['./gnmiSessionTab.component.scss'],
    // Values can come thousands at a time: scheduleCheck() decides when to redraw.
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class GnmiSessionTabComponent extends BaseTabComponent implements OnInit, OnDestroy {
    @Input() profile: GnmiProfile
    /** What the tab had when the app was closed. */
    @Input() savedState: GnmiRecoverySavedState | null = null

    readonly views = new TelemetryViews()
    subscriptions: ActiveSubscription[] = []
    /** The subscription the Latest and Graphical views are limited to. */
    scopedTo: ActiveSubscription | null = null
    newSubPath = ''

    mode: GnmiSubscribeMode = 'STREAM'
    streamMode: GnmiStreamMode = 'SAMPLE'
    sampleIntervalSec = 10
    readonly modeText = modeText
    readonly hasInterval = hasInterval
    capabilities: GnmiCapabilities | null = null
    capabilitiesError = ''
    capabilitiesLoading = false
    getDataTypes = GET_DATA_TYPES
    getDataType: GnmiGetDataType = 'ALL'
    getLoading = false
    getError = ''
    getResult: GetResult | null = null
    setOperations = SET_OPERATIONS
    setOpen = false
    setStage: SetStage = 'edit'
    setOp: GnmiSetOperation = 'update'
    setPath = ''
    setValueText = ''
    setError = ''
    /** What the review shows: the value read from the device and the new one. */
    setReview: { op: GnmiSetOperation, path: string, value?: unknown, before: GnmiValueBefore, beforeText: string, newText: string } | null = null
    setDone: { summary: string, afterText: string } | null = null

    catalogQuery = ''
    catalogExpanded: string | null = null
    catalogVisible = false

    private gnmi: GnmiService
    private broker: GnmiTelemetryBroker
    private notifications: NotificationsService
    private profilesService: ProfilesService
    private catalog: GnmiPathCatalogService
    private retention: GnmiHistoryRetentionService
    private changeLog: GnmiChangeLogService
    private platform: PlatformService
    private zone: NgZone
    private cdr: ChangeDetectorRef

    /** What the broker knows this target as. A quick-connect target has no id of its own. */
    private sourceId = ''
    private forgetSource: () => void = () => null
    private lastSubscriptionId = 0
    private tickTimer: ReturnType<typeof setInterval> | null = null
    /** For dashboards, which know a source by its saved profile. */
    savedSource: TelemetrySourceRef | null = null
    /** A graph on a dashboard is as fine as it is here. */
    readonly intervalOf = (path: string): number | undefined => {
        const every = this.subscriptions.filter(s => s.running && s.mode === 'STREAM' && hasInterval(s) && pathUnder(s.path, path)).map(s => s.sampleIntervalSec)
        return every.length ? Math.min(...every) : undefined
    }

    private checkTimer: ReturnType<typeof setTimeout> | null = null
    private closed = false
    private static unsavedTargets = 0

    constructor (injector: Injector) {
        super(injector)
        this.gnmi = injector.get(GnmiService)
        this.broker = injector.get(GnmiTelemetryBroker)
        this.notifications = injector.get(NotificationsService)
        this.profilesService = injector.get(ProfilesService)
        this.catalog = injector.get(GnmiPathCatalogService)
        this.retention = injector.get(GnmiHistoryRetentionService)
        this.changeLog = injector.get(GnmiChangeLogService)
        this.platform = injector.get(PlatformService)
        this.zone = injector.get(NgZone)
        this.cdr = injector.get(ChangeDetectorRef)
    }

    ngOnInit (): void {
        this.refreshProfile()
        this.sourceId = this.profile.id || `gnmi:unsaved:${++GnmiSessionTabComponent.unsavedTargets}`
        this.forgetSource = this.broker.registerProfile(this.sourceId, this.profile)
        // The tab header has already read the title in this pass.
        void Promise.resolve().then(() => this.setTitle(`gNMI · ${this.profile.name}`))

        void this.loadCapabilities()
        this.subscribeUntilDestroyed(this.config.changed$, () => {
            this.refreshProfile()
            this.scheduleCheck()
        })

        this.zone.runOutsideAngular(() => {
            this.tickTimer = setInterval(() => {
                this.views.tick()
                this.scheduleCheck()
            }, 1000)
        })

        if (this.savedState?.viewMode) { this.views.setMode(this.savedState.viewMode) }
        this.views.starred = new Set(this.profile.options.starredPaths)
        const specs = [...this.savedState?.activeSubscriptions ?? [], ...this.savedSubscriptions.filter(x => x.autoStart)]
        void this.begin(specs.map(s => ({ sub: this.addSpec(s, false), start: !('paused' in s && s.paused) })))
    }

    /** The kept values come first: a chart's times only go forward. */
    private async begin (subs: { sub: ActiveSubscription, start: boolean }[]): Promise<void> {
        await this.retention.load(this.profile, (path, ts, value) => this.views.restore(path, ts, value))
        if (this.closed) { return }
        for (const { sub, start } of subs) {
            if (start && !sub.running && this.subscriptions.includes(sub)) { this.start(sub) }
        }
        // Adding them saved the tab with none of them running.
        this.recoveryStateChangedHint.next()
        this.scheduleCheck()
    }

    /**
     * The saved profile as it is now. The one that came with the tab may be
     * a copy from before the restart (without its password) or before an edit.
     */
    private refreshProfile (): void {
        const saved = (this.config.store.profiles as GnmiProfile[] | undefined)?.find(p => p.id === this.profile.id && p.type === 'gnmi')
        if (saved) { this.profile = this.profilesService.getConfigProxyForProfile<GnmiProfile>(saved) }
        // The same object while nothing changes: Angular compares it.
        if (!!saved !== !!this.savedSource) { this.savedSource = saved ? { kind: 'gnmi', profileId: this.profile.id } : null }
    }

    /** Whether there is a saved profile to keep stars in. */
    get isSaved (): boolean {
        return !!this.profile.id && !!(this.config.store.profiles as GnmiProfile[] | undefined)?.some(p => p.id === this.profile.id)
    }

    async getRecoveryToken (): Promise<any> {
        return {
            type: 'app:gnmi-tab',
            profile: this.profile,
            savedState: {
                activeSubscriptions: this.subscriptions.map(s => ({ ...specOf(s), paused: !s.running })),
                viewMode: this.views.mode,
            } satisfies GnmiRecoverySavedState,
        }
    }

    ngOnDestroy (): void {
        this.closed = true
        for (const sub of this.subscriptions) { this.stop(sub) }
        this.forgetSource()
        if (this.tickTimer) { clearInterval(this.tickTimer) }
        if (this.checkTimer) { clearTimeout(this.checkTimer) }
        this.retention.flush(this.profile)
    }

    /** Redraws soon, once for everything that happened until then. */
    private scheduleCheck (): void {
        if (this.checkTimer !== null || this.closed) { return }
        this.zone.runOutsideAngular(() => {
            this.checkTimer = setTimeout(() => {
                this.checkTimer = null
                // In the zone: buttons made in this pass must work in it.
                this.zone.run(() => this.cdr.detectChanges())
            }, CHECK_INTERVAL_MS)
        })
    }

    // ─── Subscriptions ──────────────────────────────────────────────

    addSubscription (): void {
        const path = this.newSubPath.trim()
        if (!path) { return }
        this.addSpec({ path, mode: this.mode, streamMode: this.streamMode, sampleIntervalSec: Math.max(1, Math.round(this.sampleIntervalSec || 10)) })
        this.newSubPath = ''
    }

    /** Starts what was asked for, or the one that is there already: the same twice would only show everything twice. */
    private addSpec (spec: GnmiRecoveredSubscription, start = true): ActiveSubscription {
        let sub = this.subscriptions.find(s => sameSpec(s, spec))
        if (!sub) {
            sub = { ...specOf(spec), id: ++this.lastSubscriptionId, running: false, receiveCount: 0, startedAt: 0, brokerSub: null, brokerErrorSub: null, transientErrorCount: 0 }
            this.subscriptions = [...this.subscriptions, sub]
            this.recoveryStateChangedHint.next()
        }
        if (start && !sub.running) { this.start(sub) }
        return sub
    }

    removeSubscription (sub: ActiveSubscription): void {
        this.stop(sub)
        this.subscriptions = this.subscriptions.filter(s => s !== sub)
        this.views.forget(sub.path, this.subscriptions.map(s => s.path))
        if (this.scopedTo === sub) { this.toggleSubscriptionFocus(sub) }
        this.recoveryStateChangedHint.next()
    }

    get anyRunning (): boolean {
        return this.subscriptions.some(s => s.running)
    }

    /** The device took the subscription, but has sent nothing: Junos says nothing about an interface that it doesn't have. */
    isSilent (sub: ActiveSubscription): boolean {
        return sub.running && !sub.receiveCount && !sub.lastError && Date.now() - sub.startedAt > Math.max(15, 2.5 * sub.sampleIntervalSec) * 1000
    }

    /** Something is wrong with a subscription that goes on trying. */
    get trouble (): string {
        return this.subscriptions.find(s => s.running && s.lastError)?.lastError ?? ''
    }

    get securityLabel (): string {
        return { insecure: 'not encrypted', tls: 'TLS', mtls: 'mutual TLS', 'skip-verify': 'TLS, certificate not checked' }[this.profile.options.security ?? 'tls']
    }

    toggleSubscriptionFocus (sub: ActiveSubscription): void {
        this.scopedTo = this.scopedTo === sub ? null : sub
        this.views.setScope(this.scopedTo?.path ?? null)
    }

    toggleSubscription (sub: ActiveSubscription): void {
        if (sub.running) { this.stop(sub) } else { this.start(sub) }
        this.recoveryStateChangedHint.next()
    }

    private stop (sub: ActiveSubscription): void {
        sub.brokerSub?.unsubscribe()
        sub.brokerErrorSub?.unsubscribe()
        sub.brokerSub = null
        sub.brokerErrorSub = null
        sub.running = false
    }

    private start (sub: ActiveSubscription): void {
        const ref: TelemetrySourceRef = {
            kind: 'gnmi', profileId: this.sourceId, mode: sub.mode, streamMode: sub.streamMode, sampleIntervalSec: sub.sampleIntervalSec,
        }
        sub.lastError = undefined
        sub.transientErrorCount = 0
        sub.startedAt = Date.now()
        sub.running = true
        sub.brokerSub = this.broker.observe(ref, sub.path).subscribe({
            next: s => this.onSample(s, sub),
            complete: () => {
                this.stop(sub)
                this.scheduleCheck()
            },
        })
        // After observe(): it is what starts the subscription that has the errors.
        sub.brokerErrorSub = this.broker.observeErrors(ref, sub.path).subscribe(err => {
            sub.lastError = err.message
            if (err.transient) {
                // gnmic goes on trying. A counter says so, not a message each time.
                sub.transientErrorCount += 1
            } else if (!this.subscriptions.some(s => s !== sub && s.lastError === err.message)) {
                // Said once when it is the same for all, as with a refused login.
                this.notifications.error(`gNMI: ${this.profile.name || this.targetAddress}`, err.message)
            }
            this.scheduleCheck()
        })
    }

    private onSample (s: TelemetrySample, sub: ActiveSubscription): void {
        const event = { path: s.path ?? sub.path, timestampNs: s.timestampNs, value: s.value, kind: s.kind, source: String(sub.id) }
        sub.receiveCount += 1
        sub.transientErrorCount = 0
        sub.lastError = undefined
        if (this.views.add(event)) { this.retention.record(this.profile, event) }
        this.scheduleCheck()
    }

    // ─── Right pane: Capabilities panel ─────────────────────────────

    async loadCapabilities (): Promise<void> {
        if (this.capabilitiesLoading) { return }
        this.refreshProfile()
        this.capabilitiesLoading = true
        this.capabilitiesError = ''
        this.scheduleCheck()
        try {
            this.capabilities = await this.gnmi.capabilities(this.profile)
        } catch (err) {
            const { message } = err as Error
            this.capabilitiesError = [hintFor(message), plainProblem(message)].filter(Boolean).join('\n')
        } finally {
            this.capabilitiesLoading = false
            this.scheduleCheck()
        }
    }

    // ─── Right pane: Get (read-only) ────────────────────────────────

    /**
     * Read the path in the "Add path" box once, with a Get RPC. Nothing on
     * the device changes. The path stays in the box, so it can be
     * subscribed to next.
     */
    async runGet (): Promise<void> {
        const path = this.newSubPath.trim()
        if (!path || this.getLoading) { return }
        const dataType = this.getDataType
        this.refreshProfile()
        this.getLoading = true
        this.getError = ''
        this.scheduleCheck()
        try {
            const notifications = await this.gnmi.get(this.profile, [path], dataType)
            this.getResult = {
                path,
                dataType,
                notifications,
                shown: notifications.slice(0, GET_ROWS_SHOWN).map(n => ({
                    path: n.path,
                    text: n.kind === 'delete' ? '(deleted)' : this.getValueText(n.value),
                })),
            }
        } catch (err) {
            this.getResult = null
            this.getError = (err as Error).message
        } finally {
            this.getLoading = false
            this.scheduleCheck()
        }
    }

    /** The last Get's values as JSON (`[{path, value}]`) on the clipboard. */
    copyGetResult (): void {
        if (!this.getResult) { return }
        const values = this.getResult.notifications.map(n => ({ path: n.path, value: n.value }))
        this.platform.setClipboard({ text: JSON.stringify(values, null, 2) })
        this.notifications.info(`${values.length} values copied as JSON`)
    }

    clearGetResult (): void {
        this.getResult = null
        this.getError = ''
    }

    // ─── Right pane: Change (Set) ───────────────────────────────────

    /**
     * Whether this target's profile allows changes, read from the saved
     * profile so turning it on or off applies without reopening the tab.
     * Quick-connect targets aren't saved and never allow changes.
     */
    get writesEnabled (): boolean {
        const saved = (this.config.store.profiles as GnmiProfile[] | undefined)?.find(p => p.id === this.profile.id)
        return !!saved?.options.writesEnabled
    }

    get targetAddress (): string {
        const o = this.profile.options
        return o.port ? `${o.host}:${o.port}` : o.host
    }

    openSet (): void {
        this.setOpen = true
        this.setPath = this.newSubPath.trim() || this.setPath
        this.setStage = 'edit'
        this.setError = ''
        this.setReview = null
        this.setDone = null
    }

    closeSet (): void {
        if (this.setStage === 'applying') { return }
        this.setOpen = false
        this.setReview = null
        this.setDone = null
        this.setError = ''
    }

    /** Back from the review (or from a finished change) to editing. */
    editSet (): void {
        if (this.setStage === 'applying') { return }
        this.setStage = 'edit'
        this.setReview = null
        this.setDone = null
    }

    /**
     * Read the path's current value with a Get, then show it next to the
     * new value. Nothing is sent to the device until "Apply change".
     */
    async reviewSet (): Promise<void> {
        if (this.setStage !== 'edit') { return }
        this.refreshProfile()
        const op = this.setOp
        const value = op === 'delete' ? undefined : parseSetValue(this.setValueText)
        this.setError = ''
        const path = this.checkedSetPath(op, value)
        if (!path) {
            this.scheduleCheck()
            return
        }
        this.setStage = 'reading'
        this.scheduleCheck()
        const before = await this.readForChange(path)
        this.setReview = {
            op, path, value, before,
            beforeText: this.valueBeforeText(before),
            newText: op === 'delete' ? '(removed)' : this.getValueText(value),
        }
        this.setStage = 'review'
        this.scheduleCheck()
    }

    /** Send the reviewed change, then read the path again to show the result. */
    async applySet (): Promise<void> {
        const review = this.setReview
        if (this.setStage !== 'review' || !review) { return }
        this.setStage = 'applying'
        this.scheduleCheck()
        const target = { ...this.profile, options: { ...this.profile.options, writesEnabled: this.writesEnabled } }
        try {
            const result = await this.gnmi.set(target, [{ op: review.op, path: review.path, value: review.value }], [review.before])
            const after = await this.readForChange(review.path)
            this.setDone = {
                summary: result.results.length
                    ? result.results.map(r => `${r.op} ${r.path}`).join(', ')
                    : `${review.op} ${review.path}`,
                afterText: this.valueBeforeText(after),
            }
            this.setStage = 'done'
            this.notifications.info(`Change applied to ${this.profile.name}`)
        } catch (err) {
            this.setError = (err as Error).message
            this.setStage = 'edit'
            this.setReview = null
        } finally {
            this.scheduleCheck()
        }
    }

    /** Reveal this target's change log file. */
    showChangeLog (): void {
        if (!this.changeLog.read(this.profile, 1).length) {
            this.notifications.notice('No changes have been sent to this target yet.')
            return
        }
        this.platform.showItemInFolder(this.changeLog.fileFor(this.profile))
    }

    /** The trimmed path when the change is complete, otherwise null and the reason in setError. */
    private checkedSetPath (op: GnmiSetOperation, value: unknown): string | null {
        try {
            const [change] = validateSetChanges([{ op, path: this.setPath, value }])
            return change.path
        } catch (err) {
            this.setError = (err as Error).message
            return null
        }
    }

    /** The value at a path as one JSON value (a leaf, or path → value for several). */
    private async readForChange (path: string): Promise<GnmiValueBefore> {
        try {
            const notifications = (await this.gnmi.get(this.profile, [path], 'ALL')).filter(n => n.kind === 'update')
            if (!notifications.length) { return { path, missing: true } }
            if (notifications.length === 1) { return { path, value: notifications[0].value } }
            return { path, value: Object.fromEntries(notifications.map(n => [n.path, n.value])) }
        } catch (err) {
            const { message } = err as Error
            const rpc = gnmicRpcError(message)
            if (rpc?.code === 'NotFound') { return { path, missing: true } }
            return { path, error: rpc ? `${rpc.code}: ${rpc.desc}` : message.split('\n').find(Boolean) ?? 'unknown error' }
        }
    }

    private valueBeforeText (read: GnmiValueBefore): string {
        if (read.missing) { return '(not set)' }
        if (read.error) { return `(couldn't read it: ${read.error})` }
        return this.getValueText(read.value)
    }

    /** A Get value as text: strings as they are, everything else as JSON. */
    private getValueText (value: unknown): string {
        if (typeof value === 'string') { return value }
        if (value === null || value === undefined) { return 'null' }
        try {
            return JSON.stringify(value, null, 2)
        } catch {
            return '[uninspectable]'
        }
    }

    // ─── Saved subscriptions ────────────────────────────────────────

    get savedSubscriptions (): GnmiSavedSubscription[] {
        return this.profile.options.savedSubscriptions ?? []
    }

    isSubscriptionSaved (sub: ActiveSubscription): boolean {
        return this.savedSubscriptions.some(s => sameSpec(s, sub))
    }

    /** Saves every subscription of this tab so that they start with it. */
    async saveAllAsAutoStart (): Promise<void> {
        const saved = this.savedSubscriptions.map(s => this.subscriptions.some(x => sameSpec(x, s)) ? { ...s, autoStart: true } : s)
        const added = this.subscriptions.filter(s => !this.isSubscriptionSaved(s)).map(s => this.savedFrom(s, true))
        if (await this.saveSubscriptions([...saved, ...added])) {
            this.notifications.info('Saved. These subscriptions start whenever this target is opened.')
        }
    }

    async toggleSaved (sub: ActiveSubscription): Promise<void> {
        const others = this.savedSubscriptions.filter(s => !sameSpec(s, sub))
        await this.saveSubscriptions(others.length < this.savedSubscriptions.length ? others : [...others, this.savedFrom(sub, false)])
    }

    subscribeFromSaved (saved: GnmiSavedSubscription): void {
        this.addSpec(saved)
    }

    async toggleSavedAutoStart (saved: GnmiSavedSubscription): Promise<void> {
        await this.saveSubscriptions(this.savedSubscriptions.map(s => s.id === saved.id ? { ...s, autoStart: !s.autoStart } : s))
    }

    async removeSaved (saved: GnmiSavedSubscription): Promise<void> {
        await this.saveSubscriptions(this.savedSubscriptions.filter(s => s.id !== saved.id))
    }

    async toggleStar (path: string): Promise<void> {
        const { starred } = this.views
        if (!starred.delete(path)) { starred.add(path) }
        await this.profilesService.updateProfileOptions(this.profile.id, { starredPaths: [...starred] })
        this.scheduleCheck()
    }

    private savedFrom (sub: ActiveSubscription, autoStart: boolean): GnmiSavedSubscription {
        return { id: `sav-${Date.now()}-${sub.id}`, ...specOf(sub), autoStart }
    }

    private async saveSubscriptions (savedSubscriptions: GnmiSavedSubscription[]): Promise<boolean> {
        const saved = await this.profilesService.updateProfileOptions(this.profile.id, { savedSubscriptions })
        if (saved) {
            this.refreshProfile()
        } else {
            this.notifications.notice('This target was opened by quick connect. Save it as a profile to keep subscriptions with it.')
        }
        this.scheduleCheck()
        return saved
    }

    // ─── Path catalog picker ────────────────────────────────────────

    /** Filtered catalog groups matching the current query. Cheap enough to recompute per CD tick. */
    get catalogGroups (): GnmiCatalogGroup[] {
        return this.catalog.search(this.catalogQuery)
    }

    /** Total entry count across all currently-filtered groups — for the "N results" chip. */
    get catalogResultCount (): number {
        return this.catalogGroups.reduce((sum, g) => sum + g.entries.length, 0)
    }

    toggleCatalogVisible (): void {
        this.catalogVisible = !this.catalogVisible
        if (this.catalogVisible && !this.catalogExpanded && this.catalogGroups.length) {
            // Auto-expand the first category so the picker's not a wall
            // of collapsed headers on first open.
            this.catalogExpanded = this.catalogGroups[0].category
        }
    }

    /** A search shows what it found, not only in which groups. */
    catalogGroupOpen (category: string): boolean {
        return !!this.catalogQuery.trim() || this.catalogExpanded === category
    }

    toggleCatalogGroup (category: string): void {
        this.catalogExpanded = this.catalogExpanded === category ? null : category
    }

    /**
     * Pick a catalog entry — fills the path input + applies the entry's
     * suggested mode / stream-mode / interval when present. Doesn't
     * auto-subscribe: user reviews the pre-filled form and clicks
     * Subscribe. This is deliberate — some paths have big blast
     * radius (subtree subscribes) and one extra click is worth the
     * accidental-subscribe protection.
     */
    pickCatalogEntry (entry: GnmiCatalogEntry): void {
        this.newSubPath = entry.path
        if (entry.suggestedMode) {
            this.mode = entry.suggestedMode
        }
        if (entry.suggestedStreamMode) {
            this.streamMode = entry.suggestedStreamMode
        }
        if (entry.suggestedIntervalSec) {
            this.sampleIntervalSec = entry.suggestedIntervalSec
        }
    }

    trackCatalogGroup = (_: number, g: GnmiCatalogGroup): string => g.category
    trackCatalogEntry = (_: number, e: GnmiCatalogEntry): string => e.path

    trackSubById = (_: number, s: ActiveSubscription): number => s.id
    trackSavedById = (_: number, s: GnmiSavedSubscription): string => s.id

    // ─── Report ─────────────────────────────────────────────────────

    /** Everything on screen as one HTML file. */
    downloadReport (): void {
        const { options, name } = this.profile
        const report: TelemetryReportOptions = {
            kind: 'gNMI', name,
            facts: [['Target', this.targetAddress], ['Security', options.security ?? 'tls'], ['gNMI version', this.capabilities?.gnmiVersion ?? '—']],
            table: {
                title: 'Subscriptions',
                columns: ['Path', 'Mode', 'Interval', 'Received', 'State'],
                rows: this.subscriptions.map(s => [
                    s.path, modeText(s), hasInterval(s) ? `${s.sampleIntervalSec} s` : '—',
                    s.receiveCount.toLocaleString('en-US'), s.running ? 'running' : 'stopped',
                ]),
            },
        }
        this.notifications.info(`Report saved as ${downloadReport(telemetryReport(this.views, report), 'gnmi', name)}`)
    }
}
