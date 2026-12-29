import { Injectable } from '@angular/core'
import { EMPTY, Observable, Subject } from 'rxjs'
import { ConfigService, parentPath, PartialProfile, pathSegments, pathUnder, ProfilesService, TelemetryBroker, TelemetrySample, TelemetrySourceRef } from 'tlink-core'
import { GnmiNotification, GnmiProfile } from '../api'
import { GnmiService, GnmiStreamError, GnmiSubscribeHandle } from './gnmi.service'
import { leavesOf } from './gnmicOutput'
import { GnmiLoginService } from './login.service'
import { answers, ReconnectWatch } from './reconnect'

/** Closing a tab and opening it again shouldn't log in twice. */
const TEARDOWN_GRACE_MS = 500
/** One Save can change the config several times. */
const SETTLE_MS = 300
/** A tab or a dashboard starts all of its subscriptions one after the other. */
const GATHER_MS = 100
/** How many paths of a device `pathsOf()` remembers. */
const MAX_SEEN = 5000

interface Identity extends Required<Omit<TelemetrySourceRef, 'kind'>> {
    path: string
}

interface StreamEntry {
    id: Identity
    key: string
    /** What the device is asked for: `id.path`, or all around it. */
    asked: string
    /** Why it isn't asked for `id.path`, until a value of that path has come. */
    refusal?: GnmiStreamError
    /** Until it is clear that the path isn't among what comes either. */
    doubtTimer?: ReturnType<typeof setTimeout>
    /** Of a ONCE or POLL subscription: a STREAM has its device's connection instead. */
    handle: GnmiSubscribeHandle | null
    subject: Subject<TelemetrySample>
    /** Apart from `subject`: a reconnect must not end the stream for those who watch it. */
    errors: Subject<GnmiStreamError>
    refCount: number
    graceTimer: ReturnType<typeof setTimeout> | null
    /** Until a POLL subscription asks again. */
    pollTimer?: ReturnType<typeof setTimeout>
    /** What it was started with; another connection or login starts it anew. */
    settings: string
    closed: boolean
}

/** What carries all STREAM subscriptions of a device. */
interface Connection {
    profileId: string
    /** The last profile it was made with: a deleted target goes on until its last tab closes. */
    profile?: GnmiProfile
    handle: GnmiSubscribeHandle | null
    /** Has `handle` replaced when that is the quicker way back to the device. */
    watch?: ReconnectWatch
    /** The settings and subscriptions `handle` was started with. */
    running: string
    timer: ReturnType<typeof setTimeout> | null
    /** One change after the other. */
    work: Promise<void>
}

function settingsOf (profile: GnmiProfile): string {
    return JSON.stringify([profile.name, { ...profile.options, starredPaths: undefined, savedSubscriptions: undefined, savedHistoryDays: undefined, writesEnabled: undefined }])
}

function identityOf (ref: TelemetrySourceRef, path: string): Identity {
    return {
        path,
        profileId: ref.profileId,
        mode: ref.mode ?? 'STREAM',
        streamMode: ref.streamMode ?? 'SAMPLE',
        sampleIntervalSec: ref.sampleIntervalSec ?? 10,
    }
}

function keyOf (id: Identity): string {
    return [id.profileId, id.path, id.mode, id.streamMode, id.sampleIntervalSec].join('|')
}

/** Streams that the device can be asked for together. */
function groupOf ({ asked, id }: StreamEntry): string {
    return [asked, id.streamMode, id.sampleIntervalSec].join('|')
}

/**
 * What to ask for when a device refuses a path: all around it. Junos gives
 * `…/state/counters` but not `…/state/counters/in-octets`. Null when that would be too much.
 */
export function widerPath (path: string): string | null {
    const wider = parentPath(path)
    return pathSegments(wider).length > 2 ? wider : null
}

/**
 * Shares gNMI subscriptions: everyone who watches the same path of the same
 * target in the same way (tabs, dashboard tiles) gets the same values. The
 * first `observe()` starts it, the last one to leave ends it.
 *
 * All streams of a target go over one connection, a `gnmic` process: devices
 * take only a few (Junos 5), and not only from NexTerm. gnmic can't change
 * what it subscribes to, so another set of streams starts it anew.
 */
