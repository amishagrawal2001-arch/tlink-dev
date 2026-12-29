import { clockLabel } from './chart'
import { leafName, metricOf } from './paths'

/**
 * What telemetry values mean and how to show them. Neither gNMI nor SNMP
 * nor Prometheus says which unit a value has, so it is read from the names
 * their models use.
 */

/** A value to show, its unit apart so that it can be styled. */
export interface FormattedValue {
    value: string
    unit: string
}

/** One unit for a whole axis: `text(n)` is n in that unit, `n * factor` the same as a number. */
export interface ValueScale {
    unit: string
    factor: number
    text: (n: number) => string
}

/** The number in a sample, or null. 64-bit counters may come as text (JSON_IETF, RFC 7951). */
export function telemetryNumber (value: unknown): number | null {
    if (typeof value === 'number') {
        return Number.isFinite(value) ? value : null
    }
    if (typeof value === 'string' && /^-?(0|[1-9]\d*)(\.\d+)?$/.test(value)) {
        return Number(value)
    }
    return null
}

/** SNMP's columns of type Counter that are worth a rate. */
const SNMP_COUNTER = /^(if(HC)?(In|Out)(Octets|\w*Pkts|Errors|Discards|UnknownProtos)|(ip|tcp|udp|icmp|snmp|dot3|ether)\w*(Octets|Pkts|Datagrams|Segs|Errors|Msgs|Requests|Discards|InDelivers))$/

/** Whether a path is a counter: it only grows, so its rate is what matters. */
export function isCounterPath (path: string): boolean {
    const leaf = leafName(path)
    const lower = leaf.toLowerCase()
    return metricOf(path).toLowerCase().includes('/counters/') ||
        SNMP_COUNTER.test(leaf) ||
        // Prometheus: a counter's name ends in _total.
        lower.endsWith('_total') ||
        // Telegraf's network and disk counters.
        /(^|_)((bytes|packets)_(recv|sent)|(err|drop)_(in|out)|(read|write)_bytes)$/.test(lower) ||
        /(^|-)(octets|pkts|packets|frames|errors|discards|count)$/.test(lower)
}

/** What a rate can be the average of. */
export const RATE_AVERAGES: { sec: number, label: string }[] = [
    { sec: 0, label: 'Each sample' }, { sec: 30, label: '30 seconds' }, { sec: 60, label: '1 minute' }, { sec: 300, label: '5 minutes' },
]

/**
 * Per-second rates between consecutive samples. Each belongs to the end of
 * its interval. A counter that went down was reset: that interval is left out.
 *
 * With `averageSec`, each is the average of the intervals of that time. A
 * device that refreshes its counters every 2.05 s has counted five times in
 * one sample of 10 s and four times in another: steady traffic then seems to
 * drop by a fifth now and then.
 */
export function rateSeries (values: number[], times: number[], averageSec = 0): [number[], number[]] {
    const intervals: { change: number, ms: number, end: number }[] = []
    for (let i = 1; i < values.length; i++) {
        const ms = times[i] - times[i - 1]
        const change = values[i] - values[i - 1]
        if (ms > 0 && change >= 0) { intervals.push({ change, ms, end: times[i] }) }
    }
    let first = 0
    let sum = 0
    let ms = 0
    const rates = intervals.map((x, i) => {
        sum += x.change
        ms += x.ms
        // By the middle of an interval, so that one that is a little early or late doesn't matter.
        while (first < i && intervals[first].end - intervals[first].ms / 2 <= x.end - averageSec * 1000) {
            sum -= intervals[first].change
            ms -= intervals[first].ms
            first++
        }
        return sum / ms * 1000
    })
    return [rates, intervals.map(x => x.end)]
}

function digits (n: number): number {
    const abs = Math.abs(n)
    return abs >= 100 ? 0 : abs >= 10 ? 1 : 2
}

/** Few digits, but enough for a small value too: 0.0042, not 0. */
export function plainNumber (n: number): string {
    if (Number.isInteger(n)) { return String(n) }
    return Math.abs(n) >= 1 ? String(Number(n.toFixed(3))) : String(Number(n.toPrecision(3)))
}

