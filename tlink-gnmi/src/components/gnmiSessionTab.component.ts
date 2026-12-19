/* eslint-disable @typescript-eslint/explicit-module-boundary-types */
import { ChangeDetectionStrategy, ChangeDetectorRef, Component, Injector, Input, NgZone, OnDestroy } from '@angular/core'
import { Subscription } from 'rxjs'
import { BaseTabComponent, NotificationsService, PlatformService, ProfilesService, TelemetrySample, TelemetrySourceRef } from 'tlink-core'
import { GnmiCapabilities, GnmiNotification, GnmiProfile, GnmiSavedSubscription, GnmiSetOperation, GnmiStreamMode, GnmiSubscribeMode } from '../api'
import { GnmiService } from '../services/gnmi.service'
import { GnmiTelemetryBroker } from '../services/telemetryBroker.service'
import { FormattedValue, GnmiValueFormatterService } from '../services/valueFormatter.service'
import { GnmiCatalogEntry, GnmiCatalogGroup, GnmiPathCatalogService } from '../services/pathCatalog.service'
import { GnmiHistoryRetentionService } from '../services/historyRetention.service'
import { GnmiGetDataType, gnmicRpcError, parseSetValue, validateSetChanges } from '../services/gnmicOutput'
import { GnmiChangeLogService, GnmiValueBefore } from '../services/changeLog.service'

/** Center-pane view mode. Wire is the original per-notification log. */
export type ViewMode = 'wire' | 'latest' | 'graphical'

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

/**
 * One row rendered in the live-stream table. We keep a monotonic id so
 * Angular's *ngFor trackBy can cheaply diff after a large batch of
 * updates without recomputing keys, and cache a truncated preview so
 * the row doesn't re-JSON-stringify on every change detection pass.
 */
interface StreamRow {
    id: number
    timestampNs: number
    path: string
    value: unknown
    valuePreview: string
    kind: 'update' | 'delete'
    subscriptionId: string
}

/**
 * One deduped path in Latest values / Graphical views. Holds the
 * current value, previous value (for delta), a bounded numeric-only
 * history buffer for the sparkline / chart, and the last-updated
 * timestamp so the row can render "N seconds ago".
 *
 * Non-numeric values still populate lastValue/prevValue but skip the
 * history buffer — a sparkline over strings would be meaningless.
 */
interface LatestEntry {
    path: string
    lastValue: unknown
    prevValue: unknown
    lastTimestampNs: number
    firstTimestampNs: number
    updateCount: number
    /** Cached formatted view. Recomputed on each update; template reads. */
    formatted: FormattedValue
    /** Cached formatted previous value — used to detect a text-level Δ for non-numeric kinds. */
    prevFormatted: FormattedValue
    /** Numeric history for the sparkline, oldest first. Bounded by MAX_HISTORY. */
    history: number[]
    /**
     * Wall-clock timestamps (ms) for each history sample, parallel to
     * `history`. Kept alongside so a windowed chart view can slice by
     * time regardless of how bursty the sample rate is. `historyTs[i]`
     * corresponds to `history[i]`.
     */
    historyTs: number[]
}

/** One row rendered in the Latest-values view — path + entry + group. */
interface LatestRow {
    entry: LatestEntry
    /** Short path (last two segments) for the row's leading column. */
    shortPath: string
}

/**
 * A group of Latest rows sharing the same parent path + list-key.
 * All /components/component[name=RE0:CPU0]/cpu/utilization/state/*
 * leaves collapse into one group so 8 CPUs × 7 leaves render as 8
 * distinct sections instead of 56 flat rows.
 */
interface LatestGroup {
    /** Stable id — used for *ngFor trackBy. */
    id: string
    /** Group header prefix, e.g. .../cpu/utilization/state. */
    prefixPath: string
    /** List-key chip, e.g. RE0:CPU0. Null when the group has no key. */
    key: string | null
    rows: LatestRow[]
}

/** A candidate metric for the Graphical view — one leaf shared by ≥2 components. */
interface GraphMetric {
    /** Suffix segment used as the metric label (e.g. "instant"). */
    leaf: string
    /** Full unique leaf pattern — parent-relative, used for matching. */
    signature: string
    /** How many components emit this leaf right now. */
    componentCount: number
}

/** One card in the Graphical view — a component's history for the selected metric. */
interface GraphCard {
    /** List-key value shown as the card title (falls back to full path when there's no key). */
    label: string
    entry: LatestEntry
}

/**
 * Blob persisted by getRecoveryToken() and passed back on tab restore
 * via the @Input savedState. Deliberately minimal — just enough to
 * re-subscribe. Stream history isn't restored because a subscription
 * is a live stream that negotiates fresh with the target anyway.
 */
export interface GnmiRecoverySavedState {
    /** Snapshot of active subscriptions at tab-close time. */
    activeSubscriptions: GnmiRecoveredSubscription[]
    /** Center-pane view mode the user was on. */
    viewMode?: ViewMode
}

/** One recovered subscription — enough to reissue the subscribe RPC. */
export interface GnmiRecoveredSubscription {
    path: string
    mode: GnmiSubscribeMode
    streamMode: GnmiStreamMode
    sampleIntervalSec: number
}

/** One axis tick — position in viewBox space plus its display label. */
interface AxisTick {
    pos: number
    label: string
}

/** Full data model for the expanded chart view. */
interface ExpandedChart {
    line: string
    area: string
    min: number
    max: number
    sampleCount: number
    windowSpanLabel: string
    useRate: boolean
    yTicks: AxisTick[]
    xTicks: AxisTick[]
    chartX0: number; chartX1: number
    chartY0: number; chartY1: number
    hover: ExpandedChartHover | null
}

/** Tooltip contents for the hover crosshair. */
interface ExpandedChartHover {
    x: number
    y: number
    value: string
    unit: string
    ago: string
}

/**
 * User-configured entry in the left pane. Owns the underlying
 * GnmiSubscribeHandle so we can tear it down when the row is removed
 * without going through the service.
 */
interface ActiveSubscription {
    id: string
    path: string
    mode: GnmiSubscribeMode
    streamMode: GnmiStreamMode
    sampleIntervalSec: number
    running: boolean
    receiveCount: number
    /**
     * rxjs subscription returned by the broker's `observe()`. Null
     * when the row is paused / stopped; non-null otherwise. Teardown
     * calls `unsubscribe()`, which decrements the broker's ref count
     * (grace timer closes the gnmic subprocess if no other observer
     * holds the same key — e.g. a dashboard tile keeping it alive).
     */
    brokerSub: Subscription | null
    /** Error-channel subscription, torn down alongside `brokerSub`. */
    brokerErrorSub: Subscription | null
    lastError?: string
    /**
     * Count of transient errors observed since the last successful
     * notification. Reset to 0 when data lands, so a healthy sub reads
     * "0 err" and a flapping sub grows a visible counter. Reveals
     * reconnect storms that would otherwise stay invisible (transient
     * errors don't fire toast notifications to avoid spam).
     */
    transientErrorCount: number
}

/**
 * Session tab for one gNMI target.
 *
 * State model:
 *   - `subscriptions` — user-configured entries in the left pane.
 *     Each owns its own gnmic subprocess via `handle`. Simpler than
 *     multiplexing paths through a single subprocess (attribution +
 *     lifecycle become trivial), at the cost of one TCP connection
 *     per subscription. Fine for typical 5-20 subscription counts.
 *   - `stream` — ring buffer of the last MAX_STREAM_ROWS notifications
 *     across ALL subscriptions, newest first. Older rows drop off the
 *     end silently; a "receive N since clear" counter tells the user
 *     how much they've dropped in the header.
 *   - `paused` — freezes stream-list updates for the UI but keeps
 *     receiving in the background; `pendingSincePause` shows the
 *     backlog count and drains on resume.
 *
 * The three panes bind straight to arrays on this component — no
 * observables, no store. Angular's default change detection handles
 * ~10 updates/sec fine; if we ever push past that we can switch to
 * OnPush + explicit markForCheck.
 */