@Injectable({ providedIn: 'root' })
export class GnmiTelemetryBroker implements TelemetryBroker {
    private readonly streams = new Map<string, StreamEntry>()
    private readonly connections = new Map<string, Connection>()
    private readonly unsaved = new Map<string, GnmiProfile>()
    /** Paths that a device has refused, as `profileId|path`. */
    private readonly refused = new Map<string, GnmiStreamError>()
    private readonly seen = new Map<string, Set<string>>()
    private settleTimer: ReturnType<typeof setTimeout> | null = null

    // eslint-disable-next-line @typescript-eslint/max-params -- Angular dependency injection
    constructor (
        private readonly gnmi: GnmiService,
        private readonly profiles: ProfilesService,
        private readonly login: GnmiLoginService,
        config: ConfigService,
    ) {
        config.changed$.subscribe(() => {
            if (!this.streams.size) { return }
            if (this.settleTimer) { clearTimeout(this.settleTimer) }
            this.settleTimer = setTimeout(() => void this.applyEdits(), SETTLE_MS)
        })
    }

    /**
     * Makes a target that isn't saved (quick connect, or deleted since) known
     * under `id`. A saved one with this id comes first. Returns how to forget it.
     */
    registerProfile (id: string, profile: GnmiProfile): () => void {
        this.unsaved.set(id, profile)
        return () => {
            if (this.unsaved.get(id) === profile) { this.unsaved.delete(id) }
        }
    }

    observe (ref: TelemetrySourceRef, path: string): Observable<TelemetrySample> {
        return new Observable<TelemetrySample>(subscriber => {
            const id = identityOf(ref, path)
            const entry = this.streams.get(keyOf(id)) ?? this.start(id)
            if (entry.graceTimer) {
                clearTimeout(entry.graceTimer)
                entry.graceTimer = null
            }
            entry.refCount += 1
            const inner = entry.subject.subscribe(subscriber)
            return () => {
                inner.unsubscribe()
                entry.refCount -= 1
                if (!entry.refCount && !entry.closed) {
                    entry.graceTimer = setTimeout(() => this.close(entry), TEARDOWN_GRACE_MS)
                }
            }
        })
    }

    /** The errors of a subscription that `observe()` has started. */
    observeErrors (ref: TelemetrySourceRef, path: string): Observable<GnmiStreamError> {
        return this.streams.get(keyOf(identityOf(ref, path)))?.errors.asObservable() ?? EMPTY
    }

    /** The paths that this target has sent values of since the app started. */
    pathsOf (profileId: string): string[] {
        return [...this.seen.get(profileId) ?? []]
    }

    private start (id: Identity): StreamEntry {
        const key = keyOf(id)
        const refusal = this.refused.get(`${id.profileId}|${id.path}`)
        const asked = (refusal ? widerPath(id.path) : null) ?? id.path
        const entry: StreamEntry = { id, key, asked, refusal, handle: null, subject: new Subject(), errors: new Subject(), refCount: 0, graceTimer: null, settings: '', closed: false }
        this.streams.set(key, entry)
        if (id.mode === 'STREAM') {
            this.changed(id.profileId)
        } else {
            this.spawn(entry).catch(err => this.fail(entry, err))
        }
        return entry
    }

    private close (entry: StreamEntry): void {
        if (entry.closed) { return }
        entry.closed = true
        clearTimeout(entry.pollTimer)
        clearTimeout(entry.doubtTimer)
        entry.handle?.kill()
        // The key may already belong to a newer subscription.
        if (this.streams.get(entry.key) === entry) { this.streams.delete(entry.key) }
        entry.subject.complete()
        if (entry.id.mode === 'STREAM') { this.changed(entry.id.profileId) }
    }

    private fail (entry: StreamEntry, err: unknown): void {
        entry.errors.next(err instanceof Error ? err : new Error(String(err)))
        this.close(entry)
    }

    /** Has the device asked for all around a path it refuses. False when that was tried, or can't help. */
    private askWider (entry: StreamEntry, err: GnmiStreamError): boolean {
        const wider = widerPath(entry.id.path)
        if (!err.badPath || !wider || entry.asked !== entry.id.path) { return false }
        entry.asked = wider
        entry.refusal = err
        this.refused.set(`${entry.id.profileId}|${entry.id.path}`, err)
        return true
    }

