import { EMPTY, Observable, Subject, throwError } from 'rxjs'
import { DashboardTile } from '../src/api'
import { tileData } from '../src/util/tileData'
import { TileStreams } from '../src/util/tileStreams'
import { cloneDashboard } from '../src/util/layout'

const tile = (extra: Partial<DashboardTile> = {}): DashboardTile => ({
    id: 't1', type: 'value', source: { kind: 'gnmi', profileId: 'p1' }, path: '/cpu', ...extra,
})

/** Like the real ones: a stream per source and path, errors on their own channel. */
class FakeBroker {
    streams = new Map<string, { data: Subject<any>; errors: Subject<Error> }>()
    active: string[] = []

    observe (ref: any, path: string): Observable<any> {
        return new Observable(subscriber => {
            const key = `${ref.profileId}${path}`
            if (!this.streams.has(key)) { this.streams.set(key, { data: new Subject(), errors: new Subject() }) }
            this.active.push(key)
            const sub = this.streams.get(key)!.data.subscribe(subscriber)
            return () => {
                sub.unsubscribe()
                this.active.splice(this.active.indexOf(key), 1)
            }
        })
    }

    observeErrors (ref: any, path: string): Observable<Error> {
        return this.streams.get(`${ref.profileId}${path}`)?.errors ?? EMPTY
    }

    send (key: string, value: unknown, extra: Record<string, unknown> = {}): void {
        this.streams.get(key)!.data.next({ timestampNs: 1e15, value, kind: 'update', ...extra })
    }

    /** What a fatal error does. */
    die (key: string, message: string): void {
        const s = this.streams.get(key)!
        this.streams.delete(key)
        s.errors.next(new Error(message))
        s.data.complete()
    }
}

let broker: FakeBroker
let alerts: string[]
let told: boolean
let settings: string
let changes: number
let streams: TileStreams
beforeEach(() => {
    broker = new FakeBroker()
    alerts = []
    told = true
    settings = 'a'
    changes = 0
    streams = new TileStreams({
        broker: broker as any,
        onChange: () => { changes++ },
        onAlert: (_tile, path, level) => {
            alerts.push(`${path} ${level.text}`)
            return told
        },
        settingsOf: () => settings,
    })
})

const shown = (id = 't1') => {
    const r = streams.get(id)!
    return tileData(r.tile, r)
}

describe('an edited tile', () => {
    test('shows its new path, and lets go of the old one', () => {
        streams.setTiles([tile()])
        broker.send('p1/cpu', 12)
        streams.setTiles([tile({ path: '/memory' })])
        expect(broker.active).toEqual(['p1/memory'])
        expect(shown()).toMatchObject({ card: null, message: 'Waiting for the first value…' })
        broker.send('p1/memory', 70)
        expect(shown().card!.value.value).toBe('70')
    })

    test('shows its new device, and asks as often as it says now', () => {
        streams.setTiles([tile()])
        streams.setTiles([tile({ source: { kind: 'gnmi', profileId: 'p2' } })])
        expect(broker.active).toEqual(['p2/cpu'])
        const before = streams.get('t1')
        streams.setTiles([tile({ source: { kind: 'gnmi', profileId: 'p2', sampleIntervalSec: 2 } })])
        expect(streams.get('t1')).not.toBe(before)
    })

    test('uses its new threshold at once, and keeps its data', () => {
        streams.setTiles([tile({ threshold: { op: '>', value: 90 } })])
        broker.send('p1/cpu', 50)
        expect(shown().alert).toBeNull()
        streams.setTiles([tile({ threshold: { op: '>', value: 40 } })])
        expect(shown()).toMatchObject({ alert: { severity: 'warning', text: '> 40' } })
        expect(shown().card!.value.value).toBe('50')
        // The user is looking at it.
        streams.tick()
        expect(alerts).toEqual([])
        broker.send('p1/cpu', 30)
        broker.send('p1/cpu', 45)
        expect(alerts).toEqual(['/cpu 45'])
        streams.setTiles([tile()])
        expect(shown().alert).toBeNull()
    })

    test('that was renamed, moved or shown differently keeps its stream', () => {
        streams.setTiles([tile({ type: 'chart' })])
        broker.send('p1/cpu', 1)
        const before = streams.get('t1')
        streams.setTiles([tile({ type: 'value', title: 'CPU', col: 2 })])
        broker.send('p1/cpu', 2, { timestampNs: 1.001e15 })
        expect(broker.active).toEqual(['p1/cpu'])
        expect(streams.get('t1')).toBe(before)
        expect(shown().card!.line.values).toEqual([1, 2])
    })
})

describe('errors', () => {
    test('show until the next sample, with the last value', () => {
        streams.setTiles([tile()])
        broker.send('p1/cpu', 12)
        const before = changes
        broker.streams.get('p1/cpu')!.errors.next(new Error('connection refused'))
        expect(shown()).toMatchObject({ problem: 'connection refused', ended: false })
        expect(shown().card!.value.value).toBe('12')
        expect(changes).toBeGreaterThan(before)
        broker.send('p1/cpu', 13)
        expect(shown().problem).toBe('')
    })

    test('that end the stream keep their message, and it can be started again', () => {
        streams.setTiles([tile()])
        broker.die('p1/cpu', 'gNMI profile not found')
        expect(shown()).toMatchObject({ problem: 'gNMI profile not found', ended: true, message: '' })
        streams.restart('t1')
        broker.send('p1/cpu', 5)
        expect(shown()).toMatchObject({ problem: '', ended: false })
    })

    test('an end without a reason, and a broker that refuses', () => {
        streams.setTiles([tile()])
        broker.streams.get('p1/cpu')!.data.complete()
        expect(shown()).toMatchObject({ problem: 'The data stream ended', ended: true })
        broker.observe = () => throwError(() => new Error('Unknown source'))
        streams.restart('t1')
        expect(shown()).toMatchObject({ problem: 'Unknown source', ended: true })
    })

    test('an ended stream starts again once its profile was edited, a running one goes on', () => {
        streams.setTiles([tile(), tile({ id: 't2', path: '/memory' })])
        broker.die('p1/cpu', 'The login was refused')
        const running = streams.get('t2')
        streams.restartEdited()
        expect(shown().ended).toBe(true)
        settings = 'b'
        streams.restartEdited()
        expect(shown()).toMatchObject({ ended: false, problem: '' })
        expect(streams.get('t2')).toBe(running)
    })
})

