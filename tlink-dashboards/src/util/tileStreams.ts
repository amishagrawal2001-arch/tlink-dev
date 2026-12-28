import { Subscription } from 'rxjs'
import { TelemetryBroker, TelemetrySample, TelemetrySourceRef, TelemetryViews } from 'tlink-core'
import { DashboardTile } from '../api'
import { evaluateThreshold } from './threshold'

export interface TileRuntime {
    /** The tile as it is now; replaced when it is edited. */
    tile: DashboardTile
    /** What came: one series, or several when the path leaves out which. */
    views: TelemetryViews
    startedAt: number
    /** When the last value came. */
    lastAt: number | null
    /** Why there is no new data, until the next sample. */
    error: string | null
    /** The stream is over; only a restart brings data again. */
    ended: boolean
    /** The paths beyond the threshold, and whether the user has been told. */
    alerts: Map<string, boolean>
    /** The paths of the lines in a chart of the highest, each in its place: a line keeps its color while others come and go. */
    lines: string[]
}

interface Entry { runtime: TileRuntime, key: string, settings: string, subs: Subscription }

export interface TileStreamsHost {
    broker: Pick<TelemetryBroker, 'observe' | 'observeErrors'>
    /** Something to draw. */
    onChange: () => void
    /** A value is beyond its threshold. True when the user was told, or doesn't want to be; false to be asked again. */
    onAlert: (tile: DashboardTile, path: string, level: { value: number, text: string }) => boolean
    /** Something that differs once the source's profile was edited. */
    settingsOf: (source: TelemetrySourceRef) => string
}

/** SNMP's interface counters have only an index; the names are values of their own. */
const SNMP_INTERFACE = /^\/snmp\/if(?!Name\b)/

/** Tiles with the same key can go on with the same data. */
function streamKey (tile: DashboardTile): string {
    return JSON.stringify([tile.source.kind, tile.source.profileId, tile.source.sampleIntervalSec, tile.path])
}

/** The live data of a dashboard's tiles: one subscription each. */
export class TileStreams {
    private readonly entries = new Map<string, Entry>()
    private windowSec = 0

    constructor (private readonly host: TileStreamsHost) { }

    get (tileId: string): TileRuntime | undefined {
        return this.entries.get(tileId)?.runtime
    }

    /** Show these tiles: new ones and those with another source start, the others keep their data, missing ones stop. */
    setTiles (tiles: DashboardTile[]): void {
        const ids = new Set(tiles.map(t => t.id))
        for (const id of [...this.entries.keys()]) {
            if (!ids.has(id)) { this.stop(id) }
        }
        for (const tile of tiles) {
            const entry = this.entries.get(tile.id)
            if (entry?.key !== streamKey(tile)) {
                this.start(tile)
                continue
            }
            const r = entry.runtime
            r.tile = tile
            r.views.setDisplay(tile.display ?? 'auto')
            r.views.average = tile.averageSec ?? 0
            r.alerts.clear()
            // The user is looking at the tile while editing it: no notification.
            for (const path of r.views.paths) {
                if (!r.ended && this.beyond(r, path)) { r.alerts.set(path, true) }
            }
        }
    }

    /** Seconds of history in the charts; 0 is everything kept. */
    setWindow (seconds: number): void {
        this.windowSec = seconds
        for (const { runtime } of this.entries.values()) { runtime.views.windowSec = seconds }
    }

    /** Once a second. */
    tick (now = Date.now()): void {
        for (const { runtime: r } of this.entries.values()) {
            r.views.tick(now)
            for (const [path, told] of r.alerts) {
                if (!told) { this.tell(r, path) }
            }
        }
    }

    restart (tileId: string): void {
        const entry = this.entries.get(tileId)
        if (entry) { this.start(entry.runtime.tile) }
    }

    /** After an edit of the profiles: what ended because of the old settings (a refused login) gets another try. */
    restartEdited (): void {
        for (const { runtime, settings } of [...this.entries.values()]) {
            if (runtime.ended && this.host.settingsOf(runtime.tile.source) !== settings) { this.start(runtime.tile) }
        }
    }

    stopAll (): void {
        for (const id of [...this.entries.keys()]) { this.stop(id) }
    }

    private stop (id: string): void {
        this.entries.get(id)?.subs.unsubscribe()
        this.entries.delete(id)
    }

    private start (tile: DashboardTile): void {
        this.stop(tile.id)
        const views = new TelemetryViews(false)
        views.setDisplay(tile.display ?? 'auto')
        views.average = tile.averageSec ?? 0
        views.windowSec = this.windowSec
        const r: TileRuntime = { tile, views, startedAt: Date.now(), lastAt: null, error: null, ended: false, alerts: new Map(), lines: [] }
        const subs = new Subscription()
        this.entries.set(tile.id, { runtime: r, key: streamKey(tile), settings: this.host.settingsOf(tile.source), subs })
        const fail = (err: unknown) => {
            const message = err instanceof Error ? err.message : ''
            r.error = message ? message : 'The data stream has a problem'
            this.host.onChange()
        }
        const end = () => {
            r.ended = true
            r.error ??= 'The data stream ended'
            // Nothing is known about the value from now on.
            r.alerts.clear()
            this.host.onChange()
        }
        const { broker } = this.host
        subs.add(broker.observe(tile.source, tile.path).subscribe({
            next: s => this.applySample(r, s),
            error: (err: unknown) => {
                fail(err)
                end()
            },
            complete: end,
        }))
        // After observe(), which creates the stream these errors belong to.
        subs.add(broker.observeErrors?.(tile.source, tile.path).subscribe({ next: fail, error: fail }))
        if (tile.source.kind === 'collector' && SNMP_INTERFACE.test(tile.path)) {
            subs.add(broker.observe(tile.source, '/snmp/ifName').subscribe({ next: s => views.learnName(s.path ?? '', s.value), error: () => undefined }))
        }
    }

    private applySample (r: TileRuntime, s: TelemetrySample): void {
        const path = s.path ?? r.tile.path
        r.views.add({ path, timestampNs: s.timestampNs, value: s.value, kind: s.kind, counter: s.counter })
        r.error = null
        if (s.kind === 'delete') {
            const left = new Set(r.views.paths)
            for (const p of [...r.alerts.keys()]) {
                if (!left.has(p)) { r.alerts.delete(p) }
            }
        } else {
            r.lastAt = Date.now()
            this.check(r, path)
        }
        this.host.onChange()
    }

    private beyond (r: TileRuntime, path: string): boolean {
        const { threshold } = r.tile
        const level = threshold ? r.views.level(path) : null
        return !!threshold && !!level && evaluateThreshold(level.value, threshold)
    }

    /** Tells the user when a value crosses its threshold, not at every value beyond it. */
    private check (r: TileRuntime, path: string): void {
        // A sample without a number leaves an alert as it is.
        if (!r.tile.threshold || !r.views.level(path)) { return }
        if (!this.beyond(r, path)) {
            r.alerts.delete(path)
        } else if (!r.alerts.get(path)) {
            this.tell(r, path)
        }
    }

    private tell (r: TileRuntime, path: string): void {
        const level = r.views.level(path)
        if (level) { r.alerts.set(path, this.host.onAlert(r.tile, path, level)) }
    }
}
