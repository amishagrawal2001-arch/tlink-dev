import { TelemetryViews } from 'tlink-core'
import { DashboardTile } from '../src/api'
import { thresholdText, tileData, tileTitle } from '../src/util/tileData'
import { TileRuntime } from '../src/util/tileStreams'
import { amountText, evaluateThreshold, parseAmount } from '../src/util/threshold'

const START = 1_700_000_000_000
const tile = (extra: Partial<DashboardTile> = {}): DashboardTile => ({
    id: 't1', type: 'chart', source: { kind: 'gnmi', profileId: 'p1' }, path: '/interfaces/interface/state/oper-status', ...extra,
})
const runtime = (t: DashboardTile): TileRuntime => ({ tile: t, views: new TelemetryViews(false), startedAt: START, lastAt: null, error: null, ended: false, alerts: new Map(), lines: [] })
const add = (r: TileRuntime, path: string, value: unknown, at = START) => {
    r.views.add({ path, value, kind: 'update', timestampNs: at * 1e6 })
    r.lastAt = at
}

describe('a tile', () => {
    test('says so when nothing comes for its path', () => {
        const t = tile()
        const r = runtime(t)
        expect(tileData(t, r, START + 5000).message).toBe('Waiting for the first value…')
        expect(tileData(t, r, START + 60_000).message).toMatch(/^Nothing has come for this path yet/)
        r.error = 'connection refused'
        expect(tileData(t, r, START + 60_000)).toMatchObject({ message: '', problem: 'connection refused' })
    })

    test('grows old three samples after its last value', () => {
        const t = tile({ path: '/cpu' })
        const r = runtime(t)
        add(r, '/cpu', 5)
        expect(tileData(t, r, START + 1000)).toMatchObject({ stale: false, age: '' })
        expect(tileData(t, r, START + 39_000).stale).toBe(false)
        expect(tileData(t, r, START + 41_000).stale).toBe(true)
        expect(tileData({ ...t, source: { ...t.source, sampleIntervalSec: 60 } }, r, START + 41_000).stale).toBe(false)
        r.ended = true
        expect(tileData(t, r, START + 1000).stale).toBe(true)
    })

    test('with a few series of one metric has one chart, in one unit', () => {
        const t = tile({ path: '/interfaces/interface/state/counters/in-octets' })
        const r = runtime(t)
        for (const [name, step] of [['et-0/0/10', 1e9], ['et-0/0/2', 1e6]] as const) {
            for (let i = 0; i < 3; i++) { add(r, `/interfaces/interface[name=${name}]/state/counters/in-octets`, i * step, START + i * 1000) }
        }
        const { series, choices, card } = tileData(t, r, START + 3000)
        expect(card).toBeNull()
        expect(choices).toEqual([])
        expect(series.map(s => s.label)).toEqual(['et-0/0/2', 'et-0/0/10'])
        expect(series.map(s => s.line.scale.unit)).toEqual(['Gbps', 'Gbps'])
    })

    test('with many series, several metrics or a value tile lets the user choose', () => {
        const t = tile({ path: '/interfaces/interface/state/counters' })
        const r = runtime(t)
        for (let i = 0; i < 300; i++) { add(r, `/interfaces/interface[name=et-0/0/${i}]/state/counters/in-errors`, i) }
        const { series, choices, total } = tileData(t, r, START)
        expect(series).toEqual([])
        expect(total).toBe(300)
        expect(choices).toHaveLength(200)
        expect(choices[2]).toMatchObject({ label: 'et-0/0/2', path: '/interfaces/interface[name=et-0/0/2]/state/counters/in-errors' })

        const few = runtime(t)
        add(few, '/interfaces/interface[name=et-0/0/1]/state/counters/in-errors', 1)
        add(few, '/interfaces/interface[name=et-0/0/1]/state/counters/out-errors', 1)
        expect(tileData(t, few, START).choices.map(c => c.label)).toEqual(['et-0/0/1 · in-errors', 'et-0/0/1 · out-errors'])
    })

    test('is named after its path until it has a title', () => {
        expect(tileTitle({ path: '/interfaces/interface[name=et-0/0/1]/state/counters/in-octets' })).toBe('et-0/0/1 · in-octets')
        expect(tileTitle({ path: '/interfaces/interface[name=*]/state/counters/in-octets' })).toBe('in-octets')
        expect(tileTitle({ path: '/cpu', title: 'CPU' })).toBe('CPU')
    })

    test('a name that says little gets what it is of', () => {
        expect(tileTitle({ path: '/system/memory/state/used' })).toBe('memory used')
        expect(tileTitle({ path: '/components/component[name=FPC0]/state/temperature/instant' })).toBe('FPC0 · temperature instant')
        expect(tileTitle({ path: '/components/component[name=RE0]/cpu/utilization/state/avg' })).toBe('RE0 · utilization avg')
        expect(tileTitle({ path: '/components/component[name=FPC0]/state/used' })).toBe('FPC0 · used')
        expect(tileTitle({ path: '/interfaces/interface[name=et-0/0/1]/state/oper-status' })).toBe('et-0/0/1 · oper-status')
    })
})