function scaled (units: string[], max: number, { factor = 1, step = 1000 } = {}): ValueScale {
    let divisor = 1
    let unit = 0
    while (Math.abs(max) * factor / divisor >= step && unit < units.length - 1) {
        divisor *= step
        unit++
    }
    return { unit: units[unit], factor: factor / divisor, text: n => {
        const v = n * factor / divisor
        return v === 0 ? '0' : Math.abs(v) < 0.01 ? plainNumber(v) : v.toFixed(unit || !Number.isInteger(v) ? digits(v) : 0)
    } }
}

const grouped = (n: number) => Math.abs(n) >= 1000 ? Math.round(n).toLocaleString('en-US') : n === 0 ? '0' : Math.abs(n) >= 1 ? n.toFixed(1) : plainNumber(Number(n.toPrecision(2)))

/** How to show rates of this path up to `max`. Interface octets are in bits per second, as in "show interfaces". */
export function rateScale (path: string, max: number): ValueScale {
    const leaf = leafName(path)
    // `in-frames-65-127-octets` counts the frames of that size, `in-8021q-frames` the tagged ones.
    if (/(^|-)frames(-|$)/i.test(leaf)) {
        return { unit: 'fps', factor: 1, text: grouped }
    }
    if (/octets$/i.test(leaf)) {
        return scaled(['bps', 'Kbps', 'Mbps', 'Gbps', 'Tbps'], max, { factor: 8 })
    }
    if (/bytes(_(total|recv|sent))?$/i.test(leaf)) {
        return scaled(['B/s', 'kB/s', 'MB/s', 'GB/s', 'TB/s'], max)
    }
    if (/(pkts|packets)(_(total|recv|sent))?$/i.test(leaf)) {
        return { unit: 'pps', factor: 1, text: grouped }
    }
    return { unit: '/s', factor: 1, text: grouped }
}

/** What the hardware of a switch is measured in, by the end of the path (without its keys). */
const HARDWARE_UNITS: [RegExp, string][] = [
    [/\/(physical-channels?|optical|transceiver)\/.*(input|output)-power(\/|$)/, 'dBm'],
    [/laser-bias-current(\/|$)/, 'mA'],
    // Nokia has the speed in percent, and the RPM beside it.
    [/\/fan-tray\/.*speed$/, '%'],
    [/\/fan\/(.*\/)?speed$|\/(speed-)?rpm$/, 'RPM'],
    [/\/state\/(used|allocated)-power$|\/power-supply\/.*(output-power|\/power|capacity)$/, 'W'],
    [/\/power-supply\/.*[-/]voltage$/, 'V'],
    [/\/power-supply\/.*[-/]current$/, 'A'],
]

const MEMORY = /(^|[/_-])(mem|memory|storage|filesystem|disk|swap|buffers?|partition)/i
const MEMORY_LEAF = /(^|[_-])(used|free|available|physical|reserved|capacity|size|total|active|buffered|cached|committed|utilized)$/

/** A point in time, in nanoseconds since 1970: `max-time` of a temperature is one, not a temperature. */
function isTimestamp (n: number, leaf: string): boolean {
    return n > 1e15 && (/([-_]time|timestamp|^time|^when)$/.test(leaf) || leaf.startsWith('last-') || leaf.includes('timestamp'))
}

/** Durations by name: how many of its units make a second. */
function perSecond (leaf: string, n: number): number | null {
    if (leaf === 'sysuptime' || leaf === 'hrsystemuptime' || leaf === 'iflastchange') { return 100 }
    if (/^(uptime|up-time|age|elapsed)$/.test(leaf)) {
        // Nanoseconds in OpenConfig, seconds elsewhere (Telegraf). 1e11 is 100 s or 3,000 years.
        return n > 1e11 ? 1e9 : 1
    }
    return /(^|-)(interval|duration|timeout)$/.test(leaf) && n > 1e7 ? 1e9 : null
}

/** Whether a value is a point in time or a duration. Those often grow by themselves, which says nothing. */
export function isTimeValue (n: number, path: string): boolean {
    const leaf = leafName(path).toLowerCase()
    return isTimestamp(n, leaf) || perSecond(leaf, n) !== null
}

const DURATIONS: [string, number][] = [['d', 86_400], ['h', 3600], ['min', 60], ['s', 1]]

