import { EventEmitter } from 'events'
import { Subject } from 'rxjs'
import { ConfigService, PathedSample, ProfilesService } from 'tlink-core'
import { CollectorProfile } from '../src/api'
import { CollectorTelemetryBroker } from '../src/services/telemetryBroker.service'
import { CollectorPathCatalogService } from '../src/services/pathCatalog.service'

jest.mock('@angular/core', () => ({ Injectable: () => (c: unknown) => c }))

const later = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
const REF = { kind: 'collector' as const, profileId: 'c1' }

class FakeSource extends EventEmitter {
    started: CollectorProfile[] = []
    stopped = 0
    fail = ''
    start (profile: CollectorProfile): any {
        if (this.fail) { throw new Error(this.fail) }
        this.started.push(JSON.parse(JSON.stringify(profile)))
        const handle = new EventEmitter() as any
        handle.stop = () => { this.stopped++ }
        this.last = handle
        return handle
    }
    last: any
    sample (path: string, value: unknown): void {
        this.last.emit('sample', { timestampNs: 1, path, value, kind: 'update' })
    }
}

describe('CollectorTelemetryBroker', () => {
    const changed = new Subject<void>()
    let saved: any[] = []
    let snmp: FakeSource
    let mock: FakeSource
    let broker: CollectorTelemetryBroker
    const DEFAULTS = { source: 'mock', scrapeIntervalSec: 10 }
    const profiles = {
        getProfiles: async () => saved,
        getConfigProxyForProfile: (p: any) => ({ ...p, options: { ...DEFAULTS, ...p.options } }),
    } as unknown as ProfilesService

    beforeEach(() => {
        snmp = new FakeSource()
        mock = new FakeSource()
        saved = [{ id: 'c1', type: 'collector', name: 'one', options: { source: 'snmp', snmpHost: 'a' } }]
        broker = new CollectorTelemetryBroker({ changed$: changed } as unknown as ConfigService, profiles, mock as any, mock as any, mock as any, snmp as any)
    })

    it('starts a profile with its defaults, once for all who watch', async () => {
        const got: PathedSample[] = []
        const subs = [broker.observeAll(REF).subscribe(s => got.push(s)), broker.observe(REF, '/a').subscribe()]
        await later(0)
        expect(snmp.started).toHaveLength(1)
        expect(snmp.started[0].options).toMatchObject({ snmpHost: 'a', scrapeIntervalSec: 10 })
        snmp.sample('/a', 1)
        expect(got).toHaveLength(1)
        subs.forEach(s => s.unsubscribe())
        await later(600)
        expect(snmp.stopped).toBe(1)
    })

    it('knows a profile that isn\'t saved, and one whose source is the default', async () => {
        const forget = broker.registerProfile('q', { id: '', name: 'quick', options: DEFAULTS } as unknown as CollectorProfile)
        broker.observeAll({ ...REF, profileId: 'q' }).subscribe()
        saved.push({ id: 'c2', type: 'collector', name: 'two', options: {} })
        broker.observeAll({ ...REF, profileId: 'c2' }).subscribe()
        await later(0)
        expect(mock.started.map(p => p.name)).toEqual(['quick', 'two'])
        forget()
    })

    it('gives the last values to those who join later', async () => {
        broker.observeAll(REF).subscribe()
        await later(0)
        snmp.sample('/a', 1)
        snmp.sample('/a', 2)
        const values: unknown[] = []
        broker.observe(REF, '/a').subscribe(s => values.push(s.value))
        broker.observeAll(REF).subscribe(s => values.push([s.path, s.value]))
        expect(values).toEqual([2, ['/a', 2]])
    })

    it('a path without its labels gives every series of the metric, and no other metric', async () => {
        const got: string[] = []
        broker.observeAll(REF).subscribe()
        await later(0)
        snmp.sample('/x/load[cpu=0]', 1)
        broker.observe(REF, '/x/load').subscribe(s => got.push(`${s.path}=${s.value}`))
        snmp.sample('/x/load[cpu=1]', 2)
        snmp.sample('/x/load_total', 3)
        snmp.sample('/x/load', 4)
        expect(got).toEqual(['/x/load[cpu=0]=1', '/x/load[cpu=1]=2', '/x/load=4'])
    })

    it('says a problem once, and that it is over', async () => {
        const problems: (string | null)[] = []
        broker.observeAll(REF).subscribe()
        broker.observeProblem(REF).subscribe(e => problems.push(e?.message ?? null))
        await later(0)
        for (const m of ['no answer', 'no answer']) { snmp.last.emit('error', new Error(m)) }
        snmp.last.emit('good')
        snmp.last.emit('good')
        expect(problems.slice(-2)).toEqual(['no answer', null])
        expect(problems.filter(Boolean)).toHaveLength(1)
    })

    it('an edit starts the source anew; a star doesn\'t', async () => {
        broker.observeAll(REF).subscribe()
        await later(0)
        saved = [{ ...saved[0], options: { ...saved[0].options, starredPaths: ['/a'] } }]
        changed.next()
        await later(350)
        expect(snmp.started).toHaveLength(1)
        saved = [{ ...saved[0], options: { ...saved[0].options, snmpHost: 'b' } }]
        changed.next()
        await later(350)
        expect(snmp.started.map(p => p.options.snmpHost)).toEqual(['a', 'b'])
        expect(snmp.stopped).toBe(1)
    })

    it('a source that can\'t start says why, and works once the profile is right', async () => {
        snmp.fail = 'needs an address'
        const problems: (string | null)[] = []
        const got: unknown[] = []
        broker.observeAll(REF).subscribe(s => got.push(s.value))
        broker.observeProblem(REF).subscribe(e => problems.push(e?.message ?? null))
        await later(0)
        expect(problems.pop()).toBe('needs an address')
        snmp.fail = ''
        saved = [{ ...saved[0], options: { source: 'snmp', snmpHost: 'right' } }]
        changed.next()
        await later(350)
        snmp.sample('/a', 5)
        expect(problems.pop()).toBeNull()
        expect(got).toEqual([5])
    })

    it('nothing starts for a tab that was closed at once', async () => {
        jest.spyOn(profiles, 'getProfiles').mockImplementationOnce(async () => {
            await later(700)
            return saved
        })
        broker.observeAll(REF).subscribe().unsubscribe()
        await later(800)
        expect(snmp.started).toHaveLength(0)
    })

    it('the catalog has the paths of a running source at once, and else the reason', async () => {
        const catalog = new CollectorPathCatalogService(profiles, broker)
        broker.observeAll(REF).subscribe()
        await later(0)
        snmp.sample('/a', 1)
        snmp.sample('/b', 1)
        expect(await catalog.observedFor('c1', 5000)).toEqual(['/a', '/b'])
        mock.fail = 'no URL'
        saved.push({ id: 'c2', type: 'collector', name: 'two', options: {} })
        await expect(catalog.observedFor('c2', 5000)).rejects.toThrow('no URL')
    })
})
