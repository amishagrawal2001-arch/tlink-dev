import { Injectable } from '@angular/core'
import { EMPTY, Observable, Subject } from 'rxjs'
import { PartialProfile, ProfilesService, TelemetryBroker, TelemetrySample, TelemetrySourceRef } from 'tlink-core'
import { GnmiNotification, GnmiProfile } from '../api'
import { GnmiService, GnmiSubscribeHandle } from './gnmi.service'
import { GnmiLoginService } from './login.service'

/** Closing a tab and opening it again shouldn't log in twice. */
const TEARDOWN_GRACE_MS = 500

interface Identity extends Required<Omit<TelemetrySourceRef, 'kind'>> {
    path: string
}

interface StreamEntry {
    id: Identity
    key: string
    handle: GnmiSubscribeHandle | null
    subject: Subject<TelemetrySample>
    /** Apart from `subject`: a reconnect must not end the stream for those who watch it. */
    errors: Subject<Error & { transient?: boolean }>
    refCount: number
    graceTimer: ReturnType<typeof setTimeout> | null
    /** Until a POLL subscription asks again. */
    pollTimer?: ReturnType<typeof setTimeout>
    closed: boolean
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

/**
 * Shares gNMI subscriptions: everyone who watches the same path of the same
 * target in the same way (tabs, dashboard tiles) gets the values of one
 * `gnmic` process. The first `observe()` starts it, the last one to leave ends it.
 */
@Injectable({ providedIn: 'root' })
export class GnmiTelemetryBroker implements TelemetryBroker {
    private readonly streams = new Map<string, StreamEntry>()
    private readonly unsaved = new Map<string, GnmiProfile>()

    constructor (
        private readonly gnmi: GnmiService,
        private readonly profiles: ProfilesService,
        private readonly login: GnmiLoginService,
    ) { }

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
    observeErrors (ref: TelemetrySourceRef, path: string): Observable<Error & { transient?: boolean }> {
        return this.streams.get(keyOf(identityOf(ref, path)))?.errors.asObservable() ?? EMPTY
    }

    private start (id: Identity): StreamEntry {
        const key = keyOf(id)
        const entry: StreamEntry = { id, key, handle: null, subject: new Subject(), errors: new Subject(), refCount: 0, graceTimer: null, closed: false }
        this.streams.set(key, entry)
        this.spawn(entry).catch(err => {
            entry.errors.next(err instanceof Error ? err : new Error(String(err)))
            this.close(entry)
        })
        return entry
    }

    private close (entry: StreamEntry): void {
        if (entry.closed) { return }
        entry.closed = true
        clearTimeout(entry.pollTimer)
        entry.handle?.kill()
        // The key may already belong to a newer subscription.
        if (this.streams.get(entry.key) === entry) { this.streams.delete(entry.key) }
        entry.subject.complete()
    }

    private async spawn (entry: StreamEntry): Promise<void> {
        const { id } = entry
        const saved = (await this.profiles.getProfiles({ includeBuiltin: false }))
            .find(p => p.id === id.profileId && p.type === 'gnmi') as PartialProfile<GnmiProfile> | undefined
        const profile = saved ? this.profiles.getConfigProxyForProfile<GnmiProfile>(saved) : this.unsaved.get(id.profileId)
        if (!profile) {
            throw new Error('This gNMI target isn\'t among the saved profiles any more')
        }
        const target = await this.login.withLogin(profile)
        // Everyone may have left meanwhile: a process started now would never end.
        if (entry.closed) { return }
        this.run(target, entry)
    }

    private run (target: GnmiProfile, entry: StreamEntry): void {
        const { id } = entry
        const stream = id.mode === 'STREAM'
        // gnmic's own poll mode asks again only when a key is pressed in a terminal.
        const poll = id.mode === 'POLL'
        const handle = this.gnmi.subscribe(target, {
            mode: poll ? 'ONCE' : id.mode,
            subscriptions: [{
                path: id.path,
                streamMode: stream ? id.streamMode : undefined,
                sampleIntervalNs: stream && id.streamMode === 'SAMPLE' ? id.sampleIntervalSec * 1_000_000_000 : undefined,
            }],
        })
        entry.handle = handle
        handle.on('notification', (n: GnmiNotification) => {
            entry.subject.next({ timestampNs: n.timestampNs, path: n.path, value: n.value, kind: n.kind })
        })
        handle.on('error', (err: Error & { transient?: boolean }) => {
            entry.errors.next(err)
            if (!err.transient) { this.close(entry) }
        })
        handle.on('close', () => {
            if (poll && !entry.closed) {
                entry.pollTimer = setTimeout(() => this.run(target, entry), id.sampleIntervalSec * 1000)
            } else {
                this.close(entry)
            }
        })
    }
}