@Component({
    selector: 'gnmi-session-tab',
    templateUrl: './gnmiSessionTab.component.pug',
    styleUrls: ['./gnmiSessionTab.component.scss'],
    // OnPush cuts change-detection cost dramatically on the Graphical
    // view — with 40+ cards each calling chartPaths() + deltaOf() +
    // ageLabel(), default CD was thrashing every gnmic notification
    // (5-10 Hz × 46 cards = ~500 recomputations per second) and
    // reliably hanging the tab. OnPush + scheduleCheck() below caps
    // CD to ~10 Hz regardless of notification rate; the visible
    // stream still updates smoothly because that's already faster
    // than the eye can distinguish.
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class GnmiSessionTabComponent extends BaseTabComponent implements OnDestroy {
    @Input() profile: GnmiProfile

    /**
     * Recovery payload — populated by GnmiRecoveryProvider when the
     * tab is restored across an app restart. Shape mirrors what
     * getRecoveryToken() emits: a list of the previously-active
     * subscriptions to re-subscribe as soon as the tab boots.
     */
    @Input() savedState: GnmiRecoverySavedState | null = null

    /** Maximum notifications kept in the live-stream ring buffer. */
    private static readonly MAX_STREAM_ROWS = 1000
    /** Truncate rendered value strings past this length. Full value stays available in row-detail. */
    private static readonly VALUE_PREVIEW_LEN = 240
    /**
     * Sparkline / chart-card history depth per path. At 10s sample
     * interval that's ~83 min of retained data per path — comfortably
     * covers "let me look at the last hour" without spending real
     * memory. Renderers can window this further via chartWindowSec
     * without changing the buffer.
     */
    private static readonly MAX_HISTORY = 500

    /** How many seconds of history the Graphical chart cards visualize. 0 = all retained history. */
    chartWindowSec = 0

    /**
     * Chart display mode.
     *   - 'auto' (default): counter leaves (in-pkts, in-octets,
     *     *-count, etc.) render as RATE; everything else renders as
     *     the raw value.
     *   - 'value': always plot the raw sample value.
     *   - 'rate':  always plot per-second delta between consecutive
     *     samples.
     * A monotonic counter plotted raw is boring ("line always goes
     * up-and-right"); plotted as rate you can see traffic bursts,
     * bandwidth patterns, error spikes. Rate view is the standard for
     * counter telemetry — matches what SNMP/telemetry dashboards do.
     */
    chartDisplay: 'auto' | 'value' | 'rate' = 'auto'
    chartDisplayChoices: { label: string; value: 'auto' | 'value' | 'rate' }[] = [
        { label: 'Auto', value: 'auto' },
        { label: 'Value', value: 'value' },
        { label: 'Rate', value: 'rate' },
    ]

    /**
     * Card size for the Graphical grid. Drives the CSS grid's
     * auto-fit minmax min-width via a --gr-card-min CSS variable set
     * on the .gr-grid host: compact = 170px, normal = 210px (default),
     * large = 340px. On a wide monitor "compact" fits 5-6 cards per
     * row for at-a-glance scanning; "large" fits 2-3 with more chart
     * detail per card.
     */
    chartCardSize: 'compact' | 'normal' | 'large' = 'normal'
    chartCardSizeChoices: { label: string; value: 'compact' | 'normal' | 'large'; minPx: number }[] = [
        { label: 'Compact', value: 'compact', minPx: 170 },
        { label: 'Normal', value: 'normal', minPx: 210 },
        { label: 'Large', value: 'large', minPx: 340 },
    ]

    /** Pixel width the CSS variable resolves to for the current chartCardSize. */
    get chartCardMinPx (): number {
        return this.chartCardSizeChoices.find(c => c.value === this.chartCardSize)?.minPx ?? 210
    }

    /**
     * When set, the Graphical grid is replaced by a full-pane detailed
     * chart for this specific path. Stored as PATH not entry reference
     * so a clear-and-recreate elsewhere doesn't orphan the view.
     */
    expandedEntryPath: string | null = null

    /** Hover state for the expanded chart — sample index the mouse is closest to. */
    hoverIndex: number | null = null

    /**
     * When set, Latest + Graphical filter to only entries whose full
     * path starts with the selected subscription's path (ignoring
     * [key=X] list-keys). Click a subscription in the left pane to
     * focus; click again to unfocus. Null = show entries from every
     * active subscription (previous default).
     */
    focusedSubscriptionId: string | null = null

    /** Timestamps parallel to history entries, so we can window by wall-clock. */
    private static readonly WINDOW_CHOICES: { label: string; sec: number }[] = [
        { label: '1m', sec: 60 },
        { label: '5m', sec: 300 },
        { label: '15m', sec: 900 },
        { label: '30m', sec: 1800 },
        { label: '1h', sec: 3600 },
        { label: 'All', sec: 0 },
    ]

    chartWindowChoices = GnmiSessionTabComponent.WINDOW_CHOICES

    // ─── Left pane state ────────────────────────────────────────────
    subscriptions: ActiveSubscription[] = []
    newSubPath = ''

    // ─── RPC control pane state ─────────────────────────────────────
    mode: GnmiSubscribeMode = 'STREAM'
    streamMode: GnmiStreamMode = 'SAMPLE'
    sampleIntervalSec = 10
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

    // ─── Center pane state ──────────────────────────────────────────
    /** Which view is showing in the center pane. */
    viewMode: ViewMode = 'wire'
    stream: StreamRow[] = []
    filter = ''
    paused = false
    pendingSincePause = 0
    selectedRow: StreamRow | null = null
    totalReceived = 0
    /** Rolling messages-per-second, updated on a 1-Hz timer. */
    receiveRate = 0

    /**
     * Dedupe map for Latest / Graphical views — one entry per unique
     * path with its current value + numeric history for the sparkline.
     * Populated in `onNotification` alongside the wire-log push, so
     * the two views stay in sync without a second data flow.
     *
     * Public for the template to read via getters (Angular templates
     * can't access private fields on the component instance).
     */
    latestByPath = new Map<string, LatestEntry>()

    /**
     * When the user hasn't picked a metric for the Graphical view, we
     * auto-select the first numeric leaf that ≥2 subscribed components
     * share. Sticky once set so the auto-selection doesn't jitter as
     * new subscriptions land — user can override with graphicalMetric.
     */
    graphicalMetric: string | null = null

    /**
     * Stable "current time" tick, updated once per second by the
     * rateTimer. Age / freshness getters read from this instead of
     * Date.now() so their value stays constant across Angular's two
     * dev-mode CD passes — otherwise the second half of the pass
     * observes a fresher timestamp and throws NG0100
     * (ExpressionChangedAfterItHasBeenCheckedError).
     */
    now = Date.now()

    // Internal counters/timers.
    private rowIdSeq = 0
    private prevTotalForRate = 0
    private rateTimer: ReturnType<typeof setInterval> | null = null
    /**
     * When paused, notifications accumulate here and merge into `stream`
     * on resume — so the user doesn't lose the burst that landed while
     * they were reading a specific row.
     */
    private pausedBuffer: StreamRow[] = []
    /**
     * Latest values / Graphical views are computed getters. They can
     * recompute up to once per notification (~10Hz worst case) which
     * is cheap for our data shapes but starts adding up as the map
     * grows. Cache the last derivation and invalidate on new data.
     */
    private latestGroupsCache: { seq: number; groups: LatestGroup[] } = { seq: -1, groups: [] }
    private graphicalCache: { seq: number; metric: string | null; cards: GraphCard[] } =
        { seq: -1, metric: null, cards: [] }

    /**
     * Candidates cache. Same latestDirtySeq invalidation as the other
     * derived getters — critical here because the metric dropdown's
     * *ngFor was tearing down and recreating <option> elements on
     * every CD tick, which closed the dropdown mid-click and made it
     * impossible to select a metric under active telemetry.
     */
    private candidatesCache: { seq: number; list: GraphMetric[] } = { seq: -1, list: [] }

    private latestDirtySeq = 0

    // NB: `config: ConfigService` is inherited protected on BaseTabComponent
    // — no need to redeclare or re-inject.
    private gnmi: GnmiService
    private broker: GnmiTelemetryBroker
    private notifications: NotificationsService
    private formatter: GnmiValueFormatterService
    private profilesService: ProfilesService
    private catalog: GnmiPathCatalogService
    private retention: GnmiHistoryRetentionService
    private changeLog: GnmiChangeLogService
    private platform: PlatformService
    private zone: NgZone
    private cdr: ChangeDetectorRef

    /**
     * Throttled CD-scheduling state. Under OnPush, notifications need
     * to explicitly ask Angular to re-check the view; scheduling a
     * markForCheck on every notification would defeat the point.
     * pendingCheckTimer being non-null means a check is already
     * queued, so subsequent notifications collapse into one CD pass.
     */
    private pendingCheckTimer: ReturnType<typeof setTimeout> | null = null
    /** Cap CD passes at ~10 Hz. Fast enough that the human eye can't tell it's throttled. */
    private static readonly CD_THROTTLE_MS = 100

    // ─── Path catalog picker state ─────────────────────────────────
    /** Text filter over the catalog picker. */
    catalogQuery = ''
    /** Which category accordion is currently expanded. Null = collapsed. */
    catalogExpanded: string | null = null
    /** Whether the whole catalog picker panel is visible. Collapses by default to keep the right pane calm. */
    catalogVisible = false

    constructor (injector: Injector) {
        super(injector)
        this.gnmi = injector.get(GnmiService)
        this.broker = injector.get(GnmiTelemetryBroker)
        this.notifications = injector.get(NotificationsService)
        this.formatter = injector.get(GnmiValueFormatterService)
        this.profilesService = injector.get(ProfilesService)
        this.catalog = injector.get(GnmiPathCatalogService)
        this.retention = injector.get(GnmiHistoryRetentionService)
        this.changeLog = injector.get(GnmiChangeLogService)
        this.platform = injector.get(PlatformService)
        this.zone = injector.get(NgZone)
        this.cdr = injector.get(ChangeDetectorRef)
        // NB: title is set in ngOnInit, deferred a microtask, to sidestep
        // ExpressionChangedAfterItHasBeenCheckedError. Setting it here
        // AND in ngOnInit trips the check because the parent tab-header
        // reads it between the two writes.
    }

    ngOnInit (): void {
        // profile is @Input — declared present but Angular may not
        // have bound it yet when this fires. Guard defensively.
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
        const label = this.profile ? `gNMI · ${this.profile.name}` : 'gNMI'
        // Defer to next microtask so the parent tab-header has already
        // committed its initial read; setting synchronously here throws
        // NG0100 (ExpressionChangedAfterItHasBeenCheckedError).
        void Promise.resolve().then(() => this.setTitle(label))
        // Hydrate latestByPath from on-disk retention before subs
        // start. Fires only when the profile has opted in via
        // savedHistoryDays; a no-op otherwise. Loaded samples flow
        // through the same updateLatestEntry path as live
        // notifications, so history + delta + sparkline all populate
        // consistently — no special "loaded from disk" bucket.
        this.retention.load(this.profile, (path, ts, value) => {
            this.updateLatestEntry({
                path, timestampNs: ts, value, kind: 'update', target: this.profile.name,
            })
        })
        // Prune files past the retention window so a profile left
        // running for weeks doesn't hoard disk.
        this.retention.prune(this.profile)

        // Kick off a Capabilities fetch in the background so the right
        // pane has something to show. Non-blocking — user can already
        // add subscriptions while this races.
        void this.loadCapabilities()

        // 1-Hz timer runs the wall-clock tick + msg/s calc. Fires
        // outside Angular's zone so it doesn't hijack CD scheduling;
        // scheduleCheck() below batches the actual CD pass with any
        // in-flight notification updates so age labels tick at 1 Hz
        // regardless of notification volume. Under OnPush, plain
        // zone.run does NOT force this component to re-check —
        // markForCheck is required, which scheduleCheck handles.
        this.zone.runOutsideAngular(() => {
            this.rateTimer = setInterval(() => {
                const nextNow = Date.now()
                const delta = this.totalReceived - this.prevTotalForRate
                this.prevTotalForRate = this.totalReceived
                this.now = nextNow
                if (delta !== this.receiveRate) {
                    this.receiveRate = delta
                }
                this.scheduleCheck()
            }, 1000)
        })

        // Union both sources for what to auto-subscribe on tab open:
        //   1. Recovery savedState — subs that were running when the
        //      app last closed. Restore verbatim.
        //   2. Saved subs flagged autoStart=true — user's opt-in
        //      "always run this on tab open" list.
        // Dedupe by (path, mode, stream-mode, interval) so a sub that
        // lives in BOTH sources spawns only once.
        //
        // Previous behavior was "recovery OR autoStart" which broke
        // the natural user expectation: after a close+reopen with
        // recovery data present, subs marked autoStart in Saved
        // wouldn't actually fire even when they weren't in the
        // recovery set.
        const toStart: GnmiRecoveredSubscription[] = []
        const seen = new Set<string>()
        const specKey = (s: GnmiRecoveredSubscription): string =>
            `${s.path}|${s.mode}|${s.streamMode}|${s.sampleIntervalSec}`

        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
        if (this.savedState?.activeSubscriptions?.length) {
            for (const s of this.savedState.activeSubscriptions) {
                toStart.push(s)
                seen.add(specKey(s))
            }
            if (this.savedState.viewMode) {
                this.viewMode = this.savedState.viewMode
            }
        }
        for (const saved of this.savedSubscriptions) {
            if (!saved.autoStart) { continue }
            const spec: GnmiRecoveredSubscription = {
                path: saved.path,
                mode: saved.mode,
                streamMode: saved.streamMode,
                sampleIntervalSec: saved.sampleIntervalSec,
            }
            if (seen.has(specKey(spec))) { continue }
            toStart.push(spec)
            seen.add(specKey(spec))
        }
        for (const s of toStart) {
            this.spawnSubscription(s)
        }
    }

    /**
     * Serialize live tab state so tlink-core's tab-recovery layer can
     * persist it and hand it back on next app boot. Returning null
     * would skip recovery entirely; we always return a token so the
     * tab reopens on its own target even if no subs were live.
     */
    async getRecoveryToken (): Promise<any> {
        return {
            type: 'app:gnmi-tab',
            profile: this.profile,
            savedState: {
                activeSubscriptions: this.subscriptions.map(s => ({
                    path: s.path,
                    mode: s.mode,
                    streamMode: s.streamMode,
                    sampleIntervalSec: s.sampleIntervalSec,
                })),
                viewMode: this.viewMode,
            } satisfies GnmiRecoverySavedState,
        }
    }

    ngOnDestroy (): void {
        for (const sub of this.subscriptions) {
            sub.brokerSub?.unsubscribe()
            sub.brokerErrorSub?.unsubscribe()
            sub.brokerSub = null
            sub.brokerErrorSub = null
        }
        if (this.rateTimer) {
            clearInterval(this.rateTimer)
        }
        if (this.pendingCheckTimer) {
            clearTimeout(this.pendingCheckTimer)
        }
        // Final flush — buffered writes from the last ~2s of the
        // session would otherwise be lost when the tab closes.
        this.retention.flush(this.profile)
    }

    /**
     * Queue a change-detection pass, coalescing bursts. First caller
     * schedules a real setTimeout; subsequent callers within the
     * throttle window are no-ops (their state changes fold into the
     * same pass).
     *
     * Uses detectChanges() rather than markForCheck() because gnmic
     * subprocess events may fire outside Zone.js's patched surface in
     * Electron — a markForCheck alone doesn't reliably trigger the
     * tick that processes the flag. detectChanges bypasses that by
     * running CD directly on this component; we still throttle to
     * 10 Hz so a fan-out subscribe can't storm.
     *
     * Wrapped in zone.run so any downstream event bindings that fire
     * during CD (unlikely but possible via structural directives)
     * are still tracked by the Angular zone.
     */
    private scheduleCheck (): void {
        if (this.pendingCheckTimer) { return }
        this.zone.runOutsideAngular(() => {
            this.pendingCheckTimer = setTimeout(() => {
                this.pendingCheckTimer = null
                this.zone.run(() => {
                    try {
                        this.cdr.detectChanges()
                    } catch {
                        // View has been destroyed between scheduleCheck
                        // and now (tab close) — swallow; ngOnDestroy
                        // also clears the timer but a race is possible.
                    }
                })
            }, GnmiSessionTabComponent.CD_THROTTLE_MS)
        })
    }

    // ─── Subscription lifecycle ─────────────────────────────────────

    async addSubscription (): Promise<void> {
        const path = this.newSubPath.trim()
        if (!path) { return }
        this.newSubPath = ''
        this.spawnSubscription({
            path,
            mode: this.mode,
            streamMode: this.streamMode,
            sampleIntervalSec: this.sampleIntervalSec,
        })
    }

    /**
     * Create an ActiveSubscription record + start it. Extracted so both
     * addSubscription (user typed a path) and the tab-open auto-start
     * paths (recovery + saved-autoStart) share the same construction
     * shape without duplicating field initialization.
     */
    private spawnSubscription (spec: GnmiRecoveredSubscription): ActiveSubscription {
        const sub: ActiveSubscription = {
            id: `${Date.now()}-${Math.floor((this.rowIdSeq + 1) % 1000)}`,
            path: spec.path,
            mode: spec.mode,
            streamMode: spec.streamMode,
            sampleIntervalSec: spec.sampleIntervalSec,
            running: false,
            receiveCount: 0,
            brokerSub: null,
            brokerErrorSub: null,
            transientErrorCount: 0,
        }
        this.subscriptions = [...this.subscriptions, sub]
        this.startSubscription(sub)
        return sub
    }

    removeSubscription (sub: ActiveSubscription): void {
        sub.brokerSub?.unsubscribe()
        sub.brokerErrorSub?.unsubscribe()
        sub.brokerSub = null
        sub.brokerErrorSub = null
        this.subscriptions = this.subscriptions.filter(s => s !== sub)
    }

    /**
     * Click a subscription row to focus — Latest + Graphical views
     * scope to only entries produced by that subscribe. Click the
     * same row again to unfocus.
     *
     * Match is by path prefix with [key=X] list-keys stripped from
     * the entry path, so a subscription to
     * /interfaces/interface/state/counters matches every fanned-out
     * /interfaces/interface[name=X]/state/counters/* entry.
     */
    toggleSubscriptionFocus (sub: ActiveSubscription): void {
        this.focusedSubscriptionId = this.focusedSubscriptionId === sub.id ? null : sub.id
        // Invalidate the derived caches so the next getter call
        // recomputes with the new focus filter applied.
        this.latestDirtySeq += 1
    }

    /** Currently-focused subscription, or null when showing all. */
    get focusedSubscription (): ActiveSubscription | null {
        if (!this.focusedSubscriptionId) { return null }
        return this.subscriptions.find(s => s.id === this.focusedSubscriptionId) ?? null
    }

    /**
     * Does an entry path fall under a subscribe path? Normalizes over
     * middle list-keys: a sub to `.../interface/state/counters`
     * matches an entry at `.../interface[name=et-0/0/0]/state/counters/in-pkts`.
     */
    private entryMatchesSubscription (entryPath: string, subPath: string): boolean {
        const normalized = entryPath.replace(/\[[^\]]+\]/g, '')
        const normalizedSub = subPath.replace(/\[[^\]]+\]/g, '')
        return normalized.startsWith(normalizedSub)
    }

    toggleSubscription (sub: ActiveSubscription): void {
        if (sub.running) {
            // Pause semantics shift in M4.2b: unsubscribing from the
            // broker drops the ref count for this key. If a dashboard
            // tile (or another session tab) still observes the same
            // key, the subprocess stays alive — the user's view of
            // this sub freezes without killing the device poll. If
            // no one else observes, the broker's grace timer closes
            // the subprocess after ~500ms.
            sub.brokerSub?.unsubscribe()
            sub.brokerErrorSub?.unsubscribe()
            sub.brokerSub = null
            sub.brokerErrorSub = null
            sub.running = false
        } else {
            this.startSubscription(sub)
        }
    }

    private startSubscription (sub: ActiveSubscription): void {
        try {
            const ref: TelemetrySourceRef = {
                kind: 'gnmi',
                profileId: this.profile.id,
                mode: sub.mode,
                streamMode: sub.streamMode,
                sampleIntervalSec: sub.sampleIntervalSec,
            }
            sub.lastError = undefined

            // Subscribe to the sample stream first. The broker creates
            // its internal StreamEntry synchronously inside this call's
            // Observable factory, so a subsequent observeErrors() call
            // finds an entry to attach to.
            sub.brokerSub = this.broker.observe(ref, sub.path).subscribe({
                next: s => this.onBrokerSample(s, sub),
                complete: () => {
                    // Broker completes on subprocess close OR after
                    // a fatal error (which emits on observeErrors
                    // first). Mark the sub inactive but leave the UI
                    // row intact so the user can restart it.
                    sub.running = false
                    sub.brokerSub = null
                    this.scheduleCheck()
                },
            })
            sub.brokerErrorSub = this.broker.observeErrors(ref, sub.path).subscribe(
                (err: Error & { transient?: boolean }) => {
                    sub.lastError = err.message
                    if (err.transient) {
                        // Silent per-error to avoid toast spam; the
                        // counter on the sub row is the user-visible
                        // signal instead.
                        sub.transientErrorCount += 1
                    } else {
                        this.notifications.error(`gNMI subscribe error: ${err.message}`)
                    }
                    this.scheduleCheck()
                },
            )
            sub.running = true
        } catch (err) {
            sub.lastError = (err as Error).message
            this.notifications.error(`Failed to start subscription: ${sub.lastError}`)
        }
    }

    /**
     * Adapter from broker's `TelemetrySample` (path-less) to the
     * existing `onNotification` body (expects a full `GnmiNotification`).
     * The sub record already knows its path, so we reconstruct the
     * notification shape without a wire change.
     */
    private onBrokerSample (s: TelemetrySample, sub: ActiveSubscription): void {
        const n: GnmiNotification = {
            timestampNs: s.timestampNs,
            path: sub.path,
            value: s.value,
            kind: s.kind,
            target: this.profile.name,
        }
        this.onNotification(n, sub)
        // Successful data means the current "streak" of transient
        // errors has ended — reset the counter so the sub row
        // reflects healthy state.
        if (sub.transientErrorCount) { sub.transientErrorCount = 0 }
        if (sub.lastError) { sub.lastError = undefined }
        this.scheduleCheck()
    }

    // ─── Notification handling ──────────────────────────────────────

    private onNotification (n: GnmiNotification, sub: ActiveSubscription): void {
        this.totalReceived += 1
        sub.receiveCount += 1

        const row: StreamRow = {
            id: ++this.rowIdSeq,
            timestampNs: n.timestampNs,
            path: n.path,
            value: n.value,
            valuePreview: this.formatValuePreview(n.value, n.kind),
            kind: n.kind,
            subscriptionId: sub.id,
        }

        // Latest / Graphical are DE-duped views over the same stream.
        // Feed them every notification, even when the wire log is paused,
        // so switching modes shows current state instead of a stale snapshot.
        this.updateLatestEntry(n)

        // On-disk retention (no-op unless the profile opted in).
        // Runs after updateLatestEntry so the same notification lands
        // in both the in-memory buffer and the persistence layer in
        // one pass.
        this.retention.record(this.profile, n)

        if (this.paused) {
            this.pausedBuffer.push(row)
            this.pendingSincePause = this.pausedBuffer.length
            return
        }
        this.pushRow(row)
    }

    /**
     * Merge one notification into the deduped Latest map. Existing
     * entries roll their history buffer; new paths seed a fresh entry.
     * Kept private + narrow so onNotification stays readable.
     */
    private updateLatestEntry (n: GnmiNotification): void {
        const existing = this.latestByPath.get(n.path)
        const formatted = this.formatter.format(n.value, n.path)
        const nowMs = Math.floor(n.timestampNs / 1_000_000)
        if (existing) {
            existing.prevValue = existing.lastValue
            existing.prevFormatted = existing.formatted
            existing.lastValue = n.value
            existing.formatted = formatted
            existing.lastTimestampNs = n.timestampNs
            existing.updateCount += 1
            if (typeof n.value === 'number' && Number.isFinite(n.value)) {
                existing.history.push(n.value)
                existing.historyTs.push(nowMs)
                if (existing.history.length > GnmiSessionTabComponent.MAX_HISTORY) {
                    existing.history.shift()
                    existing.historyTs.shift()
                }
            }
        } else {
            const numeric = typeof n.value === 'number' && Number.isFinite(n.value)
            const entry: LatestEntry = {
                path: n.path,
                lastValue: n.value,
                prevValue: n.value,
                lastTimestampNs: n.timestampNs,
                firstTimestampNs: n.timestampNs,
                updateCount: 1,
                formatted,
                prevFormatted: formatted,
                history: numeric ? [n.value as number] : [],
                historyTs: numeric ? [nowMs] : [],
            }
            this.latestByPath.set(n.path, entry)
        }
        this.latestDirtySeq += 1
    }

    private pushRow (row: StreamRow): void {
        // Newest first at index 0; drop from tail past MAX_STREAM_ROWS.
        this.stream = [row, ...this.stream].slice(0, GnmiSessionTabComponent.MAX_STREAM_ROWS)
    }

    private formatValuePreview (value: unknown, kind: 'update' | 'delete'): string {
        if (kind === 'delete') { return '(deleted)' }
        if (value === null || value === undefined) { return 'null' }
        if (typeof value === 'string') {
            return value.length > GnmiSessionTabComponent.VALUE_PREVIEW_LEN
                ? value.slice(0, GnmiSessionTabComponent.VALUE_PREVIEW_LEN) + '…'
                : value
        }
        if (typeof value === 'number' || typeof value === 'boolean') {
            return String(value)
        }
        let json = ''
        try {
            json = JSON.stringify(value)
        } catch {
            json = '[uninspectable]'
        }
        return json.length > GnmiSessionTabComponent.VALUE_PREVIEW_LEN
            ? json.slice(0, GnmiSessionTabComponent.VALUE_PREVIEW_LEN) + '…'
            : json
    }

    // ─── Center pane controls ───────────────────────────────────────

    togglePause (): void {
        this.paused = !this.paused
        if (!this.paused && this.pausedBuffer.length) {
            // Drain oldest first so relative order in the visible list
            // matches the wire order.
            for (let i = this.pausedBuffer.length - 1; i >= 0; i--) {
                this.pushRow(this.pausedBuffer[i])
            }
            this.pausedBuffer = []
            this.pendingSincePause = 0
        }
    }

    clearStream (): void {
        this.stream = []
        this.selectedRow = null
        this.pausedBuffer = []
        this.pendingSincePause = 0
        // Wipe deduped state too — Clear should reset ALL views, not
        // just the wire log, or the user is left with a "current" view
        // that shows stale-post-clear values.
        this.latestByPath.clear()
        this.graphicalMetric = null
        this.latestDirtySeq += 1
    }

    /** Switch center-pane mode. Kept as a method (not just a bound property) so we can clear per-mode transient state (row selection, filter, etc.) on switch. */
    setViewMode (mode: ViewMode): void {
        if (mode === this.viewMode) { return }
        this.viewMode = mode
        this.selectedRow = null
    }

    /**
     * Copy the current stream (or full buffer if paused) to the
     * clipboard as JSONL — one JSON object per line, keeps full value
     * fidelity including nested objects. Best for further processing
     * with jq / scripting.
     */
    async exportStream (): Promise<void> {
        await this.exportStreamAs('jsonl')
    }

    /**
     * Copy as CSV — one row per notification, columns
     * `timestamp_iso, path, kind, value`. Values get JSON-serialized
     * inside the cell (so nested objects survive) and CSV-escaped
     * (wrap in double quotes, double any embedded quotes) per RFC-4180.
     * Best for spreadsheet ingest.
     */
    async exportStreamCsv (): Promise<void> {
        await this.exportStreamAs('csv')
    }

    /** Shared serialize+copy path. Keeps the two entry-point methods thin. */
    private async exportStreamAs (format: 'jsonl' | 'csv'): Promise<void> {
        const rows = this.paused
            ? [...this.pausedBuffer.reverse(), ...this.stream]
            : this.stream
        let text = ''
        if (format === 'jsonl') {
            text = rows
                .map(r => JSON.stringify({
                    timestamp_ns: r.timestampNs,
                    path: r.path,
                    kind: r.kind,
                    value: r.value,
                }))
                .join('\n')
        } else {
            const csvEsc = (v: string): string => `"${v.replace(/"/g, '""')}"`
            const header = 'timestamp_iso,path,kind,value'
            text = [header, ...rows.map(r => {
                const iso = new Date(Math.floor(r.timestampNs / 1_000_000)).toISOString()
                const valueStr = typeof r.value === 'string' ? r.value : JSON.stringify(r.value)
                return [iso, r.path, r.kind, valueStr].map(csvEsc).join(',')
            })].join('\n')
        }
        try {
            await navigator.clipboard.writeText(text)
            this.notifications.info(`${rows.length} rows copied as ${format.toUpperCase()}`)
        } catch (err) {
            this.notifications.error(`Copy failed: ${(err as Error).message}`)
        }
    }

    /**
     * Client-side filter — substring match against path + preview.
     * Kept simple; a regex mode can layer on top later.
     */
    get filteredStream (): StreamRow[] {
        const f = this.filter.trim().toLowerCase()
        if (!f) { return this.stream }
        return this.stream.filter(r =>
            r.path.toLowerCase().includes(f) || r.valuePreview.toLowerCase().includes(f),
        )
    }

    selectRow (row: StreamRow): void {
        this.selectedRow = this.selectedRow === row ? null : row
    }

    /**
     * JSON.stringify with indentation for the row-detail panel. Handles
     * primitives too so a scalar value doesn't blow up JSON.stringify's
     * "top-level primitives are fine but ugly" behavior.
     */
    get selectedRowJson (): string {
        if (!this.selectedRow) { return '' }
        const v = this.selectedRow.value
        if (v === null || v === undefined) { return 'null' }
        if (typeof v !== 'object') { return JSON.stringify(v) }
        try {
            return JSON.stringify(v, null, 2)
        } catch {
            return '[uninspectable]'
        }
    }

    // ─── Right pane: Capabilities panel ─────────────────────────────

    async loadCapabilities (): Promise<void> {
        this.capabilitiesLoading = true
        this.capabilitiesError = ''
        try {
            this.capabilities = await this.gnmi.capabilities(this.profile)
        } catch (err) {
            this.capabilitiesError = (err as Error).message
        } finally {
            this.capabilitiesLoading = false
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
    async copyGetResult (): Promise<void> {
        if (!this.getResult) { return }
        const values = this.getResult.notifications.map(n => ({ path: n.path, value: n.value }))
        try {
            await navigator.clipboard.writeText(JSON.stringify(values, null, 2))
            this.notifications.info(`${values.length} values copied as JSON`)
        } catch (err) {
            this.notifications.error(`Copy failed: ${(err as Error).message}`)
        }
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

    // ─── Formatting helpers used by the template ────────────────────

    formatTimestamp (ns: number): string {
        const ms = Math.floor(ns / 1_000_000)
        const d = new Date(ms)
        const hh = String(d.getHours()).padStart(2, '0')
        const mm = String(d.getMinutes()).padStart(2, '0')
        const ss = String(d.getSeconds()).padStart(2, '0')
        const mss = String(d.getMilliseconds()).padStart(3, '0')
        return `${hh}:${mm}:${ss}.${mss}`
    }

    trackRowById = (_: number, r: StreamRow): number => r.id
    trackSubById = (_: number, s: ActiveSubscription): string => s.id
    trackLatestGroup = (_: number, g: LatestGroup): string => g.id
    trackLatestRow = (_: number, r: LatestRow): string => r.entry.path
    trackGraphCard = (_: number, c: GraphCard): string => c.entry.path
    trackSavedById = (_: number, s: GnmiSavedSubscription): string => s.id
    trackCandidateByLeaf = (_: number, m: GraphMetric): string => m.leaf
    trackWindowChoiceBySec = (_: number, w: { sec: number }): number => w.sec
    trackDisplayChoiceByValue = (_: number, d: { value: string }): string => d.value
    trackCardSizeByValue = (_: number, s: { value: string }): string => s.value

    // ─── Saved subscriptions ────────────────────────────────────────

    /**
     * Getter over profile.options.savedSubscriptions so the template
     * can *ngFor without an existence check on every render. Returns
     * a fresh empty array when the profile hasn't been starred against
     * yet — never null.
     */
    get savedSubscriptions (): GnmiSavedSubscription[] {
        return this.profile.options.savedSubscriptions ?? []
    }

    /** True when an active subscription matches a saved template by (path, mode, streamMode, interval). */
    isSubscriptionSaved (sub: ActiveSubscription): boolean {
        return this.savedSubscriptions.some(s =>
            s.path === sub.path &&
            s.mode === sub.mode &&
            s.streamMode === sub.streamMode &&
            s.sampleIntervalSec === sub.sampleIntervalSec,
        )
    }

    /**
     * One-click "save current session" — snapshots every active
     * subscription into profile.options.savedSubscriptions with
     * autoStart=true, so reopening the tab (or restarting the app)
     * brings them back automatically.
     *
     * Skips subs that already have a matching saved template — we
     * don't want a double-save adding phantom duplicates. When a
     * matching entry exists but has autoStart=false, we flip it on
     * (assumption: user hit "save all" because they want them all
     * back next time).
     *
     * Empty active list → no-op with a hint toast.
     */
    async saveAllAsAutoStart (): Promise<void> {
        if (!this.subscriptions.length) {
            this.notifications.info('No active subscriptions to save')
            return
        }
        const next = [...this.savedSubscriptions]
        let added = 0
        let updated = 0
        for (const sub of this.subscriptions) {
            const existingIdx = next.findIndex(s =>
                s.path === sub.path &&
                s.mode === sub.mode &&
                s.streamMode === sub.streamMode &&
                s.sampleIntervalSec === sub.sampleIntervalSec,
            )
            if (existingIdx >= 0) {
                if (!next[existingIdx].autoStart) {
                    next[existingIdx] = { ...next[existingIdx], autoStart: true }
                    updated += 1
                }
            } else {
                next.push({
                    id: `sav-${Date.now()}-${added}-${Math.floor(Math.random() * 1000)}`,
                    path: sub.path,
                    mode: sub.mode,
                    streamMode: sub.streamMode,
                    sampleIntervalSec: sub.sampleIntervalSec,
                    autoStart: true,
                })
                added += 1
            }
        }
        if (!added && !updated) {
            this.notifications.info('All active subscriptions are already saved')
            return
        }
        await this.persistSavedSubscriptions(next)
        const parts: string[] = []
        if (added) { parts.push(`${added} saved`) }
        if (updated) { parts.push(`${updated} auto-start enabled`) }
        this.notifications.info(`Session saved — ${parts.join(', ')}. Reopen the tab to restore.`)
    }

    /**
     * Star / unstar an active subscription. Persists via
     * ProfilesService + ConfigService — the write flows through the
     * same path Settings uses so file sync + hot-reload behave
     * identically.
     */
    async toggleSaved (sub: ActiveSubscription): Promise<void> {
        const matchIdx = this.savedSubscriptions.findIndex(s =>
            s.path === sub.path &&
            s.mode === sub.mode &&
            s.streamMode === sub.streamMode &&
            s.sampleIntervalSec === sub.sampleIntervalSec,
        )
        const next = [...this.savedSubscriptions]
        if (matchIdx >= 0) {
            next.splice(matchIdx, 1)
        } else {
            next.push({
                id: `sav-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
                path: sub.path,
                mode: sub.mode,
                streamMode: sub.streamMode,
                sampleIntervalSec: sub.sampleIntervalSec,
                autoStart: false,
            })
        }
        await this.persistSavedSubscriptions(next)
        this.notifications.info(matchIdx >= 0 ? 'Subscription unstarred' : 'Subscription starred')
    }

    /** Kick off a subscribe from a saved template. Reuses the standard start path so behavior matches Add-path. */
    subscribeFromSaved (saved: GnmiSavedSubscription): void {
        this.spawnSubscription({
            path: saved.path,
            mode: saved.mode,
            streamMode: saved.streamMode,
            sampleIntervalSec: saved.sampleIntervalSec,
        })
    }

    /** Flip autoStart on a saved template. Persists immediately. */
    async toggleSavedAutoStart (saved: GnmiSavedSubscription): Promise<void> {
        const next = this.savedSubscriptions.map(s =>
            s.id === saved.id ? { ...s, autoStart: !s.autoStart } : s,
        )
        await this.persistSavedSubscriptions(next)
    }

    async removeSaved (saved: GnmiSavedSubscription): Promise<void> {
        const next = this.savedSubscriptions.filter(s => s.id !== saved.id)
        await this.persistSavedSubscriptions(next)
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

    /**
     * Central write path — mutates profile.options.savedSubscriptions
     * to a new array, forwards to ProfilesService.writeProfile (which
     * updates the config store), then flushes to disk. Split so all
     * mutations (add / remove / toggle) touch the same path and
     * config-file writes stay consistent.
     */
    private async persistSavedSubscriptions (next: GnmiSavedSubscription[]): Promise<void> {
        // Some profile shapes ship without options populated at all —
        // shouldn't happen for gNMI but the defensive init avoids
        // throwing if the profile came from a legacy config.
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
        if (!this.profile.options) {
            this.profile.options = {} as GnmiProfile['options']
        }
        this.profile.options.savedSubscriptions = next
        await this.profilesService.writeProfile(this.profile)
        await this.config.save()
    }

    // ─── Latest values view (derived) ───────────────────────────────

    /**
     * Group the deduped Latest entries by their parent path + list-key.
     * Sorting: groups by list-key alphabetically (so RE0:CPU0 comes
     * before CPU1), rows within a group by leaf name (so `avg`, `instant`,
     * `max`, `min` land in a consistent order across groups). Result
     * is cached against `latestDirtySeq` so we don't re-sort on every
     * change-detection tick.
     */
    get latestGroups (): LatestGroup[] {
        if (this.latestGroupsCache.seq === this.latestDirtySeq) {
            return this.filterLatestGroups(this.latestGroupsCache.groups)
        }
        const focus = this.focusedSubscription
        const buckets = new Map<string, { key: string | null; prefix: string; rows: LatestRow[] }>()
        for (const entry of this.latestByPath.values()) {
            if (focus && !this.entryMatchesSubscription(entry.path, focus.path)) { continue }
            const prefix = this.formatter.parentPath(entry.path)
            const key = this.formatter.lastListKey(entry.path)
            const bucketId = `${prefix}${key ?? ''}`
            let bucket = buckets.get(bucketId)
            if (!bucket) {
                bucket = { key, prefix, rows: [] }
                buckets.set(bucketId, bucket)
            }
            bucket.rows.push({
                entry,
                shortPath: this.formatter.shortPath(entry.path, 1),
            })
        }
        const groups: LatestGroup[] = [...buckets.entries()].map(([id, b]) => ({
            id,
            prefixPath: b.prefix,
            key: b.key,
            rows: b.rows.sort((a, b2) =>
                this.formatter.leafName(a.entry.path).localeCompare(this.formatter.leafName(b2.entry.path))),
        }))
        groups.sort((a, b) => (a.key ?? '').localeCompare(b.key ?? '') || a.prefixPath.localeCompare(b.prefixPath))
        this.latestGroupsCache = { seq: this.latestDirtySeq, groups }
        return this.filterLatestGroups(groups)
    }

    /**
     * Apply the toolbar filter to the group list — same substring
     * match as the wire log. A group is included when any row matches;
     * matching rows within an otherwise-hidden group still get shown.
     */
    private filterLatestGroups (groups: LatestGroup[]): LatestGroup[] {
        const f = this.filter.trim().toLowerCase()
        if (!f) { return groups }
        const out: LatestGroup[] = []
        for (const g of groups) {
            const rows = g.rows.filter(r =>
                r.entry.path.toLowerCase().includes(f) ||
                r.entry.formatted.value.toLowerCase().includes(f),
            )
            if (rows.length) { out.push({ ...g, rows }) }
        }
        return out
    }

    /**
     * Build the SVG `d` attribute for a sparkline over the entry's
     * history. Returns two paths: the stroked line + the filled area
     * underneath (already CSS-styled). Coordinates map history[i] to
     * an x=0..100, y=0..22 box; y inverts so high values sit at top.
     * Returns null when there's <2 points — a one-sample line would
     * be misleading.
     */
    sparklinePaths (entry: LatestEntry): { line: string; fill: string; endX: number; endY: number } | null {
        const h = entry.history
        if (h.length < 2) { return null }
        const min = Math.min(...h)
        const max = Math.max(...h)
        const range = max - min || 1
        const dx = 100 / (h.length - 1)
        const pts = h.map((v, i) => {
            const x = i * dx
            // Leave 2px padding top+bottom (spark box is 22px tall).
            const y = 20 - ((v - min) / range) * 16
            return [x, y] as const
        })
        const line = pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ')
        const fill = `M0 22 L${line.slice(1)} L100,22 Z`
        const [endX, endY] = pts[pts.length - 1]
        return { line, fill, endX, endY }
    }

    /**
     * Best-effort delta indicator string. Returns 'up' / 'down' / 'same'
     * plus the signed magnitude for numeric values; for non-numerics
     * it just reports 'changed' when the formatted string flipped.
     */
    deltaOf (entry: LatestEntry): { kind: 'up' | 'down' | 'same' | 'changed'; label: string } {
        // Rate-mode delta = difference between the two most recent
        // rate samples (rate at N-1 minus rate at N-2), not the raw
        // counter delta. Otherwise the card shows "1,593,437 pps"
        // next to "+70,710,362" which reads as two unrelated numbers.
        if (this.shouldPlotRate(entry.path)) {
            return this.deltaOfRate(entry)
        }
        const a = entry.lastValue
        const b = entry.prevValue
        if (typeof a === 'number' && typeof b === 'number' && Number.isFinite(a) && Number.isFinite(b)) {
            const d = a - b
            if (d > 0) {
                const f = this.formatter.format(d, entry.path)
                const unit = f.unit ? ` ${f.unit}` : ''
                return { kind: 'up', label: `▲ +${f.value}${unit}` }
            }
            if (d < 0) {
                // formatter's byte path prefixes '-' for negatives; other
                // paths return positive value strings, so we prepend the
                // sign only when it isn't already there.
                const f = this.formatter.format(d, entry.path)
                const unit = f.unit ? ` ${f.unit}` : ''
                const signed = f.value.startsWith('-') ? f.value : `-${f.value}`
                return { kind: 'down', label: `▼ ${signed}${unit}` }
            }
            return { kind: 'same', label: '·' }
        }
        if (entry.formatted.value !== entry.prevFormatted.value) {
            return { kind: 'changed', label: '≠' }
        }
        return { kind: 'same', label: '·' }
    }

    /**
     * Delta between the last two RATES rather than the last two raw
     * counters. Needs at least 3 raw samples in history (from which
     * we compute the two rates); returns "·" while collecting. Skips
     * counter resets (dv<0) same as toRateSeries does.
     */
    private deltaOfRate (entry: LatestEntry): { kind: 'up' | 'down' | 'same' | 'changed'; label: string } {
        const h = entry.history
        const ts = entry.historyTs
        if (h.length < 3) { return { kind: 'same', label: '·' } }
        const n = h.length
        const rateAt = (i: number): number | null => {
            const dt = ts[i] - ts[i - 1]
            if (dt <= 0) { return null }
            const dv = h[i] - h[i - 1]
            if (dv < 0) { return null }
            return (dv / dt) * 1000
        }
        const cur = rateAt(n - 1)
        const prev = rateAt(n - 2)
        if (cur === null || prev === null) { return { kind: 'same', label: '·' } }
        const d = cur - prev
        if (d > 0) { return { kind: 'up', label: `▲ +${this.formatRateValue(d, entry.path)} ${this.rateUnit(entry.path)}` } }
        if (d < 0) { return { kind: 'down', label: `▼ ${this.formatRateValue(d, entry.path)} ${this.rateUnit(entry.path)}` } }
        return { kind: 'same', label: '·' }
    }

    private compactNumber (n: number): string {
        if (Number.isInteger(n)) { return String(n) }
        return String(Number(n.toFixed(2)))
    }

    /**
     * Age of an entry as a compact string ("2s", "1m"). Recomputes on
     * every change-detection pass so the age ticks up while the tab
     * is open. Cheap — one Date.now() call per row.
     */
    ageLabel (entry: LatestEntry): string {
        // Read from this.now (updated by the 1-Hz timer) not Date.now()
        // so the value is stable across Angular's two dev-mode CD
        // passes; see the `now` field comment for the NG0100 details.
        const ms = this.now - Math.floor(entry.lastTimestampNs / 1_000_000)
        const s = Math.max(0, Math.round(ms / 1000))
        if (s < 60) { return `${s}s` }
        const m = Math.round(s / 60)
        if (m < 60) { return `${m}m` }
        return `${Math.round(m / 60)}h`
    }

    /** True when the row updated in the last ~5s. Drives the pulse dot. */
    isFresh (entry: LatestEntry): boolean {
        return this.now - Math.floor(entry.lastTimestampNs / 1_000_000) < 5000
    }

    // ─── Graphical view (derived) ───────────────────────────────────

    /**
     * Candidate leaves for the Graphical metric — every leaf that has
     * at least one numeric entry we could plot. Sorted by fan-out (most
     * components first, then leaf name), so a "cpu instant across 8
     * cores" picks before a "memory used across 1 device".
     *
     * NB: only NUMERIC entries count. A subscribe that only emits
     * strings (e.g. hostname) shouldn't offer itself as a chart-able
     * metric; the empty-state hint tells the user why nothing shows.
     */
    get graphicalMetricCandidates (): GraphMetric[] {
        // Cached against latestDirtySeq — same invalidation scheme as
        // graphicalCards. Without this the template's *ngFor over the
        // dropdown options tears down and recreates <option> elements
        // on every CD tick, which closes the dropdown mid-click.
        if (this.candidatesCache.seq === this.latestDirtySeq) {
            return this.candidatesCache.list
        }
        const focus = this.focusedSubscription
        const counts = new Map<string, number>()
        for (const entry of this.latestByPath.values()) {
            if (!entry.history.length) { continue }
            if (focus && !this.entryMatchesSubscription(entry.path, focus.path)) { continue }
            const leaf = this.formatter.leafName(entry.path)
            counts.set(leaf, (counts.get(leaf) ?? 0) + 1)
        }
        const out: GraphMetric[] = []
        for (const [leaf, componentCount] of counts) {
            out.push({ leaf, signature: leaf, componentCount })
        }
        out.sort((a, b) => b.componentCount - a.componentCount || a.leaf.localeCompare(b.leaf))
        this.candidatesCache = { seq: this.latestDirtySeq, list: out }
        return out
    }

    /**
     * Auto-select a metric worth plotting when the user hasn't picked.
     *
     * Scoring priority (each dominates the next):
     *   1. VARYING entries — components whose min < max in the retained
     *      history. A metric where values actually change beats one where
     *      they're constant, even if both have equal fan-out and equal
     *      chartable counts. Fixes the "carrier-transitions always wins"
     *      bug on interface subscribes where every leaf has the same
     *      sample count but only in-pkts / in-octets actually move.
     *   2. Chartable entries — components with ≥2 samples (visible line).
     *   3. Alphabetical (from candidates ordering) as final tie-break.
     *
     * Two-tier scoring done inline as `varying * 10000 + chartable` so
     * we can compare in one pass without a sort.
     */
    get selectedGraphicalMetric (): string | null {
        const candidates = this.graphicalMetricCandidates
        // User's manual pick wins ONLY when it still exists under the
        // current filter (focused subscription, active window, etc.).
        // Previously a stale manual pick — e.g. "in-pkts" left over
        // from an interfaces subscription — would suppress auto-select
        // even after the user focused a subscription that has no
        // in-pkts leaf, leaving the Graphical view stuck on the empty
        // hint. Fall through to auto when the pick doesn't match.
        if (this.graphicalMetric && candidates.some(c => c.leaf === this.graphicalMetric)) {
            return this.graphicalMetric
        }
        if (!candidates.length) { return null }

        let best: { leaf: string; score: number } | null = null
        for (const cand of candidates) {
            let chartable = 0
            let varying = 0
            for (const entry of this.latestByPath.values()) {
                if (this.formatter.leafName(entry.path) !== cand.leaf) { continue }
                if (entry.history.length < 2) { continue }
                chartable += 1
                // Cheap "does this value change" check — walk history
                // once and short-circuit on the first differing sample.
                // Beats Math.min/max spread over huge arrays.
                const [first] = entry.history
                for (let i = 1; i < entry.history.length; i++) {
                    if (entry.history[i] !== first) { varying += 1; break }
                }
            }
            const score = varying * 10_000 + chartable
            if (score > 0 && (!best || score > best.score)) {
                best = { leaf: cand.leaf, score }
            }
        }
        if (best) { return best.leaf }

        // No metric has multi-sample entries yet — fall back to any
        // leaf with numeric history at all, then the first candidate.
        for (const cand of candidates) {
            const anyNumeric = [...this.latestByPath.values()].some(e =>
                this.formatter.leafName(e.path) === cand.leaf && e.history.length > 0,
            )
            if (anyNumeric) { return cand.leaf }
        }
        return candidates[0].leaf
    }

    /** Cards for the currently-selected metric — one per component that emits it. */
    get graphicalCards (): GraphCard[] {
        const metric = this.selectedGraphicalMetric
        if (!metric) { return [] }
        if (this.graphicalCache.seq === this.latestDirtySeq && this.graphicalCache.metric === metric) {
            return this.graphicalCache.cards
        }
        const focus = this.focusedSubscription
        const cards: GraphCard[] = []
        for (const entry of this.latestByPath.values()) {
            if (this.formatter.leafName(entry.path) !== metric) { continue }
            if (!entry.history.length) { continue }
            if (focus && !this.entryMatchesSubscription(entry.path, focus.path)) { continue }
            const key = this.formatter.lastListKey(entry.path)
            cards.push({
                label: key ?? this.formatter.shortPath(entry.path, 2),
                entry,
            })
        }
        cards.sort((a, b) => a.label.localeCompare(b.label))
        this.graphicalCache = { seq: this.latestDirtySeq, metric, cards }
        return cards
    }

    /**
     * SVG path for a card's chart, filtered to the current
     * chartWindowSec. Returns null when there are fewer than 2 samples
     * in the window (a one-point line would be misleading). Includes
     * min / max for y-axis labels and windowSpanSec + startedMinAgo
     * for the x-axis "-5m to now" hint.
     */
    chartPaths (entry: LatestEntry): {
        line: string; area: string; endX: number; endY: number;
        min: number; max: number
        /** Formatted min / max for axis labels — respects the same unit inference (GiB / MiB / pps / etc.) the header value uses. */
        minLabel: string; maxLabel: string
        windowSpanLabel: string
        sampleCount: number
        singleSample: boolean
        /** Formatted current-sample text (raw value in value mode, latest rate in rate mode). */
        currentLabel: string
        /** Formatted current unit (matches value in value mode; "bps"/"pps"/"/s" in rate mode). */
        currentUnit: string
        /** True when this chart is plotting rate deltas rather than raw values. Template uses it to swap the "singleSample" footer copy. */
        useRate: boolean
    } | null {
        const useRate = this.shouldPlotRate(entry.path)
        const [hRaw, tsRaw] = this.windowedHistory(entry)
        const [h, ts] = useRate ? this.toRateSeries(hRaw, tsRaw) : [hRaw, tsRaw]
        if (!h.length) { return null }
        // One-sample OR constant-across-samples case: render a flat
        // mid-line placeholder instead of squishing everything to
        // y=46. Both scenarios are visually the same ("no trend"),
        // and the previous code turned constant-value counters like
        // carrier-transitions into a line pinned to the chart bottom
        // — reads as "0/off" instead of "value is stable at N".
        const min = Math.min(...h)
        const max = Math.max(...h)
        const unit = useRate ? this.rateUnit(entry.path) : entry.formatted.unit
        const latest = h[h.length - 1]
        const latestLabel = useRate
            ? this.formatRateValue(latest, entry.path)
            : entry.formatted.value
        // Format axis min/max labels using the same unit inference
        // as the header. For memory-used at 14.8 GB, raw bytes would
        // render "14810345472" — unreadable — instead we get "13.8 GiB"
        // matching the header. For rate charts we skip the byte-formatter
        // and use the rate formatter so B/s → K B/s → M B/s auto-scales.
        const axisLabel = (n: number): string => useRate
            ? this.formatRateValue(n, entry.path)
            : this.formatter.format(n, entry.path).value
        if (h.length === 1 || max === min) {
            const value = max
            const y = 25
            const spanMs = ts.length ? this.now - ts[0] : 0
            return {
                line: `M0,${y} L100,${y}`,
                area: `M0 50 L0,${y} L100,${y} L100,50 Z`,
                endX: 100, endY: y,
                min: value, max: value,
                minLabel: axisLabel(value), maxLabel: axisLabel(value),
                windowSpanLabel: this.humanizeSpan(spanMs),
                sampleCount: h.length,
                singleSample: true,
                currentLabel: latestLabel, currentUnit: unit,
                useRate,
            }
        }
        const range = max - min || 1
        const dx = 100 / (h.length - 1)
        const pts = h.map((v, i) => {
            const x = i * dx
            const y = 46 - ((v - min) / range) * 40
            return [x, y] as const
        })
        const line = pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ')
        const area = `M0 50 L${line.slice(1)} L100,50 Z`
        const [endX, endY] = pts[pts.length - 1]
        const spanMs = ts[ts.length - 1] - ts[0]
        return {
            line, area, endX, endY, min, max,
            minLabel: axisLabel(min), maxLabel: axisLabel(max),
            windowSpanLabel: this.humanizeSpan(spanMs),
            sampleCount: h.length,
            singleSample: false,
            currentLabel: latestLabel, currentUnit: unit,
            useRate,
        }
    }

    /**
     * True when a leaf should be plotted as rate under the current
     * chartDisplay setting. In 'auto' mode we look at the path — the
     * classic counter naming (`.../counters/*`, `-octets`, `-pkts`,
     * `-packets`, `-count`, `-frames`) triggers rate; everything else
     * plots raw. `value` forces raw; `rate` forces rate.
     */
    shouldPlotRate (path: string): boolean {
        if (this.chartDisplay === 'value') { return false }
        if (this.chartDisplay === 'rate') { return true }
        const p = path.toLowerCase()
        if (p.includes('/counters/')) { return true }
        const leaf = this.formatter.leafName(path).toLowerCase()
        return leaf.endsWith('-octets') || leaf === 'octets' ||
               leaf.endsWith('-pkts') || leaf.endsWith('-packets') || leaf === 'packets' ||
               leaf.endsWith('-count') || leaf === 'count' ||
               leaf.endsWith('-frames') || leaf === 'frames' ||
               leaf.endsWith('-errors') || leaf === 'errors' ||
               leaf.endsWith('-discards') || leaf === 'discards'
    }

    /**
     * Convert (value[], timestamp[]) into a rate series: element i is
     * (value[i+1] - value[i]) / (ts[i+1] - ts[i]) * 1000, so the
     * result is per-second rate. Skips negative rates (counter reset
     * or wrap — we can't distinguish, so treat as gap and null the
     * bin). Result array is one shorter than input; timestamp[i] is
     * paired with the END of that interval so windowing still lines up.
     */
    private toRateSeries (values: number[], ts: number[]): [number[], number[]] {
        if (values.length < 2) { return [[], []] }
        const rateVals: number[] = []
        const rateTs: number[] = []
        for (let i = 1; i < values.length; i++) {
            const dt = ts[i] - ts[i - 1]
            if (dt <= 0) { continue }
            const dv = values[i] - values[i - 1]
            // Negative delta = counter reset (interface flap) or wrap.
            // Skip rather than plot a huge downward spike.
            if (dv < 0) { continue }
            rateVals.push((dv / dt) * 1000)
            rateTs.push(ts[i])
        }
        return [rateVals, rateTs]
    }

    // ─── Expanded card view ─────────────────────────────────────────

    expandCard (card: GraphCard): void {
        this.expandedEntryPath = card.entry.path
        this.hoverIndex = null
    }

    closeExpanded (): void {
        this.expandedEntryPath = null
        this.hoverIndex = null
    }

    /** Currently-expanded entry, resolved from the path stored in state. */
    get expandedEntry (): LatestEntry | null {
        if (!this.expandedEntryPath) { return null }
        return this.latestByPath.get(this.expandedEntryPath) ?? null
    }

    /** List-key or short-path label for the expanded card header. */
    get expandedLabel (): string {
        const e = this.expandedEntry
        if (!e) { return '' }
        return this.formatter.lastListKey(e.path) ?? this.formatter.shortPath(e.path, 2)
    }

    /** Chart data for the expanded view — larger viewBox, keeps axis-tick data. */
    get expandedChart (): ExpandedChart | null {
        const e = this.expandedEntry
        if (!e) { return null }
        const useRate = this.shouldPlotRate(e.path)
        const [hRaw, tsRaw] = this.windowedHistory(e)
        const [values, ts] = useRate ? this.toRateSeries(hRaw, tsRaw) : [hRaw, tsRaw]
        if (!values.length) { return null }

        // viewBox: 800 wide × 300 tall. Reserve gutters for axis
        // labels: 60 left (y-axis), 30 bottom (x-axis), 10 top / 20
        // right for breathing room.
        const chartX0 = 60
        const chartX1 = 780
        const chartY0 = 10
        const chartY1 = 260
        const chartW = chartX1 - chartX0
        const chartH = chartY1 - chartY0

        const min = Math.min(...values)
        const max = Math.max(...values)
        const yRange = max - min || 1
        const dx = values.length > 1 ? chartW / (values.length - 1) : 0
        const pts = values.map((v, i) => ({
            x: chartX0 + i * dx,
            y: chartY1 - ((v - min) / yRange) * chartH,
            value: v,
            tsMs: ts[i],
        }))
        const line = pts.map((p, i) =>
            `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`,
        ).join(' ')
        const area = pts.length
            ? `M${chartX0},${chartY1} L${line.slice(1)} L${pts[pts.length - 1].x.toFixed(1)},${chartY1} Z`
            : ''

        // Y-axis ticks — five evenly-spaced values, formatted with the
        // same unit inference the header uses (memory → GiB, counters
        // → K/M/G rate, etc.). Raw compactNumber was fine for small
        // gauges but rendered raw byte counts like 14810345472 on
        // memory charts.
        const yTicks: AxisTick[] = []
        for (let i = 0; i <= 4; i++) {
            const frac = i / 4
            const value = min + yRange * (1 - frac)
            yTicks.push({
                pos: chartY0 + frac * chartH,
                label: useRate
                    ? this.formatRateValue(value, e.path)
                    : this.formatter.format(value, e.path).value,
            })
        }

        // X-axis ticks — five evenly-spaced sample points labeled
        // with absolute wall-clock time (HH:MM or HH:MM:SS depending
        // on window span). Matches what a network engineer sees in
        // syslog / show-interface output; correlates directly with
        // device events. Previous relative-time labels ("-17m")
        // required mental math against "now" and read cluttered.
        const xTicks: AxisTick[] = []
        const endTs = ts[ts.length - 1]
        const [startTs] = ts
        const spanMs = endTs - startTs
        // Sub-5-min windows include seconds so ticks 5-10s apart
        // don't all round to the same "14:22"; longer windows drop
        // seconds so the label stays compact.
        const includeSeconds = spanMs < 5 * 60 * 1000
        for (let i = 0; i <= 4; i++) {
            const frac = i / 4
            const tickTs = startTs + spanMs * frac
            xTicks.push({
                pos: chartX0 + frac * chartW,
                label: this.formatClock(tickTs, includeSeconds),
            })
        }

        // Hover crosshair position + tooltip data. Show absolute
        // wall-clock time to match the x-axis convention plus the
        // relative age in parens for at-a-glance context.
        let hover: ExpandedChartHover | null = null
        if (this.hoverIndex !== null && this.hoverIndex >= 0 && this.hoverIndex < pts.length) {
            const p = pts[this.hoverIndex]
            const agoMs = endTs - p.tsMs
            const clock = this.formatClock(p.tsMs, true)
            hover = {
                x: p.x,
                y: p.y,
                value: useRate ? this.formatRateValue(p.value, e.path) : this.compactNumber(p.value),
                unit: useRate ? this.rateUnit(e.path) : e.formatted.unit,
                ago: agoMs === 0 ? clock + ' (now)' : `${clock} (${this.humanizeSpan(agoMs)} ago)`,
            }
        }

        return {
            line, area, min, max,
            sampleCount: values.length,
            windowSpanLabel: this.humanizeSpan(endTs - startTs),
            useRate, yTicks, xTicks,
            chartX0, chartX1, chartY0, chartY1,
            hover,
        }
    }

    /**
     * Mouse hover on the expanded chart — compute the nearest sample
     * index in viewBox space. Called from the template with the raw
     * MouseEvent, plus the SVG element reference so we can convert
     * client coordinates into viewBox coordinates.
     */
    onExpandedHover (event: MouseEvent, svgEl: SVGSVGElement): void {
        const chart = this.expandedChart
        if (!chart) { return }
        const rect = svgEl.getBoundingClientRect()
        // Normalize to viewBox x-space (viewBox is 800 wide).
        const viewX = ((event.clientX - rect.left) / rect.width) * 800
        // Bail out if the pointer's off the plot area.
        if (viewX < chart.chartX0 || viewX > chart.chartX1) {
            this.hoverIndex = null
            return
        }
        const { useRate } = chart
        const e = this.expandedEntry
        if (!e) { return }
        const [hRaw, tsRaw] = this.windowedHistory(e)
        const [values] = useRate ? this.toRateSeries(hRaw, tsRaw) : [hRaw, tsRaw]
        if (values.length < 2) { this.hoverIndex = values.length === 1 ? 0 : null; return }
        const chartW = chart.chartX1 - chart.chartX0
        const dx = chartW / (values.length - 1)
        const idx = Math.round((viewX - chart.chartX0) / dx)
        this.hoverIndex = Math.max(0, Math.min(values.length - 1, idx))
    }

    onExpandedLeave (): void {
        this.hoverIndex = null
    }

    // ─── Report download (HTML) ─────────────────────────────────────

    /**
     * Trigger a download of the current session state as a self-
     * contained HTML file. Includes target metadata, subscription
     * list, Latest values with sparklines, and Graphical view with
     * charts — everything inline (SVG + CSS) so the file is portable
     * and works offline.
     */
    downloadReport (): void {
        const html = this.buildReportHtml()
        const blob = new Blob([html], { type: 'text/html' })
        const url = URL.createObjectURL(blob)
        const stamp = this.formatClock(this.now, true).replace(/:/g, '-')
        const dateStr = new Date(this.now).toISOString().slice(0, 10)
        const safeName = (this.profile.name || 'gnmi').replace(/[^a-zA-Z0-9._-]/g, '_')
        const filename = `gnmi-report-${safeName}-${dateStr}-${stamp}.html`

        const a = document.createElement('a')
        a.href = url
        a.download = filename
        document.body.appendChild(a)
        a.click()
        document.body.removeChild(a)
        // Free the object URL after the browser has picked it up.
        setTimeout(() => URL.revokeObjectURL(url), 1000)

        this.notifications.info(`Report saved as ${filename}`)
    }

    /**
     * Serialize the session's visible state as a self-contained HTML
     * document. Inline CSS + inline SVG so the file is one artifact
     * with no external deps — safe to share via email / attach to a
     * ticket. Chart rendering reuses the same paths the app draws,
     * just embedded at a fixed size.
     */
    private buildReportHtml (): string {
        const stamp = new Date(this.now).toISOString()
        const p = this.profile
        const { totalReceived } = this
        const activeSubs = this.subscriptions.map(s => ({
            path: s.path, mode: s.mode, streamMode: s.streamMode,
            interval: s.sampleIntervalSec, receiveCount: s.receiveCount,
            running: s.running,
        }))
        const groups = this.latestGroups
        const graphicalMetric = this.selectedGraphicalMetric
        const { graphicalCards } = this

        const escape = (s: string): string => s
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;')

        // Sparkline SVG for a single entry (Latest view size).
        const sparkSvg = (entry: LatestEntry): string => {
            const s = this.sparklinePaths(entry)
            if (!s) { return '<span class="dash">—</span>' }
            return `<svg viewBox="0 0 100 22" preserveAspectRatio="none" class="spark">
                <path class="fill" d="${escape(s.fill)}"/>
                <path class="line" d="${escape(s.line)}"/>
                <circle class="endpoint" cx="${s.endX}" cy="${s.endY}" r="2.5"/>
            </svg>`
        }

        // Full chart SVG for a Graphical card.
        const chartSvg = (card: GraphCard): string => {
            const c = this.chartPaths(card.entry)
            if (!c) { return '<span class="dash">—</span>' }
            // Use the same unit-inferred labels the app renders so
            // exported HTML matches what the user saw on screen.
            const minLabel = escape(c.singleSample ? '' : c.minLabel)
            const maxLabel = escape(c.singleSample ? '' : c.maxLabel)
            return `<svg viewBox="0 0 100 50" preserveAspectRatio="none" class="chart">
                <line class="grid" x1="0" y1="12" x2="100" y2="12"/>
                <line class="grid" x1="0" y1="25" x2="100" y2="25"/>
                <line class="grid" x1="0" y1="38" x2="100" y2="38"/>
                <path class="area" d="${escape(c.area)}"/>
                <path class="line" d="${escape(c.line)}"/>
                <circle class="endpoint" cx="${c.endX}" cy="${c.endY}" r="2.5"/>
                ${minLabel ? `<text class="y-min" x="1" y="48">${minLabel}</text>` : ''}
                ${maxLabel ? `<text class="y-max" x="1" y="10">${maxLabel}</text>` : ''}
            </svg>`
        }

        const subRows = activeSubs.map(s => `
            <tr>
                <td class="mono path">${escape(s.path)}</td>
                <td class="mono">${escape(s.mode)}</td>
                <td class="mono">${escape(s.streamMode)}</td>
                <td class="mono num">${s.interval}s</td>
                <td class="mono num">${s.receiveCount}</td>
                <td>${s.running ? '<span class="chip chip-green">running</span>' : '<span class="chip chip-grey">paused</span>'}</td>
            </tr>
        `).join('')

        const groupSections = groups.map(g => `
            <section class="lv-group">
                <header class="lv-group-head">
                    <span class="mono">${escape(g.prefixPath)}</span>
                    ${g.key ? `<span class="chip chip-blue">${escape(g.key)}</span>` : ''}
                    <span class="count">${g.rows.length} leaf${g.rows.length === 1 ? '' : 'es'}</span>
                </header>
                <table class="lv">
                    <thead>
                        <tr><th>Path</th><th>History</th><th class="right">Value</th><th class="right">Δ</th><th class="right">Age</th></tr>
                    </thead>
                    <tbody>
                        ${g.rows.map(row => {
        const delta = this.deltaOf(row.entry)
        return `
                            <tr>
                                <td class="mono path">${escape(row.shortPath)}</td>
                                <td class="spark-cell">${sparkSvg(row.entry)}</td>
                                <td class="mono num">${escape(row.entry.formatted.value)}${row.entry.formatted.unit ? ` <span class="unit">${escape(row.entry.formatted.unit)}</span>` : ''}</td>
                                <td class="mono num delta-${delta.kind}">${escape(delta.label)}</td>
                                <td class="mono num">${escape(this.ageLabel(row.entry))}</td>
                            </tr>`
    }).join('')}
                    </tbody>
                </table>
            </section>
        `).join('')

        const graphicalSection = graphicalMetric && graphicalCards.length ? `
            <section class="graphical" id="graphical">
                <h2>Graphical — ${escape(graphicalMetric)}</h2>
                <div class="gr-grid">
                    ${graphicalCards.map(card => {
        const delta = this.deltaOf(card.entry)
        const c = this.chartPaths(card.entry)
        return `
                        <div class="gr-card">
                            <div class="gr-head"><strong>${escape(card.label)}</strong></div>
                            <div class="gr-value mono">${c ? escape(c.currentLabel) : ''}<span class="unit">${c ? escape(c.currentUnit) : ''}</span></div>
                            ${chartSvg(card)}
                            <div class="gr-foot">
                                <span class="mono">${c && !c.singleSample ? `${c.sampleCount} samples · ${escape(c.windowSpanLabel)}` : ''}</span>
                                <span class="mono delta-${delta.kind}">${escape(delta.label)}</span>
                            </div>
                        </div>
                    `
    }).join('')}
                </div>
            </section>
        ` : ''

        return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<title>gNMI report — ${escape(p.name)}</title>
<style>
:root {
    --bg: #0f1419; --panel: #1a2028; --line: #2a3441;
    --text: #e6edf3; --muted: #7d8590; --accent: #58a6ff;
    --good: #3fb950; --warn: #d29922; --crit: #f85149;
}
@media (prefers-color-scheme: light) {
    :root {
        --bg: #f6f8fa; --panel: #ffffff; --line: #d0d7de;
        --text: #1f2328; --muted: #656d76; --accent: #0969da;
        --good: #1a7f37; --warn: #9a6700; --crit: #cf222e;
    }
}
* { box-sizing: border-box; }
html { scroll-behavior: smooth; }
@media (prefers-reduced-motion: reduce) { html { scroll-behavior: auto; } }
body {
    background: var(--bg); color: var(--text);
    font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
    line-height: 1.5; margin: 0; padding: 32px 40px;
}
/* Anchor offset so a jump doesn't jam the section title under the sticky nav. */
:target { scroll-margin-top: 72px; }
h2 { scroll-margin-top: 72px; }
.mono { font-family: 'SF Mono', 'Menlo', 'Source Code Pro', Consolas, monospace; font-variant-numeric: tabular-nums; }
.num { text-align: right; }
.right { text-align: right; }
.dash { color: var(--muted); }
.unit { color: var(--muted); font-size: 0.9em; }
h1 { margin: 0 0 4px; font-size: 24px; font-weight: 600; }
h2 { margin: 24px 0 12px; font-size: 16px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.08em; color: var(--muted); }
.eyebrow { text-transform: uppercase; letter-spacing: 0.14em; color: var(--muted); font-size: 11px; font-weight: 600; }
.meta-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 14px; margin: 16px 0 24px; padding: 14px 16px; background: var(--panel); border: 1px solid var(--line); border-radius: 8px; }
.meta-grid .k { font-size: 10px; text-transform: uppercase; letter-spacing: 0.12em; color: var(--muted); font-weight: 600; margin-bottom: 2px; }
.meta-grid .v { font-family: 'SF Mono', monospace; font-size: 13px; color: var(--text); }
.meta-grid .v.big { font-size: 20px; font-weight: 600; }
table { width: 100%; border-collapse: collapse; margin: 8px 0 20px; font-size: 12px; }
th, td { padding: 6px 10px; border-bottom: 1px solid var(--line); text-align: left; }
th { font-size: 10px; text-transform: uppercase; letter-spacing: 0.12em; color: var(--muted); font-weight: 600; }
tbody tr:hover { background: var(--panel); }
.path { max-width: 500px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.spark-cell { width: 120px; }
svg.spark { width: 100%; height: 22px; overflow: visible; }
svg.spark .line { fill: none; stroke: var(--accent); stroke-width: 1.4; }
svg.spark .fill { fill: var(--accent); opacity: 0.14; stroke: none; }
svg.spark .endpoint { fill: var(--accent); stroke: var(--bg); stroke-width: 1.5; }
svg.chart { width: 100%; height: 60px; overflow: visible; }
svg.chart .line { fill: none; stroke: var(--accent); stroke-width: 1.4; }
svg.chart .area { fill: var(--accent); opacity: 0.14; }
svg.chart .grid { stroke: var(--line); stroke-width: 0.5; stroke-dasharray: 2 3; }
svg.chart .endpoint { fill: var(--accent); stroke: var(--panel); stroke-width: 2; }
svg.chart .y-min, svg.chart .y-max { font-family: 'SF Mono', monospace; font-size: 7px; fill: var(--muted); }
.chip { display: inline-block; padding: 1px 8px; border-radius: 999px; font-family: 'SF Mono', monospace; font-size: 10px; font-weight: 500; margin: 0 4px; }
.chip-blue { background: rgba(88, 166, 255, 0.15); color: var(--accent); }
.chip-green { background: rgba(63, 185, 80, 0.15); color: var(--good); }
.chip-grey { background: var(--panel); color: var(--muted); }
.count { margin-left: auto; color: var(--muted); font-family: 'SF Mono', monospace; font-size: 11px; }
.lv-group-head { display: flex; align-items: center; gap: 10px; padding: 6px 0 6px; border-bottom: 1px solid var(--line); font-size: 12px; }
.lv-group { margin-bottom: 20px; }
.delta-up { color: var(--good); }
.delta-down { color: var(--crit); }
.delta-changed { color: var(--warn); }
.delta-same { color: var(--muted); }
.gr-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 12px; }
.gr-card { padding: 12px 14px; background: var(--panel); border: 1px solid var(--line); border-radius: 8px; }
.gr-head { font-size: 12px; color: var(--muted); margin-bottom: 4px; }
.gr-head strong { color: var(--text); font-weight: 500; }
.gr-value { font-size: 20px; font-weight: 600; margin-bottom: 6px; }
.gr-foot { display: flex; justify-content: space-between; font-size: 10px; color: var(--muted); margin-top: 6px; }
footer { margin-top: 40px; padding-top: 16px; border-top: 1px solid var(--line); font-size: 11px; color: var(--muted); text-align: center; }
.footer-sep { margin: 0 8px; opacity: 0.5; }
.back-to-top { color: var(--muted); text-decoration: none; }
.back-to-top:hover { color: var(--text); text-decoration: underline; }

/* Sticky top nav — anchor links to jump between sections. Sits under
   the h1 so scrolling still hides it initially but sticks once the
   user scrolls into the content. Backdrop-filter blurs the content
   behind so it's readable over dense tables. */
.report-nav {
    position: sticky;
    top: 0;
    display: flex;
    gap: 4px;
    align-items: center;
    margin: 8px -40px 24px;
    padding: 10px 40px;
    background: color-mix(in srgb, var(--bg) 90%, transparent);
    -webkit-backdrop-filter: blur(6px);
    backdrop-filter: blur(6px);
    border-bottom: 1px solid var(--line);
    z-index: 10;
    font-size: 12px;
}
.report-nav a {
    color: var(--muted);
    text-decoration: none;
    padding: 4px 10px;
    border-radius: 5px;
    font-weight: 500;
    transition: color 0.12s, background 0.12s;
}
.report-nav a:hover {
    color: var(--text);
    background: var(--panel);
}
@media (prefers-reduced-motion: reduce) {
    .report-nav a { transition: none; }
}
</style>
</head>
<body id="top">
<span class="eyebrow">gNMI Session Report</span>
<h1>${escape(p.name)}</h1>

<nav class="report-nav" aria-label="Report sections">
    <a href="#overview">Overview</a>
    <a href="#subscriptions">Subscriptions</a>
    <a href="#latest-values">Latest values</a>
    ${graphicalMetric && graphicalCards.length ? '<a href="#graphical">Graphical</a>' : ''}
</nav>

<section id="overview">
<div class="meta-grid">
    <div><div class="k">Target</div><div class="v">${escape(p.options.host || '?')}${p.options.port ? `:${p.options.port}` : ''}</div></div>
    <div><div class="k">Security</div><div class="v">${escape(p.options.security ?? 'tls')}</div></div>
    <div><div class="k">Encoding</div><div class="v">${escape(p.options.encoding ?? 'JSON_IETF')}</div></div>
    <div><div class="k">Vendor</div><div class="v">${escape(p.options.vendor ?? 'other')}</div></div>
    <div><div class="k">Subscriptions</div><div class="v big">${activeSubs.length}</div></div>
    <div><div class="k">Notifications received</div><div class="v big">${totalReceived.toLocaleString('en-US')}</div></div>
    <div><div class="k">Report generated</div><div class="v">${escape(stamp)}</div></div>
</div>
</section>

<h2 id="subscriptions">Subscriptions</h2>
${activeSubs.length ? `<table>
    <thead><tr><th>Path</th><th>Mode</th><th>Stream mode</th><th class="right">Interval</th><th class="right">Received</th><th>Status</th></tr></thead>
    <tbody>${subRows}</tbody>
</table>` : '<p class="dash">No subscriptions were active at report time.</p>'}

<h2 id="latest-values">Latest values</h2>
${groups.length ? groupSections : '<p class="dash">No values recorded.</p>'}

${graphicalSection}

<footer>
    Generated by tlink-gnmi · ${escape(stamp)}
    <span class="footer-sep">·</span>
    <a href="#top" class="back-to-top">↑ Back to top</a>
</footer>
</body>
</html>`
    }

    /** Human-facing unit for a rate value on a given path. */
    private rateUnit (path: string): string {
        const leaf = this.formatter.leafName(path).toLowerCase()
        if (leaf.endsWith('-octets') || leaf === 'octets') { return 'B/s' }
        if (leaf.endsWith('-pkts') || leaf.endsWith('-packets') || leaf === 'packets') { return 'pps' }
        if (leaf.endsWith('-frames') || leaf === 'frames') { return 'fps' }
        return '/s'
    }

    /** Format a rate number sensibly — auto-scales K/M/G suffixes for byte counters. */
    private formatRateValue (n: number, path: string): string {
        const leaf = this.formatter.leafName(path).toLowerCase()
        if (leaf.endsWith('-octets') || leaf === 'octets') {
            // Bytes per second → K/M/G/T scaling
            const units = ['', 'K', 'M', 'G', 'T']
            let v = n
            let i = 0
            while (Math.abs(v) >= 1024 && i < units.length - 1) { v /= 1024; i += 1 }
            const digits = Math.abs(v) >= 100 ? 0 : Math.abs(v) >= 10 ? 1 : 2
            return `${v.toFixed(digits)} ${units[i]}`.trim()
        }
        // Packet counters etc. — thousands separator for readability.
        if (Math.abs(n) >= 10_000) { return Math.round(n).toLocaleString('en-US') }
        if (Math.abs(n) >= 1) { return n.toFixed(1) }
        return n.toFixed(2)
    }

    /**
     * Return the subset of (history, historyTs) that falls within the
     * current chart window. `chartWindowSec === 0` means show the full
     * retained buffer (up to MAX_HISTORY samples). Otherwise, everything
     * newer than `now - windowSec` — walking from the newest sample
     * backwards means we spend O(k) not O(n) even when the buffer is
     * near-full and the window is small.
     */
    private windowedHistory (entry: LatestEntry): [number[], number[]] {
        if (!this.chartWindowSec || !entry.historyTs.length) {
            return [entry.history, entry.historyTs]
        }
        const cutoff = this.now - this.chartWindowSec * 1000
        // Find the first index whose timestamp is >= cutoff, from the
        // newest end (typical case: cutoff is recent, sliced window is
        // small).
        let startIdx = entry.historyTs.length
        for (let i = entry.historyTs.length - 1; i >= 0; i--) {
            if (entry.historyTs[i] < cutoff) { break }
            startIdx = i
        }
        return [entry.history.slice(startIdx), entry.historyTs.slice(startIdx)]
    }

    /**
     * Format a wall-clock timestamp (ms since epoch) as HH:MM or
     * HH:MM:SS in the local timezone. Used on the expanded chart's
     * x-axis so tick labels match syslog / show-interface output.
     */
    private formatClock (ms: number, includeSeconds: boolean): string {
        const d = new Date(ms)
        const hh = String(d.getHours()).padStart(2, '0')
        const mm = String(d.getMinutes()).padStart(2, '0')
        if (!includeSeconds) { return `${hh}:${mm}` }
        const ss = String(d.getSeconds()).padStart(2, '0')
        return `${hh}:${mm}:${ss}`
    }

    /** Format a span-in-ms as a compact label like "12s", "5m", "1h". */
    private humanizeSpan (ms: number): string {
        const s = Math.max(0, Math.round(ms / 1000))
        if (s < 60) { return `${s}s` }
        const m = Math.round(s / 60)
        if (m < 60) { return `${m}m` }
        return `${Math.round(m / 60)}h`
    }
}
