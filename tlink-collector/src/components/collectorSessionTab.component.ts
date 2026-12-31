import { ChangeDetectionStrategy, ChangeDetectorRef, Component, Injector, Input, NgZone, OnDestroy, OnInit } from '@angular/core'
import { Subscription } from 'rxjs'
import { BaseTabComponent, NotificationsService, PathedSample, ProfilesService, TelemetrySourceRef, TelemetryViewMode, TelemetryViews, downloadReport, telemetryReport, withoutCredentials } from 'tlink-core'
import { CollectorProfile, CollectorSourceKind } from '../api'
import { influxListenAddress } from '../services/influx.service'
import { snmpAgentAddress } from '../services/snmp.service'
import { CollectorTelemetryBroker } from '../services/telemetryBroker.service'
import { CollectorHistoryRetentionService } from '../services/historyRetention.service'

/** Saved with the tab, so that it goes on after a restart. The values received aren't. */
export interface CollectorRecoverySavedState {
    viewMode?: TelemetryViewMode
    stopped?: boolean
}

const SOURCE_NAMES: Record<CollectorSourceKind, string> = { mock: 'Mock', prometheus: 'Prometheus', influx: 'InfluxDB', snmp: 'SNMP' }

/** The screen follows the values at most this often. */
const CHECK_INTERVAL_MS = 200

/** The tab of one collector: what its source delivers, in `<telemetry-views>`. */
@Component({
    standalone: false,
    selector: 'collector-session-tab',
    templateUrl: './collectorSessionTab.component.pug',
    styleUrls: ['./collectorSessionTab.component.scss'],
    // Values can come thousands at a time: scheduleCheck() decides when to redraw.
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class CollectorSessionTabComponent extends BaseTabComponent implements OnInit, OnDestroy {
    @Input() profile: CollectorProfile
    /** What the tab had when the app was closed. */
    @Input() savedState: CollectorRecoverySavedState | null = null

    readonly views = new TelemetryViews()
    running = false
    /** What is wrong with the source at the moment. It goes on trying. */
    problem = ''
    loadingHistory = true

    private broker: CollectorTelemetryBroker
    private notifications: NotificationsService
    private retention: CollectorHistoryRetentionService
    private profilesService: ProfilesService
    private zone: NgZone
    private cdr: ChangeDetectorRef

    /** What the broker knows this collector as. A quick-connect one has no id of its own. */
    private sourceId = ''
    private forgetSource: () => void = () => null
    private watching: Subscription | null = null
    private tickTimer: ReturnType<typeof setInterval> | null = null
    /** For dashboards, which know a source by its saved profile. */
    savedSource: TelemetrySourceRef | null = null
    private checkTimer: ReturnType<typeof setTimeout> | null = null
    private closed = false
    private static unsavedCollectors = 0

    constructor (injector: Injector) {
        super(injector)
        this.broker = injector.get(CollectorTelemetryBroker)
        this.notifications = injector.get(NotificationsService)
        this.retention = injector.get(CollectorHistoryRetentionService)
        this.profilesService = injector.get(ProfilesService)
        this.zone = injector.get(NgZone)
        this.cdr = injector.get(ChangeDetectorRef)
    }

    ngOnInit (): void {
        this.refreshProfile()
        this.sourceId = this.profile.id || `collector:unsaved:${++CollectorSessionTabComponent.unsavedCollectors}`
        this.forgetSource = this.broker.registerProfile(this.sourceId, this.profile)
        this.views.starred = new Set(this.profile.options.starredPaths)
        if (this.savedState?.viewMode) { this.views.setMode(this.savedState.viewMode) }
        // The tab header has already read the title in this pass.
        void Promise.resolve().then(() => this.setTitle(`Collector · ${this.profile.name}`))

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
        this.running = !this.savedState?.stopped
        void this.begin()
    }

    /** The kept values come first: a chart's times only go forward. */
    private async begin (): Promise<void> {
        await this.retention.load(this.profile, (path, ts, value) => this.views.restore(path, ts, value))
        this.loadingHistory = false
        if (this.running && !this.closed) { this.start() }
        this.scheduleCheck()
    }

    /**
     * The saved profile as it is now. The one that came with the tab may be
     * a copy from before the restart (without its password) or before an edit.
     */
    private refreshProfile (): void {
        const saved = (this.config.store.profiles as CollectorProfile[] | undefined)?.find(p => p.id === this.profile.id && p.type === 'collector')
        if (saved) { this.profile = this.profilesService.getConfigProxyForProfile<CollectorProfile>(saved) }
        // The same object while nothing changes: Angular compares it.
        if (!!saved !== !!this.savedSource) { this.savedSource = saved ? { kind: 'collector', profileId: this.profile.id } : null }
    }

    async getRecoveryToken (): Promise<any> {
        return {
            type: 'app:collector-tab',
            profile: this.profile,
            savedState: { viewMode: this.views.mode, stopped: !this.running } satisfies CollectorRecoverySavedState,
        }
    }

    ngOnDestroy (): void {
        this.closed = true
        this.stop()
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

    toggleRunning (): void {
        if (this.running) { this.stop() } else { this.start() }
        this.recoveryStateChangedHint.next()
    }

    private start (): void {
        const ref: TelemetrySourceRef = { kind: 'collector', profileId: this.sourceId }
        this.running = true
        this.watching = this.broker.observeAll(ref).subscribe(s => this.onSample(s))
        // After observeAll(): it is what starts the source that may have a problem.
        this.watching.add(this.broker.observeProblem(ref).subscribe(err => {
            this.problem = err?.message ?? ''
            this.scheduleCheck()
        }))
    }

    private stop (): void {
        this.watching?.unsubscribe()
        this.watching = null
        this.running = false
        this.problem = ''
    }

    private onSample (sample: PathedSample): void {
        this.views.add(sample)
        this.retention.record(this.profile, sample)
        this.scheduleCheck()
    }

    // ─── What the header says ───────────────────────────────────────

    get sourceName (): string {
        return SOURCE_NAMES[this.profile.options.source]
    }

    /** Where the values come from, without a login in it. */
    get address (): string {
        const o = this.profile.options
        switch (o.source) {
            case 'mock': return `${o.mock?.hostCount ?? 5} made-up hosts`
            case 'influx': return `listens on ${this.listenUrl}`
            case 'snmp': return snmpAgentAddress(this.profile)
            default: return withoutCredentials(o.url ?? '')
        }
    }

    get interval (): string {
        return this.profile.options.source === 'influx' ? '' : `every ${this.profile.options.scrapeIntervalSec ?? 10} s`
    }

    get listenUrl (): string {
        const { host, port } = influxListenAddress(this.profile)
        return `http://${host.includes(':') ? `[${host}]` : host}:${port}`
    }

    get status (): string {
        if (!this.running) { return 'stopped' }
        return this.problem ? 'has a problem' : 'running'
    }

    // ─── Stars and report ───────────────────────────────────────────

    async toggleStar (path: string): Promise<void> {
        const { starred } = this.views
        if (!starred.delete(path)) { starred.add(path) }
        await this.profilesService.updateProfileOptions(this.profile.id, { starredPaths: [...starred] })
        this.scheduleCheck()
    }

    downloadReport (): void {
        const { name } = this.profile
        const report = telemetryReport(this.views, {
            kind: this.sourceName,
            name,
            facts: [['Source', this.address], ['Read', this.interval || 'when it is written to'], ['State', this.problem ? `${this.status}: ${this.problem}` : this.status]],
        })
        this.notifications.info(`Report saved as ${downloadReport(report, 'collector', name)}`)
    }
}