    /** Gives a value, or the values of a group, to who watches this path. */
    private deliver (entry: StreamEntry, sent: GnmiNotification): void {
        for (const n of leavesOf(sent)) { this.deliverOne(entry, n) }
    }

    private deliverOne (entry: StreamEntry, n: GnmiNotification): void {
        this.remember(entry.id.profileId, n.path)
        if (entry.asked !== entry.id.path) {
            if (!pathUnder(entry.id.path, n.path)) {
                if (entry.refusal && !entry.doubtTimer && entry.id.mode === 'STREAM') {
                    entry.doubtTimer = setTimeout(() => {
                        if (entry.refusal) { this.fail(entry, entry.refusal) }
                    }, entry.id.streamMode === 'SAMPLE' ? entry.id.sampleIntervalSec * 2000 + 5000 : 30_000)
                }
                return
            }
            entry.refusal = undefined
        }
        entry.subject.next({ timestampNs: n.timestampNs, path: n.path, value: n.value, kind: n.kind })
    }

    private remember (profileId: string, path: string): void {
        let paths = this.seen.get(profileId)
        if (!paths) { this.seen.set(profileId, paths = new Set()) }
        if (paths.size < MAX_SEEN) { paths.add(path) }
    }

    /** The profile as saved, with the defaults of its group and of the app. */
    private async profileOf (id: string): Promise<GnmiProfile | undefined> {
        const saved = (await this.profiles.getProfiles({ includeBuiltin: false }))
            .find(p => p.id === id && p.type === 'gnmi') as PartialProfile<GnmiProfile> | undefined
        return saved ? this.profiles.getConfigProxyForProfile<GnmiProfile>(saved) : this.unsaved.get(id)
    }

    /** Running subscriptions of an edited target start again with what it says now. */
    private async applyEdits (): Promise<void> {
        for (const profileId of this.connections.keys()) { this.changed(profileId) }
        for (const entry of [...this.streams.values()].filter(e => e.id.mode !== 'STREAM')) {
            const profile = await this.profileOf(entry.id.profileId)
            // A deleted target goes on as it is until its last tab closes.
            if (!profile || entry.closed || !entry.settings || settingsOf(profile) === entry.settings) { continue }
            const { handle } = entry
            entry.handle = null
            clearTimeout(entry.pollTimer)
            handle?.kill()
            this.spawn(entry).catch(err => this.fail(entry, err))
        }
    }

    // ─── STREAM: one connection per device ──────────────────────────

    private streamsOf (profileId: string): StreamEntry[] {
        return [...this.streams.values()].filter(e => e.id.mode === 'STREAM' && e.id.profileId === profileId)
    }

    /** The streams or the settings of a device may be others now. */
    private changed (profileId: string): void {
        let connection = this.connections.get(profileId)
        if (!connection) {
            connection = { profileId, handle: null, running: '', timer: null, work: Promise.resolve() }
            this.connections.set(profileId, connection)
        }
        const c = connection
        if (c.timer) { clearTimeout(c.timer) }
        c.timer = setTimeout(() => {
            c.timer = null
            c.work = c.work.then(() => this.connect(c)).catch(err => {
                this.disconnect(c)
                this.streamsOf(profileId).forEach(entry => this.fail(entry, err))
            })
        }, GATHER_MS)
    }

    private disconnect (c: Connection): void {
        const { handle } = c
        c.watch?.stop()
        c.handle = null
        c.running = ''
        handle?.kill()
    }