/** How to show values of this path up to `max`. */
export function valueScale (path: string, max: number): ValueScale {
    const metric = metricOf(path).toLowerCase()
    const leaf = leafName(path).toLowerCase()
    if (isTimestamp(max, leaf)) {
        return { unit: '', factor: 1, text: n => `${clockLabel(n / 1e6, 86_400)}:${String(new Date(n / 1e6).getSeconds()).padStart(2, '0')}` }
    }
    const units = max > 0 ? perSecond(leaf, max) : null
    if (units !== null) {
        const [unit, seconds] = DURATIONS.find(([, s]) => max / units >= 2 * s) ?? ['s', 1]
        return { unit, factor: 1 / units / seconds, text: n => plainNumber(n / units / seconds) }
    }
    if (Math.abs(max) >= 1024 && (/[_-]bytes$/.test(leaf) || leaf === 'bytes' || MEMORY.test(metric) && MEMORY_LEAF.test(leaf))) {
        return scaled(['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB'], max, { step: 1024 })
    }
    if (leaf === 'ifspeed' || leaf === 'ifhighspeed' || leaf === 'high-speed') {
        return scaled(['bps', 'Kbps', 'Mbps', 'Gbps', 'Tbps'], max, { factor: leaf === 'ifspeed' ? 1 : 1e6 })
    }
    if (metric.includes('temperature')) {
        return { unit: '°C', factor: 1, text: plainNumber }
    }
    const hardware = HARDWARE_UNITS.find(([pattern]) => pattern.test(metric))
    if (hardware) { return { unit: hardware[1], factor: 1, text: plainNumber } }
    const statistic = /^(instant|avg|min|max)$/.test(leaf)
    if (max >= 0 && max <= 100 && (
        /(^|[_-])(utilization|percent|usage)$/.test(leaf) || leaf.startsWith('percent-') ||
        statistic && /utilization|\/cpu\//.test(metric))) {
        return { unit: '%', factor: 1, text: plainNumber }
    }
    return { unit: '', factor: 1, text: isCounterPath(path) ? n => Math.abs(n) >= 1000 ? n.toLocaleString('en-US') : plainNumber(n) : plainNumber }
}

/** One number of a line in the unit that fits it: "142 bps", also where the axis is in Gbps. */
export function formatNumber (n: number, path: string, rate: boolean): FormattedValue {
    const scale = (rate ? rateScale : valueScale)(path, Math.abs(n))
    return { value: scale.text(n), unit: scale.unit }
}

function age (ms: number): string {
    const s = Math.max(0, Math.round(ms / 1000))
    if (s < 60) { return `${s}s` }
    if (s < 3600) { return `${Math.round(s / 60)}m` }
    return s < 86_400 ? `${Math.round(s / 3600)}h` : `${Math.round(s / 86_400)}d`
}

function duration (seconds: number): string {
    if (seconds < 1) { return `${plainNumber(Math.round(seconds * 1e6) / 1000)}ms` }
    return seconds < 10 ? `${plainNumber(seconds)}s` : age(seconds * 1000)
}

/** How much a duration grew ("2s"), or null when the value isn't one. */
export function durationChange (change: number, value: number, path: string): string | null {
    const units = perSecond(leafName(path).toLowerCase(), value)
    return units === null ? null : duration(change / units)
}

/** IF-MIB's numbers for the state of an interface. */
const IF_STATUS = ['up', 'down', 'testing', 'unknown', 'dormant', 'not present', 'lower layer down']

/** A sample's value as shown in tables and tiles. `now` (ms) is for "34s ago". */
export function formatTelemetryValue (value: unknown, path: string, now = Date.now()): FormattedValue {
    if (value === null || value === undefined) { return { value: '—', unit: '' } }
    if (typeof value === 'number' && !Number.isFinite(value)) { return { value: String(value), unit: '' } }
    const n = telemetryNumber(value)
    if (n === null) {
        return { value: typeof value === 'object' ? JSON.stringify(value) : String(value), unit: '' }
    }
    const leaf = leafName(path).toLowerCase()
    if (isTimestamp(n, leaf)) {
        const ms = n / 1e6
        return Math.abs(now - ms) < 86_400_000
            ? { value: age(now - ms), unit: 'ago' }
            : { value: new Date(ms).toISOString().slice(0, 19).replace('T', ' '), unit: 'UTC' }
    }
    if (/^if(oper|admin)status$/.test(leaf) && IF_STATUS[n - 1]) { return { value: IF_STATUS[n - 1], unit: `(${n})` } }
    const units = perSecond(leaf, n)
    if (units !== null) { return { value: duration(n / units), unit: '' } }
    const scale = valueScale(path, n)
    return { value: scale.text(n), unit: scale.unit }
}
