import { Injectable } from '@angular/core'
import { BehaviorSubject, EMPTY, Observable, Subject, defer, filter, of } from 'rxjs'
import { ConfigService, PartialProfile, PathedSample, ProfilesService, TelemetryBroker, TelemetrySample, TelemetrySourceRef } from 'tlink-core'
import { CollectorProfile, CollectorSample } from '../api'
import { CollectorHandle, asError } from './source'
import { CollectorMockService } from './mock.service'
import { PrometheusCollectorService } from './prometheus.service'
import { InfluxCollectorService } from './influx.service'
import { SnmpCollectorService } from './snmp.service'

/** Closing a tab and opening it again shouldn't start anew. */
const TEARDOWN_GRACE_MS = 500
/** An edit of a profile is several changes in a row. */
const SETTLE_MS = 300
/** Paths whose last value is kept for those who join later. */
const MAX_LAST = 50_000

interface Source {
    id: string
    handle: CollectorHandle | null
    /** What it was started with; a change of anything else in the profile doesn't matter to it. */
    settings: string
    paths: Map<string, Subject<TelemetrySample>>
    all: Subject<PathedSample>
    /** What is wrong with it at the moment. It goes on trying. */
    problem: BehaviorSubject<Error | null>
    /** Counts the reads and writes that went well. */
    good: Subject<void>
    last: Map<string, PathedSample>
    users: number
    graceTimer: ReturnType<typeof setTimeout> | null
    closed: boolean
}

/** What a source depends on; a star or the days to keep don't restart it. */
function settingsOf (profile: CollectorProfile | null): string {
    if (!profile) { return '' }
    return JSON.stringify([profile.name, { ...profile.options, starredPaths: undefined, savedHistoryDays: undefined }])
}

/**
 * Shares collectors: one read loop (or listener) per profile feeds every tab
 * and dashboard tile that watches it. The first to watch starts it, the last
 * one to leave ends it, and an edit of the profile starts it anew.
 */
@Injectable({ providedIn: 'root' })
export class CollectorTelemetryBroker implements TelemetryBroker {
    private readonly sources = new Map<string, Source>()
    private readonly unsaved = new Map<string, CollectorProfile>()
    private readonly kinds: Record<string, { start: (profile: CollectorProfile) => CollectorHandle }>
    private settleTimer: ReturnType<typeof setTimeout> | null = null

    // Angular DI: one parameter per source service.
    // eslint-disable-next-line @typescript-eslint/max-params
    constructor (
        private readonly config: ConfigService,
        private readonly profiles: ProfilesService,
        mock: CollectorMockService,
        prometheus: PrometheusCollectorService,
        influx: InfluxCollectorService,
        snmp: SnmpCollectorService,
    ) {
        this.kinds = { mock, prometheus, influx, snmp }
        this.config.changed$.subscribe(() => {
            if (!this.sources.size) { return }
            if (this.settleTimer) { clearTimeout(this.settleTimer) }
            this.settleTimer = setTimeout(() => void this.applyEdits(), SETTLE_MS)
        })
    }

    /**
     * Makes a profile that isn't saved (quick connect, or deleted since) known
     * under `id`. A saved one with this id comes first. Returns how to forget it.
     */
    registerProfile (id: string, profile: CollectorProfile): () => void {
        this.unsaved.set(id, profile)
        return () => {
            if (this.unsaved.get(id) === profile) { this.unsaved.delete(id) }
        }
    }

    /** The values of one path, the last one first when there is one. */
    observe (ref: TelemetrySourceRef, path: string): Observable<TelemetrySample> {
        return this.watch(ref, (source, subscriber) => {
            let subject = source.paths.get(path)
            if (!subject) {
                subject = new Subject<TelemetrySample>()
                source.paths.set(path, subject)
            }
            const last = source.last.get(path)
            if (last) { subscriber.next(last) }
            const inner = subject.subscribe(subscriber)
            return () => {
                inner.unsubscribe()
                if (!subject!.observed) { source.paths.delete(path) }
            }
        })
    }

