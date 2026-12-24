import { EMPTY, Observable, Subject, throwError } from 'rxjs'
import { DashboardTile } from '../src/api'
import { TileStreams } from '../src/util/tileStreams'
import { cloneDashboard } from '../src/util/layout'
import { evaluateThreshold } from '../src/util/threshold'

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

    send (key: string, value: unknown): void {
        this.streams.get(key)!.data.next({ timestampNs: 1e15, value, kind: 'update' })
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
let alerts: number[]
let changes: number
let streams: TileStreams
beforeEach(() => {
    broker = new FakeBroker()
    alerts = []
    changes = 0
    streams = new TileStreams(broker as any, () => { changes++ }, (_tile, value) => { alerts.push(value) })
})

describe('an edited tile', () => {
    test('shows its new path, and lets go of the old one', () => {
        streams.setTiles([tile()])
        broker.send('p1/cpu', 12)
        streams.setTiles([tile({ path: '/memory' })])
        expect(broker.active).toEqual(['p1/memory'])
        expect(streams.get('t1')!.latest).toBeNull()
        broker.send('p1/memory', 70)
        expect(streams.get('t1')!.latest).toBe(70)
    })

    test('shows its new device', () => {
        streams.setTiles([tile()])
        streams.setTiles([tile({ source: { kind: 'gnmi', profileId: 'p2' } })])
        expect(broker.active).toEqual(['p2/cpu'])
    })

    test('uses its new threshold at once, and keeps its data', () => {
        streams.setTiles([tile({ threshold: { op: '>', value: 90 } })])
        broker.send('p1/cpu', 50)
        expect(streams.get('t1')!.alertActive).toBe(false)
        streams.setTiles([tile({ threshold: { op: '>', value: 40 } })])
        expect(streams.get('t1')!).toMatchObject({ latest: 50, alertActive: true })
        expect(alerts).toEqual([])
        broker.send('p1/cpu', 30)
        broker.send('p1/cpu', 45)
        expect(alerts).toEqual([45])
        streams.setTiles([tile()])
        expect(streams.get('t1')!.alertActive).toBe(false)
    })

    test('that was only renamed or moved keeps its stream', () => {
        streams.setTiles([tile({ type: 'chart' })])
        broker.send('p1/cpu', 1)
        streams.setTiles([tile({ type: 'chart', title: 'CPU', col: 2 })])
        broker.send('p1/cpu', 2)
        expect(broker.active).toEqual(['p1/cpu'])
        expect(streams.get('t1')!.samples.map(x => x.v)).toEqual([1, 2])
    })
})

describe('errors', () => {
    test('show until the next sample, with the last value', () => {
        streams.setTiles([tile()])
        broker.send('p1/cpu', 12)
        const before = changes
        broker.streams.get('p1/cpu')!.errors.next(new Error('connection refused'))
        expect(streams.get('t1')!).toMatchObject({ error: 'connection refused', ended: false, latest: 12 })
        expect(changes).toBeGreaterThan(before)
        broker.send('p1/cpu', 13)
        expect(streams.get('t1')!.error).toBeNull()
    })

    test('that end the stream keep their message, and it can be started again', () => {
        streams.setTiles([tile()])
        broker.die('p1/cpu', 'gNMI profile not found')
        expect(streams.get('t1')!).toMatchObject({ error: 'gNMI profile not found', ended: true })
        streams.restart('t1')
        broker.send('p1/cpu', 5)
        expect(streams.get('t1')!).toMatchObject({ error: null, ended: false, latest: 5 })
    })

    test('an end without a reason, and a broker that refuses', () => {
        streams.setTiles([tile()])
        broker.streams.get('p1/cpu')!.data.complete()
        expect(streams.get('t1')!).toMatchObject({ error: 'The data stream ended', ended: true })
        broker.observe = () => throwError(() => new Error('Unknown source'))
        streams.restart('t1')
        expect(streams.get('t1')!).toMatchObject({ error: 'Unknown source', ended: true })
    })
})

test('removed tiles and a closed tab leave no stream open', () => {
    streams.setTiles([tile(), tile({ id: 't2', path: '/memory' })])
    streams.setTiles([tile({ id: 't2', path: '/memory' })])
    expect(broker.active).toEqual(['p1/memory'])
    streams.stopAll()
    expect(broker.active).toEqual([])
})

test('charts keep the last 60 numbers and skip text; empty text is not zero', () => {
    streams.setTiles([tile({ type: 'chart' }), tile({ id: 't2', path: '/state' })])
    for (let i = 0; i < 70; i++) { broker.send('p1/cpu', String(i)) }
    broker.send('p1/cpu', 'UP')
    expect(streams.get('t1')!.samples.map(x => x.v)).toEqual(Array.from({ length: 60 }, (_, i) => i + 10))
    broker.send('p1/state', '')
    expect(streams.get('t2')!.latest).toBe('')
})

test('a threshold without a number never alerts', () => {
    expect(evaluateThreshold(5, { op: '>', value: null as any })).toBe(false)
    expect(evaluateThreshold(5, { op: '>', value: 4 })).toBe(true)
})

test('editing a copy leaves the saved dashboard alone', () => {
    const saved = { id: 'd', name: 'D', tiles: [tile({ threshold: { op: '>' as const, value: 90 } })] }
    const draft = cloneDashboard(saved)
    draft.tiles[0].threshold!.value = 1
    draft.tiles[0].source.profileId = 'other'
    expect(saved.tiles[0]).toEqual(tile({ threshold: { op: '>', value: 90 } }))
})