describe('alerts', () => {
    test('a limit is compared with what the tile shows, in its unit: bits per second', () => {
        const start = Date.now()
        const clock = jest.spyOn(Date, 'now')
        streams.setTiles([tile({ path: '/interfaces/interface/state/counters/in-octets', threshold: { op: '>', value: 8e9 } })])
        for (const [i, octets] of [0, 0.9e9, 2.1e9].entries()) {
            clock.mockReturnValue(start + i * 1000)
            broker.send('p1/interfaces/interface/state/counters/in-octets', octets, { path: '/interfaces/interface[name=et-0/0/1]/state/counters/in-octets', timestampNs: (start + i * 1000) * 1e6 })
        }
        clock.mockRestore()
        // 0.9 GB in the first second is 7.2 Gbps, 1.2 GB in the next is 9.6 Gbps.
        expect(alerts).toEqual(['/interfaces/interface[name=et-0/0/1]/state/counters/in-octets 9.60 Gbps'])
        expect(shown().alert!.text).toBe('> 8G')
    })

    test('each interface has its own', () => {
        streams.setTiles([tile({ type: 'chart', path: '/temp', threshold: { op: '>', value: 70 } })])
        broker.send('p1/temp', 75, { path: '/temp[name=cpu0]' })
        broker.send('p1/temp', 40, { path: '/temp[name=cpu1]' })
        broker.send('p1/temp', 76, { path: '/temp[name=cpu0]' })
        expect(alerts).toEqual(['/temp[name=cpu0] 75'])
        broker.send('p1/temp', 80, { path: '/temp[name=cpu1]' })
        expect(alerts).toEqual(['/temp[name=cpu0] 75', '/temp[name=cpu1] 80'])
        expect(shown().alert!.text).toBe('cpu0, cpu1 > 70')
    })

    test('one that came too soon after the last is told later, while it lasts', () => {
        streams.setTiles([tile({ threshold: { op: '>', value: 40 } })])
        told = false
        broker.send('p1/cpu', 50)
        streams.tick()
        expect(alerts).toHaveLength(2)
        told = true
        streams.tick()
        streams.tick()
        broker.send('p1/cpu', 51)
        expect(alerts).toHaveLength(3)
        told = false
        broker.send('p1/cpu', 10)
        streams.tick()
        expect(alerts).toHaveLength(3)
    })

    test('end with the stream and with a deleted path', () => {
        streams.setTiles([tile({ threshold: { op: '>', value: 40 } })])
        broker.send('p1/cpu', 50)
        broker.send('p1/cpu', null, { kind: 'delete' })
        expect(shown()).toMatchObject({ alert: null, message: 'This is no longer sent by the device.' })
        broker.send('p1/cpu', 50)
        expect(shown().alert).not.toBeNull()
        broker.streams.get('p1/cpu')!.data.complete()
        expect(shown().alert).toBeNull()
    })

    test('text and a counter\'s first value have no number to compare', () => {
        streams.setTiles([tile({ path: '/state', threshold: { op: '>', value: 0 } }), tile({ id: 't2', path: '/x/in-octets', threshold: { op: '>', value: 0 } })])
        broker.send('p1/state', 'UP')
        broker.send('p1/x/in-octets', 5e12)
        expect(alerts).toEqual([])
    })
})

test('removed tiles and a closed tab leave no stream open', () => {
    streams.setTiles([tile(), tile({ id: 't2', path: '/memory' })])
    streams.setTiles([tile({ id: 't2', path: '/memory' })])
    expect(broker.active).toEqual(['p1/memory'])
    streams.stopAll()
    expect(broker.active).toEqual([])
})

test('SNMP interfaces get their names, without a tile for them', () => {
    streams.setTiles([tile({ type: 'chart', source: { kind: 'collector', profileId: 'c1' }, path: '/snmp/ifOperStatus' })])
    expect(broker.active).toEqual(['c1/snmp/ifOperStatus', 'c1/snmp/ifName'])
    for (const i of [1, 2]) {
        broker.send('c1/snmp/ifOperStatus', i, { path: `/snmp/ifOperStatus[ifIndex=${i}]` })
        broker.send('c1/snmp/ifName', `et-0/0/${i}`, { path: `/snmp/ifName[ifIndex=${i}]` })
    }
    expect(shown().series.map(s => s.label)).toEqual(['et-0/0/1', 'et-0/0/2'])
    streams.stopAll()
    expect(broker.active).toEqual([])
})

test('editing a copy leaves the saved dashboard alone', () => {
    const saved = { id: 'd', name: 'D', tiles: [tile({ threshold: { op: '>' as const, value: 90 } })] }
    const draft = cloneDashboard(saved)
    draft.tiles[0].threshold!.value = 1
    draft.tiles[0].source.profileId = 'other'
    expect(saved.tiles[0]).toEqual(tile({ threshold: { op: '>', value: 90 } }))
})
