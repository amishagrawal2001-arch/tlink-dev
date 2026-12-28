import { TelemetryViews } from '../src/telemetry/views'

const T0 = 1_800_000_000_000
const IFS = ['et-0/0/2', 'et-0/0/10', 'et-0/0/1:0']
const counter = (name: string, leaf = 'in-octets') => `/interfaces/interface[name=${name}]/state/counters/${leaf}`

let views: TelemetryViews
let clock = T0
const add = (path: string, value: unknown, at = clock, kind: 'update' | 'delete' = 'update') => views.add({ path, value, kind, timestampNs: at * 1e6 })
const later = (ms: number) => {
    clock += ms
    jest.setSystemTime(clock)
    views.tick(clock)
}

beforeEach(() => {
    clock = T0
    jest.useFakeTimers()
    jest.setSystemTime(clock)
    views = new TelemetryViews()
})
afterEach(() => { jest.useRealTimers() })

describe('log', () => {
    test('after a pause the newest row is on top, and the log stays bounded', () => {
        add('/a', 1)
        views.togglePause()
        for (let i = 2; i <= 2500; i++) { add('/a', i) }
        expect([views.log.rows.map(r => r.value), views.pending]).toEqual([[1], 2499])
        expect(views.exportRows('jsonl').text.split('\n')[0]).toContain('"value":2500')
        // Exporting must not turn the held rows around.
        expect(views.exportRows('jsonl').text.split('\n')[0]).toContain('"value":2500')
        views.togglePause()
        expect(views.log.rows.slice(0, 2).map(r => r.value)).toEqual([2500, 2499])
        expect([views.rowCount, views.pending]).toEqual([1000, 0])
    })

    test('exports what the filter shows', () => {
        add(counter('et-0/0/2'), 5)
        add('/x', 'say "hi"')
        views.filter = 'hi'
        expect(views.exportRows('csv')).toEqual({ count: 1, text: `timestamp_iso,path,kind,value\n"${new Date(T0).toISOString()}","/x","update","say ""hi"""` })
    })

    test('a long log is drawn in pages', () => {
        for (let i = 0; i < 700; i++) { add('/a', i) }
        expect([views.log.rows.length, views.log.hidden]).toEqual([300, 400])
        views.showMore()
        expect(views.log.hidden).toBe(100)
        views.filter = '1'
        expect(views.log.rows.length).toBeLessThanOrEqual(300)
    })
})

describe('latest values', () => {
    test('each interface is a group, in natural order, with rates for counters', () => {
        for (let s = 0; s < 3; s++) {
            IFS.forEach((name, i) => add(counter(name), 1000 + s * 2 * (i + 1) * 1_000_000))
            later(2000)
        }
        const { groups } = views.latest
        expect(groups.map(g => g.label)).toEqual(['et-0/0/1:0', 'et-0/0/2', 'et-0/0/10'])
        expect(groups[1].rows[0]).toMatchObject({ name: 'in-octets', value: { value: '4,001,000' }, delta: { kind: 'up', label: '8.00 Mbps' }, age: '2s', fresh: true })
    })

    test('a deleted interface goes away', () => {
        for (const name of IFS) { add(counter(name), 1) }
        add('/interfaces/interface[name=et-0/0/10]', null, clock, 'delete')
        expect(views.latest.groups.map(g => g.label)).toEqual(['et-0/0/1:0', 'et-0/0/2'])
    })

    test('SNMP rows are grouped by interface and named after it', () => {
        add('/snmp/ifHCInOctets[ifIndex=513]', 1)
        add('/snmp/hrStorageUsed[hrStorageIndex=513]', 1)
        expect(views.latest.groups.map(g => g.label)).toEqual(['hrStorageIndex=513', 'ifIndex=513'])
        add('/snmp/ifName[ifIndex=513]', 'et-0/0/1')
        add('/snmp/ifDescr[ifIndex=513]', 'Ethernet something')
        expect(views.latest.groups.map(g => g.label)).toEqual(['et-0/0/1 (ifIndex 513)', 'hrStorageIndex=513'])
        views.metric = '/snmp/ifHCInOctets'
        expect(views.cards.cards.map(c => c.label)).toEqual(['et-0/0/1'])
    })

    test('starred paths come first', () => {
        for (const name of IFS) { add(counter(name), 1) }
        views.starred = new Set([counter('et-0/0/10')])
        expect(views.latest.groups[0]).toMatchObject({ id: '__starred__', rows: [{ path: counter('et-0/0/10'), name: counter('et-0/0/10') }] })
        expect(views.latest.groups).toHaveLength(4)
    })

    test('a focused subscription narrows the views', () => {
        add(counter('et-0/0/2'), 1)
        add('/system/memory/state/used', 1)
        views.setScope('/system/memory')
        expect(views.latest.groups.map(g => g.path)).toEqual(['/system/memory/state'])
        views.setScope(null)
        expect(views.latest.groups).toHaveLength(2)
    })
})