describe('limits', () => {
    test('are typed as on a switch', () => {
        const cases: [string, number | null][] = [
            ['8G', 8e9], ['1.5M', 1.5e6], ['80', 80], ['80 %', 80], ['10 Gbps', 1e10], ['200k', 2e5], ['200K', 2e5], ['-3', -3], ['1e9', 1e9], ['2Gi', 2 * 1024 ** 3], ['1,000', 1000],
            ['', null], ['fast', null], ['8 G G', null], ['8m', null],
        ]
        for (const [text, n] of cases) { expect([text, parseAmount(text)]).toEqual([text, n]) }
    })

    test('are read at once, however long the text is', () => {
        const start = Date.now()
        for (const text of [`0${' '.repeat(200_000)}x`, `${'0'.repeat(200_000)}\nx`, `0${'\t'.repeat(200_000)}k${' '.repeat(200_000)}x`]) { expect(parseAmount(text)).toBeNull() }
        expect(Date.now() - start).toBeLessThan(500)
    })

    test('are shown short only where that is the same number', () => {
        const cases: [number, string][] = [[8e9, '8G'], [1.5e6, '1.5M'], [80, '80'], [1500, '1500'], [12345678, '12345678'], [-2e6, '-2M'], [NaN, '']]
        for (const [n, text] of cases) { expect(amountText(n)).toBe(text) }
        for (const [n] of cases.slice(0, -1)) { expect(parseAmount(amountText(n))).toBe(n) }
        expect(thresholdText({ op: '>=', value: 4e10 })).toBe('>= 40G')
    })

    test('without a number never alert', () => {
        expect(evaluateThreshold(5, { op: '>', value: null as any })).toBe(false)
        expect(evaluateThreshold(5, { op: '>', value: NaN })).toBe(false)
        expect(evaluateThreshold(5, { op: '>', value: 4 })).toBe(true)
    })
})

