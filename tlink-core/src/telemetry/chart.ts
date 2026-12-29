import { TelemetryLine } from './views'
import { ValueScale } from './values'

/** A position in percent of the plot: x from the left, y from the top. */
export interface ChartTick {
    at: number
    label: string
}

export interface ChartShape {
    /** SVG paths in a 100 × 100 box. */
    line: string
    area: string
    /** The last point, in percent. */
    end: { x: number, y: number } | null
}

export interface ChartGeometry {
    shapes: ChartShape[]
    yTicks: ChartTick[]
    xTicks: ChartTick[]
    from: number
    to: number
    low: number
    high: number
}

/** A step of 1, 2 or 5 × 10ⁿ that gives about `count` steps. */
function niceStep (span: number, count: number): number {
    const raw = span / count
    const power = 10 ** Math.floor(Math.log10(raw))
    const lead = raw / power
    return (lead <= 1 ? 1 : lead <= 2 ? 2 : lead <= 5 ? 5 : 10) * power
}

/** The axis for these values, in the unit shown: round ends, and ticks on round numbers. */
function valueAxis ([low, high]: [number, number], { scale, rate, whole }: { scale: ValueScale, rate: boolean, whole: boolean }, count: number): { low: number, high: number, ticks: number[] } {
    let a = low * scale.factor
    let b = high * scale.factor
    // Traffic is judged by its size, so its axis starts at 0; a temperature by its changes.
    if (rate && a > 0) { a = 0 }
    if (a === b) {
        const room = Math.max(Math.abs(a) * 0.1, whole || !a ? 1 : 0)
        b += room
        a = a === 0 || rate ? Math.min(0, a) : a - room
    }
    // There is no half a BGP session.
    const step = Math.max(niceStep(b - a, count), whole ? 1 : 0)
    const first = Math.floor(a / step + 1e-9)
    const last = Math.ceil(b / step - 1e-9)
    const ticks: number[] = []
    for (let i = first; i <= last; i++) { ticks.push(i * step / scale.factor) }
    return { low: first * step / scale.factor, high: last * step / scale.factor, ticks }
}

/** Round numbers in the axis's unit, with as many digits as it takes to tell them apart: 14.81 and 14.82 GiB. */
function valueLabels (ticks: number[], scale: ValueScale): string[] {
    const labels = ticks.map(scale.text)
    if (new Set(labels).size === labels.length || labels.some(l => !/^-?[\d.,]+$/.test(l))) { return labels }
    const step = Math.abs(ticks[1] - ticks[0]) * scale.factor
    const digits = Math.min(12, Math.max(0, -Math.floor(Math.log10(step) + 1e-9)))
    return ticks.map(v => (v * scale.factor).toFixed(digits))
}

const TIME_STEPS = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 14_400, 21_600, 43_200, 86_400, 172_800, 604_800]

/** 14:05:30, or 14:05 when seconds don't matter, or 28 Dec 14:00 over days. */
export function clockLabel (ms: number, stepSec: number): string {
    const d = new Date(ms)
    const two = (n: number) => String(n).padStart(2, '0')
    const time = `${two(d.getHours())}:${two(d.getMinutes())}`
    return stepSec < 60 ? `${time}:${two(d.getSeconds())}`
        : stepSec < 43_200 ? time
            : `${d.getDate()} ${d.toLocaleString('en-US', { month: 'short' })} ${time}`
}

function timeTicks (from: number, to: number, count: number): ChartTick[] {
    const span = (to - from) / 1000
    if (span <= 0) { return [] }
    const step = TIME_STEPS.find(s => span / s <= count) ?? Math.ceil(span / count / 604_800) * 604_800
    // Round local times, also in zones that are half an hour off.
    const zone = new Date(from).getTimezoneOffset() * 60_000
    const ticks: ChartTick[] = []
    for (let t = Math.ceil((from - zone) / 1000 / step) * step * 1000 + zone; t <= to; t += step * 1000) {
        ticks.push({ at: (t - from) / (to - from) * 100, label: clockLabel(t, step) })
    }
    return ticks
}

/**
 * Lays lines out over one time axis and one value axis (that of the first
 * line). A hole in the samples of more than `gapMs` isn't bridged: nothing is known there.
 */
export function chartGeometry (lines: Pick<TelemetryLine, 'times' | 'values' | 'rate' | 'scale'>[], yCount = 4, xCount = 6): ChartGeometry | null {
    let from = Infinity
    let to = -Infinity
    let low = Infinity
    let high = -Infinity
    for (const { times, values } of lines) {
        for (let i = 0; i < values.length; i++) {
            from = Math.min(from, times[i])
            to = Math.max(to, times[i])
            low = Math.min(low, values[i])
            high = Math.max(high, values[i])
        }
    }
    const first = lines.find(l => l.values.length)
    if (!first) { return null }
    const whole = lines.every(l => !l.rate && l.values.every(v => Number.isInteger(v * first.scale.factor)))
    const axis = valueAxis([low, high], { ...first, whole }, yCount)
    const x = (t: number) => to === from ? 100 : (t - from) / (to - from) * 100
    const y = (v: number) => 100 - (v - axis.low) / (axis.high - axis.low) * 100
    const n = (v: number) => String(Math.round(v * 100) / 100)
    const shapes = lines.map(({ times, values }): ChartShape => {
        const last = values.length - 1
        if (last < 0) { return { line: '', area: '', end: null } }
        const gaps = times.slice(1).map((t, i) => t - times[i])
        const usual = [...gaps].sort((a, b) => a - b)[Math.floor(gaps.length / 2)] ?? 0
        const parts: string[][] = [[]]
        for (let i = 0; i <= last; i++) {
            if (i && gaps[i - 1] > usual * 4) { parts.push([]) }
            parts[parts.length - 1].push(`${n(x(times[i]))},${n(y(values[i]))}`)
        }
        const drawn = parts.filter(p => p.length > 1)
        return {
            line: drawn.map(p => 'M' + p.join('L')).join(''),
            area: drawn.map(p => `M${p[0].split(',')[0]},100L${p.join('L')}L${p[p.length - 1].split(',')[0]},100Z`).join(''),
            end: { x: x(times[last]), y: y(values[last]) },
        }
    })
    const labels = valueLabels(axis.ticks, first.scale)
    return {
        shapes, from, to, low: axis.low, high: axis.high,
        yTicks: axis.ticks.map((v, i) => ({ at: y(v), label: labels[i] })),
        xTicks: timeTicks(from, to, xCount),
    }
}

/** The index of the sample nearest to a time. `times` ascend. */
export function nearestSample (times: number[], time: number): number {
    let low = 0
    let high = times.length - 1
    while (low < high) {
        const mid = (low + high) >> 1
        if (times[mid] < time) { low = mid + 1 } else { high = mid }
    }
    return low > 0 && time - times[low - 1] <= times[low] - time ? low - 1 : low
}