describe('charts', () => {
    test('CPU load and temperature are not one metric, although both end in "instant"', () => {
        add('/components/component[name=RE0:CPU0]/cpu/utilization/state/instant', 20)
        add('/components/component[name=FPC0]/state/temperature/instant', 41)
        expect(views.metrics.map(m => m.label).sort()).toEqual(['temperature/instant', 'utilization/instant'])
        views.metric = '/components/component/state/temperature/instant'
        expect(views.cards.cards.map(c => [c.label, c.value.value, c.value.unit])).toEqual([['FPC0', '41', '°C']])
    })

    test('picks a metric that changes and stays with it', () => {
        for (let s = 0; s < 3; s++) {
            add(counter('et-0/0/2', 'carrier-transitions'), 4)
            add(counter('et-0/0/2', 'in-broadcast-pkts'), s)
            add(counter('et-0/0/2'), s * 100)
            later(1000)
        }
        expect(views.metricLabel(views.currentMetric)).toBe('in-octets')
        for (let s = 0; s < 3; s++) {
            add('/x/one[a=1]', s)
            add('/x/one[a=2]', s)
            later(1000)
        }
        expect(views.metricLabel(views.currentMetric)).toBe('in-octets')
    })

    test('counters that come as text are charted', () => {
        add(counter('et-0/0/2'), '4000000000000000')
        later(1000)
        add(counter('et-0/0/2'), '4000000001000000')
        expect(views.cards.cards[0].value).toEqual({ value: '8.00', unit: 'Mbps' })
    })

    test('the window counts back from now even if the clock of the device is off', () => {
        const off = 3_600_000
        for (let s = 0; s < 10; s++) {
            add('/system/memory/state/used', 5000 + s, clock - off)
            later(10_000)
        }
        views.windowSec = 60
        // The last sample is 10 s old, so 60 s hold it and the five before it.
        expect(views.cards.cards[0].line.values).toEqual([5004, 5005, 5006, 5007, 5008, 5009])
        later(600_000)
        expect(views.cards.cards[0].note).toBe('nothing in this window')
    })

    test('the large chart keeps its own metric and says when there is nothing to draw', () => {
        add(counter('et-0/0/2'), 1)
        later(1000)
        add(counter('et-0/0/2'), 2)
        views.expandedPath = counter('et-0/0/2')
        add('/x/other[a=1]', 1)
        views.metric = '/x/other'
        expect(views.expanded).toMatchObject({ label: 'et-0/0/2', metricLabel: 'in-octets' })
        views.windowSec = 60
        later(3_600_000)
        expect(views.expanded).toMatchObject({ note: 'nothing in this window', line: { values: [] } })
    })

    test('a reading that comes twice counts once', () => {
        add('/a', 5)
        add('/a', 5)
        later(1000)
        add('/a', 6)
        views.metric = '/a'
        expect(views.cards.cards[0].line.values).toEqual([5, 6])
    })
})

test('values per second are smoothed, not one burst every 10 s', () => {
    for (let s = 0; s < 10; s++) {
        if (s === 3) { for (let i = 0; i < 2000; i++) { add(`/a[i=${i}]`, i) } }
        later(1000)
    }
    expect(views.receiveRate).toBe(200)
})

