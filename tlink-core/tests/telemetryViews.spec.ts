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
        for (let i = 2; i <= 7500; i++) { add('/a', i) }
        expect([views.log.rows.map(r => r.value), views.pending]).toEqual([[1], 7499])
        expect(views.exportRows('jsonl').text.split('\n')[0]).toContain('"value":7500')
        // Exporting must not turn the held rows around.
        expect(views.exportRows('jsonl').text.split('\n')[0]).toContain('"value":7500')
        views.togglePause()
        expect(views.log.rows.slice(0, 2).map(r => r.value)).toEqual([7500, 7499])
        expect([views.rowCount, views.pending]).toEqual([5000, 0])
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
        expect(views.latest.groups[0]).toMatchObject({ id: '__starred__', rows: [{ path: counter('et-0/0/10'), name: 'et-0/0/10 · in-octets' }] })
        expect(views.latest.groups).toHaveLength(4)
        views.starred = new Set(['/system/memory/state/used', '/snmp/ifHCInOctets[ifIndex=513]'])
        add('/system/memory/state/used', 5)
        add('/snmp/ifHCInOctets[ifIndex=513]', 5)
        add('/snmp/ifName[ifIndex=513]', 'et-0/0/1')
        expect(views.latest.groups[0].rows.map(r => r.name).sort()).toEqual(['et-0/0/1 (ifIndex 513) · ifHCInOctets', 'memory used'])
    })

    test('a group that is only a number says of what', () => {
        add('/lldp/interfaces/interface[name=et-0/0/2]/neighbors/neighbor[id=1]/state/system-name', 'lab-leaf-1')
        add('/network-instances/network-instance[name=default]/protocols/protocol[name=BGP]/bgp/neighbors/neighbor[neighbor-address=10.0.0.1]/state/session-state', 'ESTABLISHED')
        expect(views.latest.groups.map(g => g.label)).toEqual(['10.0.0.1', 'et-0/0/2 · 1'])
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

describe('a counter that is 0 is sent only once (Junos)', () => {
    const idle = counter('et-0/0/5')
    /** One round of a subscription to all counters: the busy port's comes, the idle one's doesn't. */
    const round = (i: number) => {
        add(counter('et-0/0/2'), 1e12 + i * 1e9)
        later(5000)
    }

    test('it stays at 0 as long as the others come', () => {
        add(idle, 0)
        round(0)
        expect(views.cards.cards.find(c => c.label === 'et-0/0/5')).toMatchObject({ value: { value: '0', unit: 'bps' }, note: 'draws on the next sample' })
        for (let i = 1; i <= 12; i++) { round(i) }
        const card = views.cards.cards.find(c => c.label === 'et-0/0/5')!
        expect(card).toMatchObject({ value: { value: '0', unit: 'bps' }, note: 'stays at 0 · 1m', delta: { kind: 'same' } })
        expect([card.line.values, card.line.times]).toEqual([[0, 0], [T0, T0 + 60_000]])
        expect(views.level(idle)).toEqual({ value: 0, text: '0 bps' })
        views.windowSec = 30
        // The last round was 5 s ago, so the window starts 25 s before it.
        expect(views.cards.cards.find(c => c.label === 'et-0/0/5')!.line.times).toEqual([T0 + 35_000, T0 + 60_000])
    })

    test('its first traffic isn\'t spread over the time before', () => {
        add(idle, 0)
        for (let i = 0; i <= 12; i++) { round(i) }
        // 5 s at 1 Mbps.
        add(counter('et-0/0/2'), 1e12 + 13e9)
        add(idle, 625_000)
        expect(views.cards.cards.find(c => c.label === 'et-0/0/5')!.value).toEqual({ value: '1.00', unit: 'Mbps' })
    })

    test('it ends when nothing comes any more', () => {
        add(idle, 0)
        round(0)
        round(1)
        later(600_000)
        expect(views.cards.cards.find(c => c.label === 'et-0/0/5')!.line.times).toEqual([T0, T0 + 5000])
    })

    test('alone on a tile it is 0, not missing', () => {
        add(idle, 0)
        later(60_000)
        expect(views.allCards(1).cards[0]).toMatchObject({ value: { value: '0', unit: 'bps' }, note: 'sent once, as 0' })
        expect(views.level(idle)).toEqual({ value: 0, text: '0 bps' })
    })

    test('a value that isn\'t a counter is only what was sent', () => {
        const heat = '/interfaces/interface[name=et-0/0/5]/state/counters/level'
        views.add({ path: heat, value: 0, kind: 'update', timestampNs: clock * 1e6, counter: false })
        for (let i = 0; i < 9; i++) { round(i) }
        views.metric = '/interfaces/interface/state/counters/level'
        expect(views.cards.cards[0]).toMatchObject({ value: { value: '0' }, note: 'draws on the next sample' })
    })
})

test('Automatic charts a temperature, not the time of its maximum', () => {
    for (let i = 0; i < 4; i++) {
        for (const c of ['FPC0', 'FPC1']) {
            const base = `/components/component[name=${c}]/state/temperature`
            add(base + '/max-time', (clock + i) * 1e6)
            add(base + '/instant', c === 'FPC0' ? 41 + i : 40)
        }
        later(1000)
    }
    expect(views.currentMetric).toBe('/components/component/state/temperature/instant')
})

test('a removed subscription takes its values along, but not those of another', () => {
    add(counter('et-0/0/2'), 5)
    add(counter('et-0/0/2', 'out-octets'), 5)
    add('/system/memory/state/used', 5)
    views.forget('/interfaces/interface/state/counters', ['/system/memory/state', '/interfaces/interface/state/counters/in-octets'])
    expect(views.size).toBe(2)
    views.forget('/system/memory/state', [])
    expect(views.size).toBe(1)
})

test('the number on a card has its own unit, not that of the axis', () => {
    const path = counter('et-0/0/2')
    let octets = 1e12
    for (const grown of [0, 10e9, 10e9, 89]) {
        octets += grown
        add(path, octets)
        later(5000)
    }
    const [card] = views.cards.cards
    // 89 octets in 5 s after 16 Gbps.
    expect([card.value, card.line.scale.unit]).toEqual([{ value: '142', unit: 'bps' }, 'Gbps'])
    expect(views.latest.groups[0].rows[0].delta.label).toBe('142 bps')
})

test('steady traffic has no change', () => {
    const path = counter('et-0/0/2')
    for (const [octets, ms] of [[1e12, 4000], [1e12 + 4e6, 7000], [1e12 + 11e6, 4000], [1e12 + 15e6, 0]]) {
        add(path, octets)
        later(ms)
    }
    const { line, delta } = views.cards.cards[0]
    expect(line.values.map(v => Math.round(v))).toEqual([1e6, 1e6, 1e6])
    expect(delta).toEqual({ kind: 'same', label: '·' })
    later(4000)
    add(path, 1e12 + 23e6)
    expect(views.cards.cards[0].delta).toEqual({ kind: 'up', label: '▲ 8.00 Mbps' })
})

test('the busiest first, by their value now or their peak in the window', () => {
    for (let s = 0; s < 4; s++) {
        // et-0/0/1:0 grows fastest at first and rests then.
        IFS.forEach((name, i) => add(counter(name), 1e9 + (i === 2 ? Math.min(s, 1) * 1e6 : s * (i + 1) * 1000)))
        later(5000)
    }
    expect(views.cards.cards.map(c => c.label)).toEqual(['et-0/0/1:0', 'et-0/0/2', 'et-0/0/10'])
    views.order = 'peak'
    expect(views.cards.cards.map(c => c.label)).toEqual(['et-0/0/1:0', 'et-0/0/10', 'et-0/0/2'])
    views.order = 'now'
    expect(views.cards.cards.map(c => c.label)).toEqual(['et-0/0/10', 'et-0/0/2', 'et-0/0/1:0'])
    views.order = 'peak'
    views.windowSec = 12
    expect(views.cards.cards.map(c => c.label)).toEqual(['et-0/0/10', 'et-0/0/2', 'et-0/0/1:0'])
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

describe('one counter through two subscriptions', () => {
    const port = counter('et-0/0/2')
    /** 1 Mbps, read by the device at `at` and brought by a subscription a moment later. */
    const bring = (source: string, at = clock) => views.add({ path: port, value: 1e12 + (at - T0) * 125, kind: 'update', timestampNs: clock * 1e6, source })
    const rates = () => views.cards.cards[0].line.values

    test('steady traffic is a flat line, not a jump to 0 at each second copy', () => {
        const news: boolean[] = []
        for (let i = 0; i < 6; i++) {
            const at = clock
            news.push(bring('one', at))
            later(800)
            news.push(bring('all', at))
            later(9200)
        }
        expect(rates()).toEqual([1e6, 1e6, 1e6, 1e6, 1e6].map(bps => bps / 8))
        expect(views.latest.groups[0].rows[0].delta.label).toBe('1.00 Mbps')
        // Only the first copy is kept on disk; the log shows both.
        expect(news).toEqual(Array(6).fill([true, false]).flat())
        expect(views.log.rows.length).toBe(12)
    })

    test('the other one takes over when the first stops, or is slower', () => {
        for (let i = 0; i < 2; i++) {
            bring('slow')
            later(1000)
            for (let k = 0; k < 5; k++) {
                bring('fast')
                later(10_000)
            }
        }
        expect(rates().every(r => r === 125_000)).toBe(true)
        expect(rates().length).toBeGreaterThan(7)
        for (let k = 0; k < 3; k++) {
            bring('slow')
            later(60_000)
        }
        expect(rates().every(r => r === 125_000)).toBe(true)
        expect(views.latest.groups[0].rows[0].age).toBe('1m')
    })

    test('first traffic after 0 is counted from the last round of the same subscription', () => {
        const busy = counter('et-0/0/10')
        const idle = counter('et-0/0/5')
        const say = (path: string, value: number, source: string) => views.add({ path, value, kind: 'update', timestampNs: clock * 1e6, source })
        for (const source of ['one', 'all']) { say(idle, 0, source) }
        for (let i = 0; i < 6; i++) {
            say(busy, 1e12 + i, 'one')
            later(800)
            say(busy, 1e12 + i, 'all')
            later(9200)
        }
        say(busy, 1e12 + 7, 'one')
        say(idle, 1_250_000, 'one')
        // 10 s at 1 Mbps, not 9.2 s: the round of "all" says nothing about "one".
        expect(views.cards.cards.find(c => c.label === 'et-0/0/5')!.value).toEqual({ value: '1.00', unit: 'Mbps' })
    })

    test('kept values of an earlier session go on with whatever comes first', () => {
        views.restore(port, (T0 - 10_000) * 1e6, 1e12 - 1_250_000)
        expect(bring('all')).toBe(true)
        expect(rates()).toEqual([125_000])
    })

    test('states come from all of them: one may tell a change at once', () => {
        const state = '/interfaces/interface[name=et-0/0/2]/state/oper-status'
        const say = (value: string, source: string) => views.add({ path: state, value, kind: 'update', timestampNs: clock * 1e6, source })
        say('UP', 'sample')
        later(1000)
        expect(say('DOWN', 'on change')).toBe(true)
        expect(views.latest.groups[0].rows[0].value.value).toBe('DOWN')
    })
})

describe('rates as an average', () => {
    const port = counter('et-0/0/2')
    beforeEach(() => {
        // 1, 1, 1, 0, 1, 1, 1, 0, … MB/s
        let octets = 1e12
        for (let i = 0; i < 24; i++) {
            add(port, octets)
            octets += i % 4 === 3 ? 0 : 10e6
            later(10_000)
        }
    })

    test('charts, the number and the limit of an alert go by it', () => {
        expect(views.average).toBe(0)
        expect(views.cards.cards[0].line.values.slice(-5)).toEqual([1e6, 0, 1e6, 1e6, 1e6])
        views.average = 60
        const { line, value } = views.cards.cards[0]
        expect(Math.min(...line.values.slice(5))).toBeGreaterThan(0.6e6)
        expect(value).toEqual({ value: '6.67', unit: 'Mbps' })
        expect(views.level(port)?.text).toBe('6.67 Mbps')
        views.average = 0
        expect(views.level(port)?.text).toBe('8.00 Mbps')
    })

    test('a window has the same values as everything has for that time', () => {
        views.average = 60
        const all = views.cards.cards[0].line
        views.windowSec = 60
        const { line } = views.cards.cards[0]
        expect(line.times.length).toBeGreaterThan(3)
        expect(line.values).toEqual(all.values.slice(-line.values.length))
        expect(line.times).toEqual(all.times.slice(-line.times.length))
    })

    test('only rates have one', () => {
        expect(views.showsRates).toBe(true)
        views.setDisplay('value')
        views.average = 60
        expect(views.showsRates).toBe(false)
        expect(views.cards.cards[0].line.values.slice(0, 2)).toEqual([1e12, 1e12 + 10e6])
    })
})

describe('a stream that starts again', () => {
    const port = counter('et-0/0/2')
    /** The device reads its counters every 2 s: 1 Mbps. */
    const bring = () => add(port, 1e12 + Math.floor((clock - T0) / 2000) * 250_000)
    const rates = () => views.cards.cards[0].line.values

    test('sends the same reading once more, which is no 0', () => {
        for (let i = 0; i < 4; i++) {
            bring()
            later(10_000)
        }
        bring()
        later(700)
        bring()
        for (let i = 0; i < 3; i++) {
            later(10_000)
            bring()
        }
        expect(Math.min(...rates())).toBeGreaterThan(110_000)
        expect(Math.max(...rates())).toBeLessThan(140_000)
        expect(rates().length).toBe(7)
    })

    test.each([[10_000, 750, 300], [10_000, 4800, 300], [10_000, 700, 1100], [2000, 700, 300], [2000, 100, 1100]])('and again right after that (every %i ms, after %i and %i ms)', (every, first, second) => {
        for (const ms of [0, every, every, every, first, second, every, every, every]) {
            later(ms)
            bring()
        }
        // The device reads its counters every 2 s, so one interval may hold a reading more.
        const allowed = 1 + 2000 / Math.max(every, 1500)
        expect(Math.max(...rates())).toBeLessThan(125_000 * Math.min(allowed, 1.7))
        expect(Math.min(...rates())).toBeGreaterThan(60_000)
    })

    test('also right at the beginning', () => {
        for (const ms of [0, 300]) {
            later(ms)
            bring()
        }
        expect(views.cards.cards[0].note).toBe('draws on the next sample')
        later(1500)
        bring()
        for (let i = 0; i < 3; i++) {
            later(10_000)
            bring()
        }
        expect(rates()).toEqual([125_000, 125_000, 125_000])
    })

    test('a shorter interval is followed after one sample', () => {
        for (let i = 0; i < 3; i++) {
            bring()
            later(20_000)
        }
        for (let i = 0; i < 5; i++) {
            bring()
            later(2000)
        }
        expect(views.cards.cards[0].line.times.slice(-4).map((t, i, all) => i ? t - all[i - 1] : 0)).toEqual([0, 2000, 2000, 2000])
    })

    test('a reset counter and the time without a connection are no early samples', () => {
        for (let i = 0; i < 3; i++) {
            add(port, 5e6 + i * 1e6)
            later(10_000)
        }
        later(3_600_000)
        add(port, 9e6)
        later(10_000)
        add(port, 10e6)
        expect(rates().slice(-1)).toEqual([100_000])
        later(1000)
        add(port, 5)
        later(10_000)
        add(port, 1_000_005)
        expect(rates().slice(-1)).toEqual([100_000])
    })
})

describe('the metric that is charted', () => {
    const heat = (n: number) => `/components/component[name=FPC${n}]/state/temperature/instant`
    beforeEach(() => {
        for (let i = 0; i < 3; i++) {
            for (let n = 0; n < 9; n++) { add(heat(n), 40 + i + n) }
            add(counter('et-0/0/2'), 1e12 + i * 1e9)
            later(10_000)
        }
    })

    test('Automatic follows the filter', () => {
        expect(views.currentMetric).toContain('temperature')
        views.filter = 'in-octets'
        expect(views.cards.cards.map(c => c.label)).toEqual(['et-0/0/2'])
        views.filter = 'fpc3'
        expect([views.currentMetric, views.cards.total]).toEqual([expect.stringContaining('temperature'), 1])
        views.filter = 'nothing like it'
        expect([views.cards.total, views.filterFitsOthers]).toEqual([0, false])
    })

    test('a chosen metric stays, and it is said that others match', () => {
        views.metric = views.metrics.find(m => m.metric.includes('temperature'))!.metric
        views.filter = 'in-octets'
        expect([views.cards.total, views.filterFitsOthers]).toEqual([0, true])
    })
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

    test('the highest or lowest come first, by their mean in the time shown', () => {
        const temperature = (name: string) => `/components/component[name=${name}]/state/temperature/instant`
        for (const [name, ...values] of [['A', 30, 90, 30], ['B', 60, 60, 60], ['C', 20, 21, 22], ['D', 60, 60, 60]] as [string, ...number[]][]) {
            for (const v of values) { add(temperature(name), v) }
        }
        add('/components/component[name=E]/state/temperature/instant', 'unknown')
        const names = (first?: 'highest' | 'lowest') => views.allCards(9, first).cards.map(c => c.label).join('')
        expect([names(), names('highest'), names('lowest')]).toEqual(['ABCDE', 'BDACE', 'CABDE'])
        expect(views.allCards(2, 'highest')).toMatchObject({ total: 5, metrics: 1, cards: [{ label: 'B' }, { label: 'D' }] })
    })

    test('values without keys are named by what they are', () => {
        add('/system/memory/state/used', 5)
        add('/system/memory/state/free', 5)
        expect(views.allCards(9).cards.map(c => c.label)).toEqual(['memory free', 'memory used'])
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
