import { chartGeometry, nearestSample } from '../src/telemetry/chart'
import { formatNumber, rateScale, valueScale } from '../src/telemetry/values'

const T0 = 1_800_000_000_000
const line = (values: number[], stepSec = 10, path = '/a/in-octets', rate = true) => ({
    values, rate, times: values.map((_, i) => T0 + i * stepSec * 1000), scale: (rate ? rateScale : valueScale)(path, Math.max(...values, 0)), format: (n: number) => formatNumber(n, path, rate),
})

test('traffic starts at 0 and has round numbers in the unit shown', () => {
    // 5 MB/s are 40 Mbps.
    const g = chartGeometry([line([4_900_000, 5_000_000, 5_100_000])])!
    expect(g.low).toBe(0)
    expect(g.yTicks.map(t => t.label)).toEqual(['0', '20.0', '40.0', '60.0'])
    expect(g.yTicks[0].at).toBe(100)
    expect(g.yTicks[3].at).toBeCloseTo(0)
})

test('memory ticks are round in GiB', () => {
    const g = chartGeometry([line([13.2 * 2 ** 30, 13.9 * 2 ** 30], 10, '/system/memory/state/used', false)])!
    expect(g.yTicks.map(t => t.label)).toEqual(['13.2', '13.4', '13.6', '13.8', '14.0'])
})

test('neighbouring ticks never read the same', () => {
    const labels = chartGeometry([line([14.812 * 2 ** 30, 14.826 * 2 ** 30], 10, '/system/memory/state/used', false)])!.yTicks.map(t => t.label)
    expect(new Set(labels).size).toBe(labels.length)
    expect(labels).toEqual(['14.810', '14.815', '14.820', '14.825', '14.830'])
})

test('the axis of points in time shows times, that of a duration its unit', () => {
    const at = (s: number) => (T0 + s * 1000) * 1e6
    const clock = chartGeometry([line([at(0), at(60)], 10, '/components/component[name=FPC0]/state/temperature/max-time', false)])!
    expect(clock.yTicks.every(t => /^\S.*:\d\d$/.test(t.label))).toBe(true)
    const uptime = line([864_000, 864_600], 10, '/telegraf/system/uptime', false)
    expect([uptime.scale.unit, uptime.scale.text(864_000)]).toEqual(['d', '10'])
})

test('what is counted has whole numbers', () => {
    const ticks = (values: number[], path = '/x/prefixes/received') => chartGeometry([line(values, 10, path, false)])!.yTicks.map(t => t.label)
    expect(ticks([2, 2])).toEqual(['1', '2', '3'])
    expect(ticks([1, 2])).toEqual(['1', '2'])
    expect(ticks([0, 0])).toEqual(['0', '1'])
    expect(ticks([0, 40])).toEqual(['0', '10', '20', '30', '40'])
    expect(ticks([-1.5, -1.2], '/x/optical-channel/input-power/instant')).toEqual(['-1.5', '-1.4', '-1.3', '-1.2'])
})

test('a steady value is a flat line inside the plot', () => {
    const { shapes, high, low } = chartGeometry([line([41, 41, 41], 10, '/x/temperature/instant', false)])!
    expect(low).toBeLessThan(41)
    expect(high).toBeGreaterThan(41)
    expect(new Set(shapes[0].line.slice(1).split('L').map(p => p.split(',')[1])).size).toBe(1)
    expect(chartGeometry([line([0, 0])])!.shapes[0].end!.y).toBe(100)
})

test('points stand where their time is, and a hole stays a hole', () => {
    const l = { ...line([1, 1, 1, 1, 1, 1]), times: [0, 10, 20, 30, 90, 100].map(s => T0 + s * 1000) }
    const { shapes } = chartGeometry([l])!
    expect(shapes[0].line.match(/M/g)).toHaveLength(2)
    expect(shapes[0].line).toContain('M90,')
})

test('several lines share both axes', () => {
    const g = chartGeometry([line([10, 20]), line([1000, 2000], 20), line([])])!
    expect(g.to).toBe(T0 + 20_000)
    expect(g.shapes[0].end!.x).toBe(50)
    expect(g.shapes[2]).toEqual({ line: '', area: '', end: null })
})

test('time ticks are round and few', () => {
    const { xTicks } = chartGeometry([line(Array(361).fill(1))])!
    expect(xTicks.length).toBeLessThanOrEqual(7)
    expect(xTicks.every(t => /^\d\d:[0-5]0$/.test(t.label))).toBe(true)
    expect(chartGeometry([line([])])).toBeNull()
    expect(chartGeometry([line([5])])!.shapes[0].line).toBe('')
})

test('nearest sample', () => {
    expect([0, 14, 16, 99].map(t => nearestSample([10, 20, 30], t))).toEqual([0, 0, 1, 2])
    expect(nearestSample([10], 5)).toBe(0)
})