test('5,000 paths are quick to show', () => {
    for (let s = 0; s < 5; s++) {
        for (let i = 0; i < 5000; i++) { add(`/interfaces/interface[name=et-0/0/${i % 200}]/state/counters/leaf-${Math.floor(i / 200)}-pkts`, s * i) }
        later(1000)
    }
    jest.useRealTimers()
    const start = performance.now()
    const shown = [views.latest.groups.length, views.cards.cards.length, views.metrics.length]
    expect(performance.now() - start).toBeLessThan(400)
    expect(shown[2]).toBe(25)
})

describe('what the source knows', () => {
    test('a source that says what is a counter knows better than the name', () => {
        for (let i = 0; i < 3; i++) {
            views.add({ path: '/prometheus/bytes_in', value: i * 1000, kind: 'update', timestampNs: clock * 1e6, counter: true })
            views.add({ path: '/prometheus/queue_packets', value: i, kind: 'update', timestampNs: clock * 1e6, counter: false })
            later(1000)
        }
        const rows = views.latest.groups.flatMap(g => g.rows)
        expect(rows.map(r => [r.name, r.line.rate])).toEqual([['bytes_in', true], ['queue_packets', false]])
        expect(rows[0].line.values).toEqual([1000, 1000])
    })

    test('SNMP tables without a name stay apart, though they count alike', () => {
        for (const oid of ['1.3.6.1.4.1.9.3.1.5', '1.3.6.1.4.1.9.3.1.7', '1.3.6.1.4.1.9.8.1.2']) { add(`/snmp/${oid}[index=1]`, 1) }
        expect(views.latest.groups.map(g => [g.path, g.label, g.rows.length])).toEqual([
            ['/snmp/1.3.6.1.4.1.9.3.1', 'index=1', 2], ['/snmp/1.3.6.1.4.1.9.8.1', 'index=1', 1],
        ])
    })

    test('an uptime grows by seconds, a link state just changes', () => {
        add('/snmp/sysUpTime', 8_640_000)
        add('/snmp/ifOperStatus[ifIndex=1]', 1)
        later(2000)
        add('/snmp/sysUpTime', 8_640_200)
        add('/snmp/ifOperStatus[ifIndex=1]', 2)
        const rows = views.latest.groups.flatMap(g => g.rows)
        expect(rows.map(r => [r.value.value, r.delta.label])).toEqual([['1d', '▲ 2s'], ['down', '≠']])
    })

    test('exports keep NaN and Infinity, which JSON doesn\'t have', () => {
        add('/a', NaN)
        add('/a', Infinity)
        expect(views.exportRows('jsonl').text).toContain('"value":"NaN"')
        expect(views.exportRows('csv').text).toContain('"Infinity"')
    })
})

describe('for a tile', () => {
    test('all series have a card, also text, named by what differs', () => {
        for (const name of IFS) { add(`/interfaces/interface[name=${name}]/state/oper-status`, 'UP') }
        const { cards, total, metrics } = views.allCards(2)
        expect([cards.map(c => `${c.label} ${c.value.value}`), total, metrics]).toEqual([['et-0/0/1:0 UP', 'et-0/0/2 UP'], 3, 1])
        add('/interfaces/interface[name=et-0/0/2]/state/mtu', 9216)
        expect(views.allCards(9).cards.map(c => c.label)).toContain('et-0/0/2 · mtu')
    })

    test('a level is in the unit without a prefix', () => {
        const path = counter('et-0/0/2')
        expect(views.level(path)).toBeNull()
        add(path, 1e12)
        expect(views.level(path)).toBeNull()
        later(10_000)
        add(path, 1e12 + 12.5e9)
        expect(views.level(path)).toEqual({ value: 1e10, text: '10.0 Gbps' })
        views.setDisplay('value')
        expect(views.level(path)!.value).toBe(1e12 + 12.5e9)
        add('/a/oper-status', 'UP')
        expect(views.level('/a/oper-status')).toBeNull()
        add('/cpu', '42')
        expect(views.level('/cpu')).toEqual({ value: 42, text: '42' })
    })

    test('keeps no log', () => {
        const tile = new TelemetryViews(false)
        tile.add({ path: '/a', value: 1, kind: 'update', timestampNs: clock * 1e6 })
        expect([tile.size, tile.log.rows]).toEqual([1, []])
    })
})