    /** The values of every path, the last one of each first. */
    observeAll (ref: TelemetrySourceRef): Observable<PathedSample> {
        return this.watch(ref, (source, subscriber) => {
            for (const sample of [...source.last.values()]) { subscriber.next(sample) }
            const inner = source.all.subscribe(subscriber)
            return () => inner.unsubscribe()
        })
    }

    /** What is wrong with a source that is being watched, or null when it works. */
    observeProblem (ref: TelemetrySourceRef): Observable<Error | null> {
        return defer(() => this.sources.get(ref.profileId)?.problem ?? of(null))
    }

    /** The errors of a source that `observe()` has started. They are the same for every path. */
    observeErrors (ref: TelemetrySourceRef, _path: string): Observable<Error> {
        return this.observeProblem(ref).pipe(filter((e): e is Error => e !== null))
    }

    /** Emits each time a source that is being watched was read, or written to, without a problem. */
    observeGood (ref: TelemetrySourceRef): Observable<void> {
        return defer(() => this.sources.get(ref.profileId)?.good ?? EMPTY)
    }

    private watch<T> (ref: TelemetrySourceRef, connect: (source: Source, subscriber: { next: (value: T) => void }) => () => void): Observable<T> {
        return new Observable<T>(subscriber => {
            const source = this.sources.get(ref.profileId) ?? this.open(ref.profileId)
            if (source.graceTimer) {
                clearTimeout(source.graceTimer)
                source.graceTimer = null
            }
            source.users++
            const disconnect = connect(source, subscriber)
            return () => {
                disconnect()
                if (!--source.users) { source.graceTimer = setTimeout(() => this.close(source), TEARDOWN_GRACE_MS) }
            }
        })
    }

    private open (id: string): Source {
        const source: Source = {
            id, handle: null, settings: '', paths: new Map(), all: new Subject(), problem: new BehaviorSubject<Error | null>(null),
            good: new Subject(), last: new Map(), users: 0, graceTimer: null, closed: false,
        }
        this.sources.set(id, source)
        void this.profileOf(id).then(profile => this.start(source, profile))
        return source
    }

    private close (source: Source): void {
        source.closed = true
        source.handle?.stop()
        this.sources.delete(source.id)
    }

    /** The profile as saved, with the defaults of its group and of the app. */
    private async profileOf (id: string): Promise<CollectorProfile | null> {
        const saved = (await this.profiles.getProfiles({ includeBuiltin: true }))
            .find(p => p.id === id && p.type === 'collector') as PartialProfile<CollectorProfile> | undefined
        return saved ? this.profiles.getConfigProxyForProfile<CollectorProfile>(saved) : this.unsaved.get(id) ?? null
    }

    private async applyEdits (): Promise<void> {
        for (const source of [...this.sources.values()]) {
            const profile = await this.profileOf(source.id)
            // A deleted profile goes on as it is until its last tab closes.
            if (profile && settingsOf(profile) !== source.settings) {
                source.last.clear()
                this.start(source, profile)
            }
        }
    }

    private start (source: Source, profile: CollectorProfile | null): void {
        // Everyone may have left meanwhile: what starts now would never end.
        if (source.closed) { return }
        source.handle?.stop()
        source.handle = null
        source.settings = settingsOf(profile)
        source.problem.next(null)
        if (!profile) {
            source.problem.next(new Error('This collector isn\'t among the saved profiles any more'))
            return
        }
        try {
            const handle = this.kinds[profile.options.source].start(profile)
            source.handle = handle
            this.connect(source, handle)
        } catch (err) {
            source.problem.next(asError(err))
        }
    }

    private connect (source: Source, handle: CollectorHandle): void {
        handle.on('sample', ({ timestampNs, path, value, kind, counter }: CollectorSample) => {
            const sample: PathedSample = { timestampNs, path, value, kind, counter }
            if (source.last.size < MAX_LAST || source.last.has(path)) { source.last.set(path, sample) }
            source.paths.get(path)?.next(sample)
            source.all.next(sample)
        })
        handle.on('good', () => {
            if (source.problem.value) { source.problem.next(null) }
            source.good.next()
        })
        handle.on('error', (err: Error) => {
            // The same thing every few seconds is one problem.
            if (source.problem.value?.message !== err.message) { source.problem.next(err) }
        })
    }
}
