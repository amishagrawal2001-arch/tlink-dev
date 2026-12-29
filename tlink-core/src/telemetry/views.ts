import { componentLabels, lastKeyLabel, leafName, metricLabels, metricOf, naturalCompare, parentPath, pathKeys, pathSegments, pathUnder, shortName } from './paths'
import { FormattedValue, ValueScale, durationChange, formatNumber, formatTelemetryValue, isCounterPath, isTimeValue, rateScale, rateSeries, telemetryNumber, valueScale } from './values'

/** One value from a source, with its full path. */
export interface TelemetryEvent {
    path: string
    timestampNs: number
    value: unknown
    kind: 'update' | 'delete'
    /** Whether it only grows, when the source knows; else its name tells. */
    counter?: boolean
    /** The subscription it came through, when the same path can come through several. */
    source?: string
}

export type TelemetryViewMode = 'wire' | 'latest' | 'graphical'
export type TelemetryDisplay = 'auto' | 'value' | 'rate'
export type TelemetryOrder = 'name' | 'now' | 'peak'
/** Which of many series to show. */
export type TelemetryPick = 'highest' | 'lowest'

export interface StreamRow {
    id: number
    timestampNs: number
    path: string
    value: unknown
    valuePreview: string
    kind: 'update' | 'delete'
}

export interface TelemetryDelta {
    kind: 'up' | 'down' | 'same' | 'changed'
    label: string
}

/** A line to draw: values with their times (ms), in one unit. */
export interface TelemetryLine {
    times: number[]
    values: number[]
    /** The unit of the axis. */
    scale: ValueScale
    /** One of the values, in the unit that fits it. */
    format: (n: number) => FormattedValue
    /** Whether the values are rates of a counter. */
    rate: boolean
}

export interface LatestRow {
    path: string
    name: string
    value: FormattedValue
    delta: TelemetryDelta
    line: TelemetryLine
    age: string
    fresh: boolean
}

export interface LatestGroup {
    id: string
    path: string
    /** The component the group is about, e.g. an interface. */
    label: string | null
    rows: LatestRow[]
}

export interface MetricChoice {
    metric: string
    label: string
    count: number
}

interface MetricStat extends MetricChoice {
    varying: number
    clock: boolean
}

export interface GraphCard {
    path: string
    label: string
    value: FormattedValue
    delta: TelemetryDelta
    line: TelemetryLine
    note: string
}

/** One path's current value and recent history. */
interface Series {
    path: string
    metric: string
    counter: boolean
    value: unknown
    previous: unknown
    /** When the last value arrived here. The device's clock may be off. */
    seenAt: number
    updates: number
    /** Whether the number ever changed. */
    varies: boolean
    values: number[]
    times: number[]
    round: Round
    /** The subscription a counter follows, and how often others brought it since that one last did. */
    source?: string
    elsewhere: Map<string, number>
    /** A sample that came too early to tell a rate, and how soon after the one before. See `tooEarly`. */
    early?: { value: number, time: number, gap: number }
    /** The last line made of it. The same object again tells the chart that nothing changed. */
    drawn?: { key: string, line: TelemetryLine }
}

/**
 * When values last came for one container (all `/interfaces/interface/state/counters`),
 * and when before that. Junos sends a counter that is 0 only once: that it
 * still is 0 shows only in the others being sent.
 */
interface Round {
    newest: number
    before: number
    seenAt: number
}

/** Values of one round come within this time (ms). */
const ROUND_MS = 500

/** The shortest interval one can ask for. */
const MIN_INTERVAL_MS = 1000

/** Rows kept in the log, and samples kept per path (at 10 s: 83 minutes). */
const MAX_ROWS = 5000
const MAX_HISTORY = 500
const PREVIEW_LENGTH = 240
/** What is drawn at once; "Show more" adds as much again. */
const LOG_PAGE = 300
const LATEST_PAGE = 300
const CARD_PAGE = 60

/** The interface names SNMP gives apart from the index that every other column uses. */
const SNMP_NAMES = ['/snmp/ifDescr', '/snmp/ifName']

