import { TelemetryViews } from 'tlink-core'
import { DashboardTile } from '../src/api'
import { thresholdText, tileData, tileTitle } from '../src/util/tileData'
import { TileRuntime } from '../src/util/tileStreams'
import { amountText, evaluateThreshold, parseAmount } from '../src/util/threshold'

const START = 1_700_000_000_000
const tile = (extra: Partial<DashboardTile> = {}): DashboardTile => ({
    id: 't1', type: 'chart', source: { kind: 'gnmi', profileId: 'p1' }, path: '/interfaces/interface/state/oper-status', ...extra,
})
const runtime = (t: DashboardTile): TileRuntime => ({ tile: t, views: new TelemetryViews(false), startedAt: START, lastAt: null, error: null, ended: false, alerts: new Map() })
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