    /** Has the connection carry the streams that are watched now, with the settings of now. */
    private async connect (c: Connection): Promise<void> {
        const nobody = () => {
            if (this.streamsOf(c.profileId).length) { return false }
            this.disconnect(c)
            if (!c.timer) { this.connections.delete(c.profileId) }
            return true
        }
        if (nobody()) { return }
        const profile = await this.profileOf(c.profileId) ?? c.profile
        if (!profile) {
            throw new Error('This gNMI target isn\'t among the saved profiles any more')
        }
        const settings = settingsOf(profile)
        const what = () => JSON.stringify([settings, this.streamsOf(c.profileId).map(e => [e.key, e.asked])])
        if (c.running === what()) { return }
        const target = await this.login.withLogin(profile)
        const old = c.handle
        this.disconnect(c)
        // The device counts the old connection until it is closed.
        await old?.ended
        // Everyone may have left meanwhile: a process started now would never end.
        if (nobody()) { return }
        c.profile = profile
        c.running = what()
        const entries = this.streamsOf(c.profileId)
        // Several counters of a port may all come from one group.
        const groups = [...new Set(entries.map(groupOf))].map((group, i) => ({ name: `s${i + 1}`, entries: entries.filter(e => groupOf(e) === group) }))
        const named = new Map(groups.map(g => [g.name, g.entries]))
        const handle = this.gnmi.stream(target, groups.map(({ name, entries: [{ id, asked }] }) => ({
            name, path: asked, streamMode: id.streamMode, sampleIntervalSec: id.sampleIntervalSec,
        })))
        c.handle = handle
        const { host, port } = target.options
        const sampled = entries.filter(e => e.id.streamMode === 'SAMPLE').map(e => e.id.sampleIntervalSec)
        const watch = new ReconnectWatch(() => answers(host, port), sampled.length ? Math.min(...sampled) : null, () => {
            c.running = ''
            this.changed(c.profileId)
        })
        c.watch = watch
        handle.on('notification', (n: GnmiNotification, name: string) => {
            if (c.handle !== handle) { return }
            watch.value()
            for (const entry of named.get(name) ?? []) {
                if (!entry.closed) { this.deliver(entry, n) }
            }
        })
        handle.on('error', (err: GnmiStreamError, name?: string) => {
            if (c.handle !== handle) { return }
            if (err.lost) { watch.lost() }
            const all = !name || err.login
            // Before the streams hear of it: none of them may try this login again.
            if (all && !err.transient) { this.disconnect(c) }
            for (const entry of all ? entries : named.get(name) ?? []) {
                if (entry.closed) { continue }
                if (err.transient) {
                    entry.errors.next(err)
                } else if (!all && this.askWider(entry, err)) {
                    this.changed(c.profileId)
                } else {
                    this.fail(entry, entry.refusal ?? err)
                }
            }
        })
        handle.on('close', () => {
            if (c.handle !== handle) { return }
            this.disconnect(c)
            entries.forEach(entry => this.close(entry))
        })
    }

    // ─── ONCE and POLL: a connection of their own, for a moment ─────

    private async spawn (entry: StreamEntry): Promise<void> {
        const profile = await this.profileOf(entry.id.profileId)
        if (!profile) {
            throw new Error('This gNMI target isn\'t among the saved profiles any more')
        }
        const settings = settingsOf(profile)
        entry.settings = settings
        const target = await this.login.withLogin(profile)
        // Everyone may have left meanwhile: a process started now would never end. Or a newer edit is on its way.
        if (entry.closed || entry.settings !== settings) { return }
        this.run(target, entry)
    }

    private run (target: GnmiProfile, entry: StreamEntry): void {
        const { id } = entry
        const handle = this.gnmi.once(target, entry.asked)
        entry.handle = handle
        // After an edit the old process still ends, and may still say something.
        const current = () => entry.handle === handle
        handle.on('notification', (n: GnmiNotification) => {
            if (current()) { this.deliver(entry, n) }
        })
        handle.on('error', (err: GnmiStreamError) => {
            if (!current()) { return }
            if (this.askWider(entry, err)) {
                this.run(target, entry)
            } else if (err.transient) {
                entry.errors.next(err)
            } else {
                this.fail(entry, entry.refusal ?? err)
            }
        })
        handle.on('close', () => {
            if (!current()) { return }
            // All around the path has come, and it isn't among it.
            if (entry.refusal) {
                this.fail(entry, entry.refusal)
                return
            }
            // gnmic's own poll mode asks again only when a key is pressed in a terminal.
            if (id.mode === 'POLL' && !entry.closed) {
                entry.pollTimer = setTimeout(() => this.run(target, entry), id.sampleIntervalSec * 1000)
            } else {
                this.close(entry)
            }
        })
    }
}