/** An OID that has no name here: `/snmp/1.3.6.1.4.1.2636.3.1.13.1.8[index=1]` belongs to the table `/snmp/1.3.6.1.4.1.2636.3.1.13.1`. */
function tableOf (path: string): string | null {
    return /^(\/snmp\/\d+(?:\.\d+)+)\.\d+(?:\[|$)/.exec(path)?.[1] ?? null
}

export function agoLabel (ms: number): string {
    const s = Math.max(0, Math.round(ms / 1000))
    if (s < 60) { return `${s}s` }
    const m = Math.round(s / 60)
    return m < 60 ? `${m}m` : m < 1440 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d`
}

/** JSON has no NaN or Infinity and would make them null. */
function jsonValue (value: unknown): unknown {
    return typeof value === 'number' && !Number.isFinite(value) ? String(value) : value
}

function preview (value: unknown, kind: 'update' | 'delete'): string {
    if (kind === 'delete') { return '(deleted)' }
    if (value === null || value === undefined) { return 'null' }
    const text = typeof value === 'object' ? JSON.stringify(value) : String(value)
    return text.length > PREVIEW_LENGTH ? text.slice(0, PREVIEW_LENGTH) + '…' : text
}

/**
 * What a telemetry tab shows of a stream: a log, the latest value of each
 * path, and charts. Shared by the gNMI and the collector tab; no Angular here.
 */
export class TelemetryViews {
    mode: TelemetryViewMode = 'wire'
    filter = ''
    paused = false
    /** Rows that came in while paused. */
    pending = 0
    received = 0
    /** Values per second, over the last 10 s. */
    receiveRate = 0
    selectedRow: StreamRow | null = null
    /** The metric to chart; null picks one. */
    metric: string | null = null
    /** Seconds of history in the charts; 0 is everything kept. */
    windowSec = 0

    /** Seconds a rate is the average of; 0 takes it from sample to sample. */
    private averageSec = 0
    display: TelemetryDisplay = 'auto'
    /** The charts by name, or the highest first: by the value now, or by the peak in the time shown. */
    order: TelemetryOrder = 'name'
    expandedPath: string | null = null
    /** Show only what a subscription to this path delivers. */
    scope: string | null = null
    now = Date.now()
    starred = new Set<string>()

    private rows: StreamRow[] = []
    private held: StreamRow[] = []
    private series = new Map<string, Series>()
    private names = new Map<string, string>()
    private rounds = new Map<string, Round>()
    private lastId = 0
    private version = 0
    private autoMetric: string | null = null
    private pages = 1
    private pagesKey = ''
    private ticks: number[] = []
    private counted = 0
    private readonly memos = new Map<string, { key: string, value: unknown }>()

    /** `keepLog`: whether to keep the rows of the wire view; a dashboard's tile has none. */
    constructor (private readonly keepLog = true) { }

    get size (): number { return this.series.size }
    get rowCount (): number { return this.rows.length }

    // ─── Input ──────────────────────────────────────────────────────

    /** Returns whether it is news, and not what another subscription already brought. */
    add (event: TelemetryEvent): boolean {
        this.received++
        const news = this.update(event, Date.now())
        if (!this.keepLog) { return news }
        const row: StreamRow = { id: ++this.lastId, ...event, valuePreview: preview(event.value, event.kind) }
        const target = this.paused ? this.held : this.rows
        target.unshift(row)
        if (target.length > MAX_ROWS) { target.length = MAX_ROWS }
        if (this.paused) { this.pending++ }
        return news
    }

    /** A value kept on disk from an earlier session: history, not news. */
    restore (path: string, timestampNs: number, value: unknown): void {
        this.update({ path, timestampNs, value, kind: 'update' }, Math.floor(timestampNs / 1e6))
    }

    private update (event: TelemetryEvent, seenAt: number): boolean {
        this.version++
        if (event.kind === 'delete') {
            for (const path of [...this.series.keys()]) {
                if (pathUnder(event.path, path)) { this.series.delete(path) }
            }
            return true
        }
        const { path, value, source } = event
        let s = this.series.get(path)
        if (!s) {
            s = { path, metric: metricOf(path), counter: isCounterPath(path), value, previous: value, seenAt, updates: 0, varies: false, values: [], times: [], round: this.roundOf(path, source), source, elsewhere: new Map() }
            this.series.set(path, s)
        }
        s.counter = event.counter ?? s.counter
        const followed = !s.counter || this.follows(s, source)
        const time = Math.floor(event.timestampNs / 1e6)
        const round = followed ? s.round : this.roundOf(path, source)
        if (time > round.newest + ROUND_MS) { round.before = round.newest }
        round.newest = Math.max(round.newest, time)
        round.seenAt = Math.max(round.seenAt, seenAt)
        if (!followed) { return false }
        s.previous = s.updates ? s.value : value
        s.value = value
        s.seenAt = seenAt
        s.updates++
        this.learnName(path, value)
        const number = telemetryNumber(value)
        if (number === null) { return true }
        const last = s.times.length - 1
        if (last >= 0 && time <= s.times[last]) {
            // The same reading through another subscription.
            if (time === s.times[last]) { s.values[last] = number }
            return true
        }
        s.varies ||= s.values.length > 0 && number !== s.values[0]
        if (this.tooEarly(s, number, time)) {
            const gap = time - (s.early?.time ?? s.times[last])
            if (!s.early || gap < MIN_INTERVAL_MS * 0.9 || Math.abs(gap - s.early.gap) > gap / 10) {
                s.early = { value: number, time, gap }
                return true
            }
            // Twice after the same time: the interval is shorter now.
            s.values.push(s.early.value)
            s.times.push(s.early.time)
        }
        s.early = undefined
        if (s.counter && s.times.length === 2 && time - s.times[1] > 2 * (s.times[1] - s.times[0])) {
            // The stream started twice; the first interval was too short to tell a rate.
            s.values.shift()
            s.times.shift()
        }
        if (s.counter && s.values[s.values.length - 1] === 0 && number > 0 && round.before > s.times[s.times.length - 1] + ROUND_MS && round.before < time) {
            // It was 0 all the time until now, so it didn't grow slowly since it was last sent.
            s.values.push(0)
            s.times.push(round.before)
        }
        s.values.push(number)
        s.times.push(time)
        while (s.values.length > MAX_HISTORY) {
            s.values.shift()
            s.times.shift()
        }
        return true
    }

    /**
     * Whether a counter came far sooner than usual. A stream that starts again
     * (another path was added) sends everything at once, but the device may have
     * read the counter only once in the meantime: a rate of so short a time
     * would be 0, or far too high. Streams may start several times in a moment
     * (two dashboards were opened), so the time counts from the last sample
     * that wasn't early.
     */
    private tooEarly (s: Series, value: number, time: number): boolean {
        const { times, values } = s
        const n = times.length
        if (!s.counter || !n || value < values[n - 1]) { return false }
        if (n === 1) { return time - times[0] < MIN_INTERVAL_MS }
        // The middle one of three: one after a pause, or after a start, is not the usual one.
        const intervals = times.slice(-4).map((x, i, all) => x - all[i - 1]).slice(1).sort((a, b) => a - b)
        return time - times[n - 1] < intervals[(intervals.length - 1) >> 1] * 0.75
    }

    /**
     * Whether a counter takes a value that came through `source`. "One counter"
     * and "all counters" both bring it, a moment apart, but the device read it
     * once: as a second reading it would say that nothing was counted since.
     * Another subscription takes over when it brought the counter twice while
     * the followed one was silent: that one was paused, or is slower.
     */
    private follows (s: Series, source?: string): boolean {
        if (source && s.source && source !== s.source) {
            const times = (s.elsewhere.get(source) ?? 0) + 1
            s.elsewhere.set(source, times)
            if (times < 2) { return false }
        }
        if (source && source !== s.source) {
            s.source = source
            s.round = this.roundOf(s.path, source)
        }
        s.elsewhere.clear()
        return true
    }

    private roundOf (path: string, source = ''): Round {
        const container = `${source} ${metricOf(parentPath(path))}`
        let round = this.rounds.get(container)
        if (!round) {
            round = { newest: 0, before: 0, seenAt: 0 }
            this.rounds.set(container, round)
        }
        return round
    }

    /** Whether it is a counter that was sent as 0, not again since, while others of its kind were. */
    private restsAtZero (s: Series): boolean {
        const last = s.values.length - 1
        return s.counter && s.values[last] === 0 && s.round.newest > s.times[last] + ROUND_MS
    }

    /** SNMP sends the name of an interface as a value of its own: "et-0/0/1" for ifIndex 501. */
    learnName (path: string, value: unknown): void {
        const metric = metricOf(path)
        if (!SNMP_NAMES.includes(metric) || typeof value !== 'string' || !value) { return }
        const [key] = pathKeys(path)
        // ifName is the short one; ifDescr serves until it comes.
        if ((metric === SNMP_NAMES[1] || !this.names.has(key.value)) && this.names.get(key.value) !== value) {
            this.names.set(key.value, value)
            this.version++
        }
    }

    /** Once a second. */
    tick (now = Date.now()): void {
        this.now = now
        this.ticks.push(this.received - this.counted)
        this.counted = this.received
        if (this.ticks.length > 10) { this.ticks.shift() }
        const sum = this.ticks.reduce((a, b) => a + b, 0)
        this.receiveRate = sum ? Math.max(1, Math.round(sum / this.ticks.length)) : 0
    }

    // ─── Controls ───────────────────────────────────────────────────

    togglePause (): void {
        this.paused = !this.paused
        if (!this.paused) {
            this.rows = [...this.held, ...this.rows].slice(0, MAX_ROWS)
            this.held = []
            this.pending = 0
        }
    }

    /** Forgets the values that came for `path`, except those that another of the subscribed paths still brings. */
    forget (path: string, subscribed: string[]): void {
        for (const p of [...this.series.keys()]) {
            if (pathUnder(path, p) && !subscribed.some(s => pathUnder(s, p))) { this.series.delete(p) }
        }
        this.version++
    }

    clear (): void {
        this.rows = []
        this.held = []
        this.pending = 0
        this.selectedRow = null
        this.series.clear()
        this.names.clear()
        this.rounds.clear()
        this.metric = null
        this.autoMetric = null
        this.expandedPath = null
        this.version++
    }

    setMode (mode: TelemetryViewMode): void {
        this.mode = mode
        this.selectedRow = null
        this.expandedPath = null
    }

    setScope (path: string | null): void {
        this.scope = path
        this.autoMetric = null
        this.expandedPath = null
    }

    setDisplay (display: TelemetryDisplay): void {
        this.display = display
        this.version++
    }

    get average (): number { return this.averageSec }

    set average (seconds: number) {
        this.averageSec = seconds
        this.version++
    }

    showMore (): void {
        this.pages++
    }

    /** The log as text, newest first, as filtered on screen. */
    exportRows (format: 'jsonl' | 'csv'): { count: number, text: string } {
        const rows = this.matching([...this.held, ...this.rows])
        if (format === 'jsonl') {
            return { count: rows.length, text: rows.map(r => JSON.stringify({ timestamp_ns: r.timestampNs, path: r.path, kind: r.kind, value: jsonValue(r.value) })).join('\n') }
        }
        const cell = (v: string) => `"${v.replace(/"/g, '""')}"`
        return { count: rows.length, text: ['timestamp_iso,path,kind,value', ...rows.map(r => [
            new Date(Math.floor(r.timestampNs / 1e6)).toISOString(), r.path, r.kind, typeof r.value === 'string' ? r.value : JSON.stringify(jsonValue(r.value)),
        ].map(cell).join(','))].join('\n') }
    }

    // ─── Log ────────────────────────────────────────────────────────

    get log (): { rows: StreamRow[], hidden: number } {
        const rows = this.matching(this.rows)
        const shown = rows.slice(0, LOG_PAGE * this.pageCount('wire'))
        return { rows: shown, hidden: rows.length - shown.length }
    }

    private matching (rows: StreamRow[]): StreamRow[] {
        const wanted = this.filter.trim().toLowerCase()
        return wanted ? rows.filter(r => r.path.toLowerCase().includes(wanted) || r.valuePreview.toLowerCase().includes(wanted)) : rows
    }

    /** "Show more" is for the list on screen; another view, filter or metric starts at the top again. */
    private pageCount (...key: unknown[]): number {
        const text = JSON.stringify([...key, this.filter, this.scope])
        if (this.pagesKey !== text) {
            this.pagesKey = text
            this.pages = 1
        }
        return this.pages
    }

    private memo<T> (name: string, key: unknown[], make: () => T): T {
        const text = JSON.stringify([this.version, this.scope, ...key])
        const known = this.memos.get(name)
        if (known?.key === text) { return known.value as T }
        const value = make()
        this.memos.set(name, { key: text, value })
        return value
    }

    private get scoped (): Series[] {
        return this.memo('scoped', [], () => {
            const { scope } = this
            const all = [...this.series.values()]
            return scope ? all.filter(s => pathUnder(scope, s.path)) : all
        })
    }

    // ─── Latest values ──────────────────────────────────────────────

    get latest (): { groups: LatestGroup[], hidden: number, total: number } {
        const room = LATEST_PAGE * this.pageCount('latest')
        return this.memo('latest', [this.filter, this.display, this.now, room, [...this.starred]], () => this.latestRows(room))
    }

    /** The latest values with at most `max` rows, for a report. */
    latestRows (max: number): { groups: LatestGroup[], hidden: number, total: number } {
        const wanted = this.filter.trim().toLowerCase()
        const groups = !wanted ? this.sortedGroups : this.sortedGroups.map(g => ({ ...g, series: g.series.filter(s => {
            const f = formatTelemetryValue(s.value, s.path, this.now)
            return s.path.toLowerCase().includes(wanted) || f.value.toLowerCase().includes(wanted) || (g.label ?? '').toLowerCase().includes(wanted)
        }) })).filter(g => g.series.length)
        const starred = groups.flatMap(g => g.series.filter(s => this.starred.has(s.path)))
        const total = groups.reduce((sum, g) => sum + g.series.length, 0)
        let room = max
        const out: LatestGroup[] = []
        for (const group of [...starred.length ? [{ id: '__starred__', path: '★ Starred', label: null, series: starred }] : [], ...groups]) {
            if (room <= 0) { break }
            const own = group.id === '__starred__'
            const shown = own ? group.series : group.series.slice(0, room)
            if (!own) { room -= shown.length }
            out.push({ id: group.id, path: group.path, label: group.label, rows: shown.map(s => this.latestRow(s, own)) })
        }
        return { groups: out, hidden: Math.max(0, total - max), total }
    }

    private get sortedGroups (): { id: string, path: string, label: string | null, series: Series[] }[] {
        return this.memo('groups', [], () => {
            const groups = new Map<string, { id: string, path: string, label: string | null, series: Series[] }>()
            for (const s of this.scoped) {
                const segments = pathSegments(s.path)
                const parent = tableOf(s.path) ?? parentPath(s.path)
                // SNMP and Prometheus have their keys on the leaf itself.
                const own = pathKeys(segments[segments.length - 1] ?? '')
                const id = own.length ? `${parent} ${own.map(k => `${k.name}=${k.value}`).join(' ')}` : parent
                let group = groups.get(id)
                if (!group) {
                    group = { id, path: parent, label: own.length ? this.keyLabel(own) : lastKeyLabel(parent), series: [] }
                    groups.set(id, group)
                }
                group.series.push(s)
            }
            const out = [...groups.values()]
            for (const g of out) { g.series.sort((a, b) => naturalCompare(leafName(a.path), leafName(b.path))) }
            return out.sort((a, b) => naturalCompare(a.label ?? '', b.label ?? '') || naturalCompare(a.path, b.path))
        })
    }

    /** `et-0/0/1 (ifIndex 513)` when SNMP gave the interface's name, else `ifIndex=513`. */
    private keyLabel (keys: { name: string, value: string }[]): string {
        return keys.map(k => {
            const name = k.name === 'ifIndex' ? this.names.get(k.value) : undefined
            return name ? `${name} (ifIndex ${k.value})` : `${k.name}=${k.value}`
        }).join(' · ')
    }

    /** `et-0/0/1 · in-octets`: a starred value stands without its group's heading. */
    private starredName (path: string): string {
        const own = pathKeys(pathSegments(path).pop() ?? '')
        const of = own.length ? this.keyLabel(own) : lastKeyLabel(path)
        return of ? `${of} · ${shortName(path)}` : shortName(path)
    }

    private latestRow (s: Series, starred: boolean): LatestRow {
        const line = this.lineOf(s, 0)
        return {
            path: s.path,
            name: starred ? this.starredName(s.path) : leafName(s.path),
            value: formatTelemetryValue(s.value, s.path, this.now),
            // A counter's change is its rate.
            delta: line.rate ? this.rateNow(line) : this.deltaOf(s),
            line,
            age: agoLabel(this.now - s.seenAt),
            fresh: this.now - s.seenAt < 5000,
        }
    }

    // ─── Charts ─────────────────────────────────────────────────────

    get metrics (): MetricChoice[] {
        return this.metricStats.map(({ metric, label, count }) => ({ metric, label, count }))
    }

    private get metricStats (): MetricStat[] {
        return this.memo('metrics', [], () => this.statsOf(this.scoped))
    }

    /** The metrics of what the filter leaves. */
    private get matchingStats (): MetricStat[] {
        const wanted = this.filter.trim().toLowerCase()
        return !wanted ? this.metricStats : this.memo('matching', [wanted], () => this.statsOf(this.scoped.filter(s => this.matches(s, wanted))))
    }

    private matches (s: Series, wanted: string, label = this.interfaceName(s.path) ?? ''): boolean {
        return s.path.toLowerCase().includes(wanted) || label.toLowerCase().includes(wanted)
    }

    private statsOf (series: Series[]): MetricStat[] {
        const stats = new Map<string, { count: number, varying: number, clock: boolean }>()
        for (const s of series) {
            if (!s.values.length) { continue }
            const stat = stats.get(s.metric) ?? { count: 0, varying: 0, clock: isTimeValue(s.values[s.values.length - 1], s.path) }
            stat.count++
            if (s.varies) { stat.varying++ }
            stats.set(s.metric, stat)
        }
        const labels = metricLabels([...stats.keys()])
        return [...stats].map(([metric, stat]) => ({ metric, label: labels.get(metric) ?? metric, ...stat }))
            .sort((x, y) => y.count - x.count || naturalCompare(x.label, y.label))
    }

    /** The user's choice while there is data for it, else one that the filter leaves and whose values change; it stays until it stops changing. */
    get currentMetric (): string | null {
        if (this.metric && this.metricStats.some(m => m.metric === this.metric)) { return this.metric }
        const stats = this.matchingStats.length ? this.matchingStats : this.metricStats
        if (stats.some(m => m.metric === this.autoMetric && m.varying && !m.clock)) { return this.autoMetric }
        const telling = (m: string) => /octets$|utilization|\/instant$/i.test(m) ? 1 : 0
        const [best] = [...stats].sort((a, b) => Number(a.clock) - Number(b.clock) || b.varying - a.varying || telling(b.metric) - telling(a.metric))
        this.autoMetric = (best as MetricStat | undefined)?.metric ?? null
        return this.autoMetric
    }

    /** Whether the filter leaves values of other metrics than the chosen one. */
    get filterFitsOthers (): boolean { return this.matchingStats.length > 0 }

    metricLabel (metric: string | null): string {
        return this.metricStats.find(m => m.metric === metric)?.label ?? (metric ? leafName(metric) : '—')
    }

    get cards (): { cards: GraphCard[], hidden: number, total: number } {
        const metric = this.currentMetric
        return this.memo('cards', [metric, this.filter, this.display, this.order, this.windowSec, this.now, this.pageCount('graphical', metric)], () => {
            const series = this.scoped.filter(s => s.metric === metric && s.values.length)
            const labels = this.componentNames(series.map(s => s.path))
            const wanted = this.filter.trim().toLowerCase()
            const all = series.map(s => ({ s, label: labels.get(s.path) ?? s.path }))
                .filter(c => !wanted || this.matches(c.s, wanted, c.label))
                .sort((a, b) => naturalCompare(a.label, b.label))
            if (this.order !== 'name') {
                const from = this.order === 'now' ? -1 : 0
                const top = new Map(all.map(({ s }) => [s, this.lineOf(s, this.windowSec).values.slice(from).reduce((max, v) => Math.max(max, Math.abs(v)), -1)]))
                all.sort((a, b) => top.get(b.s)! - top.get(a.s)!)
            }
            const shown = all.slice(0, CARD_PAGE * this.pages)
            return { cards: shown.map(({ s, label }) => this.card(s, label)), hidden: all.length - shown.length, total: all.length }
        })
    }

    /**
     * Every series, also those without numbers, for a dashboard's tile. At
     * most `max` of them are made: the first by name, or those with the
     * highest or lowest mean in the time shown, that one first.
     */
    allCards (max: number, first: TelemetryPick | null = null): { cards: GraphCard[], total: number, metrics: number } {
        return this.memo('all', [this.display, this.averageSec, this.windowSec, this.now, max, first], () => {
            const series = [...this.series.values()]
            const metrics = new Set(series.map(s => s.metric))
            const labels = this.componentNames(series.map(s => s.path))
            const label = (s: Series) => metrics.size === 1 ? labels.get(s.path) ?? s.path
                : pathKeys(s.path).length ? `${labels.get(s.path)} · ${leafName(s.path)}` : shortName(s.path)
            const all = series.map(s => ({ s, label: label(s) })).sort((a, b) => naturalCompare(a.label, b.label))
            if (first) {
                const sign = first === 'highest' ? -1 : 1
                const means = new Map(all.map(({ s }) => {
                    const { values } = this.lineOf(s, this.windowSec)
                    return [s, values.length ? sign * values.reduce((sum, v) => sum + v, 0) / values.length : Infinity]
                }))
                // Not a difference: two that have nothing to draw are equal, not NaN.
                all.sort((a, b) => Number(means.get(a.s)! > means.get(b.s)!) - Number(means.get(a.s)! < means.get(b.s)!))
            }
            return { cards: all.slice(0, max).map(c => this.card(c.s, c.label)), total: all.length, metrics: metrics.size }
        })
    }

    get paths (): string[] { return [...this.series.keys()] }

    /**
     * The latest number of a path as its chart shows it, but in the unit
     * without a prefix (bps, not Gbps): what a limit is compared with. Null
     * when there is none: a text, or a counter that came once.
     */
    level (path: string): { value: number, text: string } | null {
        const s = this.series.get(path)
        if (!s) { return null }
        const rate = this.display === 'rate' || this.display === 'auto' && s.counter
        const number = !rate ? telemetryNumber(s.value)
            : s.counter && s.values[s.values.length - 1] === 0 ? 0 : this.latestRate(s)
        if (number === null || number === undefined) { return null }
        const base = (rate ? rateScale : valueScale)(path, 0)
        const { value, unit } = formatNumber(number, path, rate)
        return { value: number * base.factor, text: `${value} ${unit}`.trim() }
    }

    private latestRate (s: Series): number | undefined {
        const n = this.averageSec ? s.values.length : 2
        const [rates, ends] = rateSeries(s.values.slice(-n), s.times.slice(-n), this.averageSec)
        // Not an older one after a reset.
        return ends[ends.length - 1] === s.times[s.times.length - 1] ? rates[rates.length - 1] : undefined
    }

    /** Whether the charts on screen are rates. */
    get showsRates (): boolean {
        return this.expandedPath ? !!this.expanded?.line.rate : this.display === 'rate' || this.cards.cards.some(c => c.line.rate)
    }

    /** The card shown large, also when its metric isn't the chosen one any more. */
    get expanded (): GraphCard & { metricLabel: string } | null {
        const s = this.expandedPath ? this.series.get(this.expandedPath) : undefined
        if (!s) { return null }
        const labels = this.componentNames(this.scoped.filter(x => x.metric === s.metric).map(x => x.path))
        return { ...this.card(s, labels.get(s.path) ?? s.path), metricLabel: this.metricLabel(s.metric) }
    }

    private componentNames (paths: string[]): Map<string, string> {
        const labels = componentLabels(paths)
        for (const path of paths) {
            const name = this.interfaceName(path)
            if (name) { labels.set(path, name) }
        }
        return labels
    }

    /** What SNMP calls the interface of a path that only has its index. */
    private interfaceName (path: string): string | undefined {
        if (!this.names.size) { return undefined }
        const keys = pathKeys(path)
        return keys.length === 1 && keys[0].name === 'ifIndex' ? this.names.get(keys[0].value) : undefined
    }

    private card (s: Series, label: string): GraphCard {
        const line = this.lineOf(s, this.windowSec)
        const n = line.values.length
        const last = n ? line.values[n - 1] : null
        const span = n > 1 ? line.times[n - 1] - line.times[0] : 0
        const formatted = formatTelemetryValue(s.value, s.path, this.now)
        const zero = s.counter && s.values[s.values.length - 1] === 0
        const rests = line.rate && this.restsAtZero(s)
        return {
            path: s.path,
            label,
            value: !line.rate ? formatted : last !== null || zero ? line.format(last ?? 0) : { value: '—', unit: line.scale.unit },
            delta: line.rate ? this.changeOf(line, s.path) : this.deltaOf(s),
            line,
            note: rests ? `stays at 0 · ${agoLabel(s.round.newest - s.times[0])}`
                : n > 1 ? `${n} ${line.rate ? 'rates' : 'samples'} · ${agoLabel(span)}`
                    : s.values.length < 2 ? zero && this.now - s.seenAt > 30_000 ? 'sent once, as 0' : 'draws on the next sample'
                        : n ? '1 sample in this window' : 'nothing in this window',
        }
    }

    /** What to draw for a series: its values, or its rates for a counter. */
    private lineOf (s: Series, windowSec: number): TelemetryLine {
        const rate = this.display === 'rate' || this.display === 'auto' && s.counter
        const key = `${s.updates} ${rate} ${this.averageSec} ${windowSec ? `${windowSec} ${this.now}` : ''} ${rate && this.restsAtZero(s) ? s.round.newest : ''}`
        if (s.drawn?.key !== key) { s.drawn = { key, line: this.makeLine(s, rate, windowSec) } }
        return s.drawn.line
    }

    private makeLine (s: Series, rate: boolean, windowSec: number): TelemetryLine {
        const rests = rate && this.restsAtZero(s)
        let { values, times } = s
        const { seenAt } = rests ? s.round : s
        if (rests) {
            values = [...values, 0]
            times = [...times, s.round.newest]
        }
        // Counted back from now on the device's own clock.
        const from = windowSec && times.length ? times[times.length - 1] + (this.now - seenAt) - windowSec * 1000 : 0
        if (windowSec && times.length) {
            let first = times.length
            while (first > 0 && times[first - 1] >= from) { first-- }
            // A rate needs the sample before the window's first one, an average those of its time.
            if (rate && first > 0 && first < times.length) {
                first--
                while (first > 0 && times[first] > from - this.averageSec * 1000) { first-- }
            }
            values = values.slice(first)
            times = times.slice(first)
        }
        if (rate) {
            const [start] = times
            ;[values, times] = rateSeries(values, times, this.averageSec)
            const shown = times.findIndex(t => t >= from)
            if (shown > 0) { [values, times] = [values.slice(shown), times.slice(shown)] }
            if (rests && values.length === 1) {
                // A line, not a dot: a counter at 0 hasn't counted before either.
                values.unshift(0)
                times.unshift(Math.max(start, from))
            }
        } else if (!windowSec) { [values, times] = [[...values], [...times]] }
        const top = values.reduce((max, v) => Math.max(max, Math.abs(v)), 0)
        return { values, times, rate, scale: rate ? rateScale(s.path, top) : valueScale(s.path, top), format: n => formatNumber(n, s.path, rate) }
    }

    private rateNow (line: TelemetryLine): TelemetryDelta {
        const last = line.values.length ? line.values[line.values.length - 1] : 0
        const { value, unit } = line.format(last)
        return last > 0 ? { kind: 'up', label: `${value} ${unit}` } : { kind: 'same', label: '·' }
    }

    /** How a rate changed, in a unit that fits the change: "▲ 626 B/s" at 1.25 MB/s. */
    private changeOf (line: TelemetryLine, path: string): TelemetryDelta {
        const n = line.values.length
        if (n < 2) { return { kind: 'same', label: '·' } }
        const change = line.values[n - 1] - line.values[n - 2]
        // Dividing by the seconds leaves a remainder in steady traffic too: 1e-9 bps.
        const same = Math.abs(change) <= Math.abs(line.values[n - 1]) * 1e-6
        return this.arrow(same ? 0 : change, rateScale(path, Math.abs(change)))
    }

    private deltaOf (s: Series): TelemetryDelta {
        const a = telemetryNumber(s.value)
        const b = telemetryNumber(s.previous)
        const { unit } = formatTelemetryValue(s.value, s.path, this.now)
        if (a === null || b === null || unit === 'ago' || unit === 'UTC') {
            return s.value === s.previous || JSON.stringify(s.value) === JSON.stringify(s.previous) ? { kind: 'same', label: '·' } : { kind: 'changed', label: '≠' }
        }
        const time = durationChange(Math.abs(a - b), a, s.path)
        if (time !== null && a !== b) { return a > b ? { kind: 'up', label: `▲ ${time}` } : { kind: 'down', label: `▼ ${time}` } }
        if (unit.startsWith('(')) { return a === b ? { kind: 'same', label: '·' } : { kind: 'changed', label: '≠' } }
        const scale = valueScale(s.path, Math.abs(a - b))
        // 14 → 13 GiB is a change of "1 GiB"; a unit that only fits the value (%) stays.
        return this.arrow(a - b, { ...scale, unit: scale.unit || unit })
    }

    private arrow (change: number, scale: ValueScale): TelemetryDelta {
        if (!change) { return { kind: 'same', label: '·' } }
        const text = `${scale.text(Math.abs(change))} ${scale.unit}`.trim()
        return change > 0 ? { kind: 'up', label: `▲ ${text}` } : { kind: 'down', label: `▼ ${text}` }
    }
}
