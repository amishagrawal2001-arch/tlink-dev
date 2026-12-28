import { ChartSeries, GraphCard, agoLabel, pathKeys, rateScale, shortName, valueScale } from 'tlink-core'
import { DashboardTile, TileThreshold } from '../api'
import { amountText } from './threshold'
import { TileRuntime } from './tileStreams'

/** What a tile shows now. */
export interface TileData {
    /** Why there is nothing to show (yet). */
    message: string
    /** What is wrong with the source; the last values stay. */
    problem: string
    /** Only "Try again" brings values. */
    ended: boolean
    /** The values are old. */
    stale: boolean
    age: string
    /** The tile's one series. */
    card: GraphCard | null
    /** Or a few of the same metric, in one chart. */
    series: ChartSeries[]
    /** Or too many to show: the user picks one. */
    choices: GraphCard[]
    total: number
    alert: { severity: NonNullable<TileThreshold['severity']>, text: string } | null
}

/** Lines in one chart. More can't be told apart. */
const MAX_LINES = 6
const MAX_CHOICES = 200
/** After this long without a first value, the path is worth a look. */
const PATIENCE_MS = 25_000

/** "et-0/0/1 · in-octets" for a tile without a title. */
export function tileTitle (tile: Pick<DashboardTile, 'title' | 'path'>): string {
    if (tile.title) { return tile.title }
    const keys = pathKeys(tile.path).map(k => k.value).filter(v => v && v !== '*')
    return [...keys, shortName(tile.path)].join(' · ')
}

export function thresholdText (t: TileThreshold): string {
    return `${t.op} ${amountText(t.value)}`
}

/** The lines in one unit, that of the largest. */
function chartSeries (cards: GraphCard[]): ChartSeries[] {
    const top = Math.max(...cards.flatMap(c => c.line.values.map(Math.abs)), 0)
    const [first] = cards
    const scale = (first.line.rate ? rateScale : valueScale)(first.path, top)
    return cards.map(c => ({ label: c.label, line: { ...c.line, scale } }))
}

export function tileData (tile: DashboardTile, r: TileRuntime | undefined, now = Date.now()): TileData {
    const data: TileData = {
        message: '', problem: r?.error ?? '', ended: r?.ended ?? false, stale: false, age: '',
        card: null, series: [], choices: [], total: 0, alert: null,
    }
    if (!r) { return data }
    const { cards, total, metrics } = r.views.allCards(MAX_CHOICES)
    data.total = total
    if (!total) {
        data.message = r.error ? ''
            : r.lastAt !== null ? 'This is no longer sent by the device.'
                : now - r.startedAt < PATIENCE_MS ? 'Waiting for the first value…'
                    : 'Nothing has come for this path yet. Edit the dashboard to check it: Suggest lists what there is.'
        return data
    }
    const silent = r.lastAt === null ? 0 : now - r.lastAt
    data.age = silent < 2000 ? '' : agoLabel(silent)
    data.stale = r.ended || silent > 3000 * (tile.source.sampleIntervalSec ?? 10) + 10_000
    if (total === 1) {
        [data.card] = cards
    } else if (tile.type === 'chart' && metrics === 1 && total <= MAX_LINES && cards.some(c => c.line.values.length)) {
        data.series = chartSeries(cards)
    } else {
        data.choices = cards
    }
    if (r.alerts.size && tile.threshold) {
        const names = [...r.alerts.keys()].map(p => cards.find(c => c.path === p)?.label ?? p)
        data.alert = {
            severity: tile.threshold.severity ?? 'warning',
            text: total === 1 ? thresholdText(tile.threshold) : `${names.length > 2 ? `${names.length} series` : names.join(', ')} ${thresholdText(tile.threshold)}`,
        }
    }
    return data
}