describe('a tile that shows the highest', () => {
    const LEAF = '/components/component/state/temperature/instant'
    const heat = (r: TileRuntime, values: number[], at = START) => values.forEach((v, i) => add(r, `/components/component[name=S${i + 1}]/state/temperature/instant`, v, at))

    test('has six of them in a chart, and one in a value', () => {
        const t = tile({ path: LEAF, pick: 'highest' })
        const r = runtime(t)
        heat(r, [10, 80, 30, 40, 50, 60, 70, 20])
        const { series, picked, choices } = tileData(t, r, START)
        expect(series.map(s => s.label)).toEqual(['S2', 'S7', 'S6', 'S5', 'S4', 'S3'])
        expect(picked).toBe('the 6 highest of 8')
        expect(choices).toEqual([])
        for (const type of ['value', 'sparkline'] as const) {
            expect(tileData({ ...t, type }, r, START)).toMatchObject({ card: { label: 'S2' }, picked: 'S2 · highest of 8', series: [] })
        }
        expect(tileData({ ...t, type: 'value', pick: 'lowest' }, r, START)).toMatchObject({ card: { label: 'S1' }, picked: 'S1 · lowest of 8' })
    })

    test('keeps the color of a line while others come and go', () => {
        const t = tile({ path: LEAF, pick: 'highest' })
        const r = runtime(t)
        heat(r, [10, 80, 30, 40, 50, 60, 70])
        const names = () => tileData(t, r, START + 5000).series.map(s => s.label)
        expect(names()).toEqual(['S2', 'S7', 'S6', 'S5', 'S4', 'S3'])
        // S1 is among them now, instead of S2.
        heat(r, [500, 1, 30, 40, 50, 60, 70], START + 1000)
        heat(r, [500, 1, 30, 40, 50, 60, 70], START + 2000)
        for (let i = 3; i < 5; i++) { heat(r, [500, -200, 30, 40, 50, 60, 70], START + i * 1000) }
        expect(names()).toEqual(['S1', 'S7', 'S6', 'S5', 'S4', 'S3'])
    })

    test('leaves out what rests at 0, and says so when all do', () => {
        const t = tile({ path: '/interfaces/interface/state/counters/in-errors', pick: 'highest' })
        const r = runtime(t)
        const errors = (at: number, bad: number) => { for (let i = 0; i < 20; i++) { add(r, `/interfaces/interface[name=et-${i}]/state/counters/in-errors`, i === 7 ? bad : 0, START + at) } }
        errors(0, 0)
        errors(1000, 0)
        expect(tileData(t, r, START + 1000)).toMatchObject({ message: 'All 20 are at 0.', series: [], choices: [] })
        errors(2000, 5)
        const { series, picked, message } = tileData(t, r, START + 2000)
        expect([series.map(s => s.label), picked, message]).toEqual([['et-7'], '1 of 20, the others are at 0', ''])
    })

    test('a chart of a few counters waits too', () => {
        const t = tile({ path: '/interfaces/interface/state/counters/in-octets' })
        const r = runtime(t)
        for (let i = 0; i < 3; i++) { add(r, `/interfaces/interface[name=et-${i}]/state/counters/in-octets`, 10) }
        expect(tileData(t, r, START)).toMatchObject({ message: 'Draws on the next sample.', choices: [] })
        expect(tileData({ ...t, type: 'value' }, r, START).choices).toHaveLength(3)
    })

    test('waits for the second sample of a counter, and lets the user choose among different things', () => {
        const t = tile({ path: '/interfaces/interface/state/counters', pick: 'highest' })
        const r = runtime(t)
        for (let i = 0; i < 9; i++) { add(r, `/interfaces/interface[name=et-${i}]/state/counters/in-octets`, 10) }
        expect(tileData(t, r, START)).toMatchObject({ message: 'Draws on the next sample.', choices: [] })
        add(r, '/interfaces/interface[name=et-0]/state/counters/in-errors', 1)
        const { choices, comparable, message } = tileData(t, r, START)
        expect([choices.length, choices[0].label, comparable, message]).toEqual([10, 'et-0 · in-errors', false, ''])
    })
})

test('a list has all of them, also texts, by name or by value', () => {
    const t = tile({ type: 'list' })
    const r = runtime(t)
    for (const [name, state] of [['et-10', 'UP'], ['et-2', 'DOWN']]) { add(r, `/interfaces/interface[name=${name}]/state/oper-status`, state) }
    const { list, choices, card, picked } = tileData(t, r, START)
    expect(picked).toBe('1 DOWN · 1 UP')
    expect(list.map(c => `${c.label} ${c.value.value}`)).toEqual(['et-2 DOWN', 'et-10 UP'])
    expect([choices, card]).toEqual([[], null])
    const snmp = tile({ type: 'list', path: '/snmp/ifOperStatus' })
    const n = runtime(snmp)
    for (const [index, state] of [[501, 1], [502, 1], [503, 2]]) { add(n, `/snmp/ifOperStatus[ifIndex=${index}]`, state) }
    expect(tileData(snmp, n, START).picked).toBe('2 up · 1 down')
    const flaps = tile({ type: 'list', path: '/interfaces/interface/state/counters/carrier-transitions', display: 'value' })
    const f1 = runtime(flaps)
    f1.views.setDisplay('value')
    add(f1, '/interfaces/interface[name=et-1]/state/counters/carrier-transitions', 1000)
    expect(tileData(flaps, f1, START)).toMatchObject({ picked: '', list: [{ value: { value: '1,000' } }] })
    const fans = tile({ type: 'list', path: '/components/component/fan/state/speed', pick: 'lowest', threshold: { op: '<', value: 1000 } })
    const f = runtime(fans)
    for (const [name, speed] of [['A', 6000], ['B', 900]]) { add(f, `/components/component[name=${name}]/fan/state/speed`, speed) }
    f.alerts.set('/components/component[name=B]/fan/state/speed', true)
    const shown = tileData(fans, f, START)
    expect(shown.list.map(c => [c.label, shown.over.has(c.path)])).toEqual([['B', true], ['A', false]])
    expect([shown.alert?.text, shown.picked]).toEqual(['B < 1000', ''])
})
