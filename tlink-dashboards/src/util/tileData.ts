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
    /** Or all of them by name. */
    list: GraphCard[]
    /** Or too many to show: the user picks one. */
    choices: GraphCard[]
    /** The choices are numbers of one kind: the highest could be shown instead. */
    comparable: boolean
    total: number
    /** Which of them are shown, when those are the highest. */
    picked: string
    /** The paths beyond the limit of the alert. */
    over: ReadonlySet<string>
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

/** "48 UP · 24 DOWN" for a list of states. */
function tally (cards: GraphCard[]): string {
    const counts = new Map<string, number>()
    for (const c of cards) {
        // A number, or none yet. SNMP's states are numbers too, but shown as "up".
        if (/^(—|-?\d)/.test(c.value.value)) { return '' }
        counts.set(c.value.value, (counts.get(c.value.value) ?? 0) + 1)
    }
    return counts.size > 4 ? '' : [...counts].sort((a, b) => b[1] - a[1]).map(([state, n]) => `${n} ${state}`).join(' · ')
}

/** The first of the cards, each where it was before: a line that stays keeps its color. */
function inPlace (cards: GraphCard[], r: TileRuntime): GraphCard[] {
    const wanted = new Map(cards.map(c => [c.path, c]))
    const joining = cards.map(c => c.path).filter(p => !r.lines.includes(p))
    const kept = r.lines.map(p => wanted.has(p) ? p : joining.shift())
    r.lines = [...kept, ...joining].filter((p): p is string => !!p)
    return r.lines.map(p => wanted.get(p)!)
}

export function tileData (tile: DashboardTile, r: TileRuntime | undefined, now = Date.now()): TileData {
    const data: TileData = {
        message: '', problem: r?.error ?? '', ended: r?.ended ?? false, stale: false, age: '',
        card: null, series: [], list: [], choices: [], comparable: false, total: 0, picked: '', over: new Set(r?.alerts.keys()), alert: null,
    }
    if (!r) { return data }
    const { cards, total, metrics } = r.views.allCards(MAX_CHOICES, tile.pick)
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
    const drawn = metrics === 1 ? cards.filter(c => c.line.values.length) : []
    if (tile.type === 'list') {
        data.list = cards
        data.picked = total > cards.length ? `the first ${cards.length} of ${total}` : tally(cards)
    } else if (total === 1) {
        [data.card] = cards
    } else if (tile.pick && drawn.length && tile.type !== 'chart') {
        [data.card] = drawn
        data.picked = `${data.card.label} · ${tile.pick} of ${total}`
    } else if (tile.type === 'chart' && drawn.length && (tile.pick ?? total <= MAX_LINES)) {
        // Among many, those that rest at 0 say nothing: a port without errors, a part that uses no power.
        const busy = total > MAX_LINES && tile.pick === 'highest' ? drawn.filter(c => c.line.values.some(v => v !== 0)) : drawn
        data.series = busy.length ? chartSeries(tile.pick ? inPlace(busy.slice(0, MAX_LINES), r) : cards) : []
        if (!busy.length) {
            data.message = `All ${total} are at 0.`
        } else if (total > MAX_LINES) {
            data.picked = busy.length > MAX_LINES || busy.length === drawn.length ? `the ${data.series.length} ${tile.pick} of ${total}` : `${busy.length} of ${total}, the others are at 0`
        }
    } else if (metrics === 1 && cards.some(c => c.line.rate) && !drawn.length && (tile.pick ?? (tile.type === 'chart' && total <= MAX_LINES))) {
        data.message = 'Draws on the next sample.'
    } else {
        data.choices = tile.pick ? r.views.allCards(MAX_CHOICES).cards : cards
        data.comparable = metrics === 1 && cards.some(c => c.line.rate || c.line.values.length)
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
