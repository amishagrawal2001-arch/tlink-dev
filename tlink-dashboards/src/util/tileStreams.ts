import { Subscription } from 'rxjs'
import type { TelemetryBroker, TelemetrySample } from 'tlink-core'
import { DashboardTile } from '../api'
import { Sample } from './paths'
import { evaluateThreshold } from './threshold'

/** How many recent samples each tile keeps for sparkline / chart rendering. */
export const TILE_BUFFER_SIZE = 60

export interface TileRuntime {
    /** The tile as it is now; replaced when it is edited. */
    tile: DashboardTile
    /** Rolling buffer of recent numeric samples (oldest-first). */
    samples: Sample[]
    /** Most recent value, numeric or string. Null before the first sample. */
    latest: number | string | null
    /** Value just before `latest`, for the delta chip. */
    previous: number | null
    /** Wall-clock ms of the most recent sample for the age label. */
    latestWallMs: number | null
    /** Why there is no data, until the next sample. */
    error: string | null
    /** The stream is over; only `restart()` brings data again. */
    ended: boolean
    /** True when the latest sample satisfies tile.threshold. */
    alertActive: boolean
}

interface Entry { runtime: TileRuntime; key: string; subs: Subscription }

/** Tiles with the same key can go on with the same data. */
function streamKey (tile: DashboardTile): string {
    return JSON.stringify([tile.type, tile.source.kind, tile.source.profileId, tile.path])
}

function coerceNumber (v: unknown): number | null {
    if (typeof v === 'number' && Number.isFinite(v)) { return v }
    if (typeof v === 'string' && v.trim() !== '') {
        const n = Number(v)
        return Number.isFinite(n) ? n : null
    }
    return null
}

/** The live data of a dashboard's tiles: one subscription each. */
export class TileStreams {
    private readonly entries = new Map<string, Entry>()

    constructor (
        private readonly broker: Pick<TelemetryBroker, 'observe' | 'observeErrors'>,
        private readonly onChange: () => void,
        private readonly onAlert: (tile: DashboardTile, value: number) => void,
    ) { }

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
            // The user is looking at the tile while editing it: no notification.
            r.alertActive = !!tile.threshold && typeof r.latest === 'number' && evaluateThreshold(r.latest, tile.threshold)
        }
    }

    restart (tileId: string): void {
        const entry = this.entries.get(tileId)
        if (entry) { this.start(entry.runtime.tile) }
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
        const r: TileRuntime = {
            tile,
            samples: [],
            latest: null,
            previous: null,
            latestWallMs: null,
            error: null,
            ended: false,
            alertActive: false,
        }
        const subs = new Subscription()
        this.entries.set(tile.id, { runtime: r, key: streamKey(tile), subs })
        const fail = (err: unknown) => {
            const message = err instanceof Error ? err.message : ''
            r.error = message ? message : 'Stream error'
            this.onChange()
        }
        const end = () => {
            r.ended = true
            r.error ??= 'The data stream ended'
            this.onChange()
        }
        subs.add(this.broker.observe(tile.source, tile.path).subscribe({
            next: s => this.applySample(r, s),
            error: (err: unknown) => {
                fail(err)
                end()
            },
            complete: end,
        }))
        // After observe(), which creates the stream these errors belong to.
        subs.add(this.broker.observeErrors?.(tile.source, tile.path).subscribe({ next: fail, error: fail }))
    }

    private applySample (r: TileRuntime, s: TelemetrySample): void {
        if (s.kind === 'delete') { return }
        const value = coerceNumber(s.value)
        r.error = null
        // Charts need numbers; a value tile may show a label too.
        if (r.tile.type !== 'value') {
            if (value === null) {
                this.onChange()
                return
            }
            r.samples.push({ t: Math.floor(s.timestampNs / 1_000_000), v: value })
            r.samples.splice(0, r.samples.length - TILE_BUFFER_SIZE)
        }
        if (typeof r.latest === 'number') { r.previous = r.latest }
        if (value !== null) {
            r.latest = Number(value.toFixed(2))
        } else {
            r.latest = s.value === null || s.value === undefined ? null : String(s.value)
        }
        r.latestWallMs = Date.now()
        this.checkThreshold(r, value)
        this.onChange()
    }

    /**
     * Reports only the moment a value crosses its threshold, not every value
     * beyond it. A sample without a number leaves an alert as it is.
     */
    private checkThreshold (r: TileRuntime, value: number | null): void {
        const { threshold } = r.tile
        if (!threshold) {
            r.alertActive = false
            return
        }
        if (value === null) { return }
        const active = evaluateThreshold(value, threshold)
        if (active && !r.alertActive) { this.onAlert(r.tile, value) }
        r.alertActive = active
    }
}
