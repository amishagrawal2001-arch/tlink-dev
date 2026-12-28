import { EventEmitter } from 'events'
import { Subject } from 'rxjs'
import { GnmiProfile } from '../src/api'
import { GnmiLoginService } from '../src/services/login.service'
import { GnmiTelemetryBroker } from '../src/services/telemetryBroker.service'

jest.mock('@angular/core', () => ({ Injectable: () => () => undefined }))

const REF = { kind: 'gnmi' as const, profileId: 'gnmi:1' }
const COUNTERS = '/interfaces/interface/state/counters'
const settle = () => new Promise(resolve => setTimeout(resolve, 5))

describe('GnmiTelemetryBroker', () => {
    let saved: any[]
    let started: { target: GnmiProfile, handle: any }[]
    let broker: GnmiTelemetryBroker
    let changed: Subject<void>

    beforeEach(() => {
        saved = [{ id: 'gnmi:1', type: 'gnmi', name: 'lab', options: { host: 'switch-1' } }]
        started = []
        changed = new Subject<void>()
        const gnmi = { subscribe: (target: GnmiProfile) => {
            const handle: any = new EventEmitter()
            handle.kill = jest.fn()
            started.push({ target, handle })
            return handle
        } }
        const profiles = { getProfiles: async () => saved, getConfigProxyForProfile: (p: any) => ({ ...p, options: { port: 32767, ...p.options } }) }
        broker = new GnmiTelemetryBroker(gnmi as any, profiles as any, { withLogin: async (p: GnmiProfile) => p } as any, { changed$: changed } as any)
    })

    test('every value keeps its own path', async () => {
        const got: any[] = []
        const sub = broker.observe(REF, COUNTERS).subscribe(s => got.push(s))
        await settle()
        for (const name of ['et-0/0/1', 'et-0/0/2']) {
            started[0].handle.emit('notification', { path: `/interfaces/interface[name=${name}]/state/counters/in-octets`, timestampNs: 1, value: 5, kind: 'update', target: 'lab' })
        }
        expect(got.map(s => s.path)).toEqual(['/interfaces/interface[name=et-0/0/1]/state/counters/in-octets', '/interfaces/interface[name=et-0/0/2]/state/counters/in-octets'])
        sub.unsubscribe()
    })

    test('the defaults of the profile\'s group apply', async () => {
        const sub = broker.observe(REF, COUNTERS).subscribe()
        await settle()
        expect(started[0].target.options.port).toBe(32767)
        sub.unsubscribe()
    })

    test('a target that isn\'t saved works while its tab is open', async () => {
        const forget = broker.registerProfile('gnmi:unsaved:1', { name: 'quick', options: { host: 'switch-2' } } as GnmiProfile)
        const sub = broker.observe({ ...REF, profileId: 'gnmi:unsaved:1' }, COUNTERS).subscribe()
        await settle()
        expect(started[0].target.options.host).toBe('switch-2')
        sub.unsubscribe()
        forget()
        const errors: string[] = []
        const again = broker.observe({ ...REF, profileId: 'gnmi:unsaved:1' }, COUNTERS).subscribe()
        broker.observeErrors({ ...REF, profileId: 'gnmi:unsaved:1' }, COUNTERS + '/x').subscribe()
        await settle()
        again.unsubscribe()
        broker.observe({ ...REF, profileId: 'gone' }, COUNTERS).subscribe()
        broker.observeErrors({ ...REF, profileId: 'gone' }, COUNTERS).subscribe(e => errors.push(e.message))
        await settle()
        expect(errors).toEqual(['This gNMI target isn\'t among the saved profiles any more'])
    })

    test('two watchers share one process, which ends after the last one', async () => {
        const a = broker.observe(REF, COUNTERS).subscribe()
        const b = broker.observe(REF, COUNTERS).subscribe()
        await settle()
        expect(started).toHaveLength(1)
        a.unsubscribe()
        await new Promise(resolve => setTimeout(resolve, 600))
        expect(started[0].handle.kill).not.toHaveBeenCalled()
        b.unsubscribe()
        await new Promise(resolve => setTimeout(resolve, 600))
        expect(started[0].handle.kill).toHaveBeenCalledTimes(1)
    })

    test('no process is started for a tab that is closed again', async () => {
        const slow: { go: (list: any[]) => void } = { go: () => null };
        (broker as any).profiles.getProfiles = () => new Promise(resolve => { slow.go = resolve })
        broker.observe(REF, COUNTERS).subscribe().unsubscribe()
        await new Promise(resolve => setTimeout(resolve, 600))
        slow.go(saved)
        await settle()
        expect(started).toHaveLength(0)
    })

    test('POLL asks again after its interval, until nobody watches', async () => {
        jest.useFakeTimers()
        try {
            const sub = broker.observe({ ...REF, mode: 'POLL', sampleIntervalSec: 5 }, COUNTERS).subscribe()
            await jest.advanceTimersByTimeAsync(10)
            started[0].handle.emit('close', 0)
            await jest.advanceTimersByTimeAsync(4900)
            expect(started).toHaveLength(1)
            await jest.advanceTimersByTimeAsync(200)
            expect(started).toHaveLength(2)
            started[1].handle.emit('close', 0)
            sub.unsubscribe()
            await jest.advanceTimersByTimeAsync(20_000)
            expect(started).toHaveLength(2)
        } finally {
            jest.useRealTimers()
        }
    })

    test('an edited target starts again with what it says now; a star doesn\'t', async () => {
        const got: any[] = []
        let ended = false
        broker.observe(REF, COUNTERS).subscribe({ next: s => got.push(s), complete: () => { ended = true } })
        await settle()
        saved = [{ ...saved[0], options: { host: 'switch-1', starredPaths: ['/a'] } }]
        changed.next()
        await new Promise(resolve => setTimeout(resolve, 350))
        expect(started).toHaveLength(1)

        saved = [{ ...saved[0], options: { host: 'switch-2' } }]
        changed.next()
        changed.next()
        await new Promise(resolve => setTimeout(resolve, 350))
        expect(started.map(s => s.target.options.host)).toEqual(['switch-1', 'switch-2'])
        expect(started[0].handle.kill).toHaveBeenCalledTimes(1)
        // The old one still ends, and says nothing any more.
        started[0].handle.emit('error', new Error('killed'))
        started[0].handle.emit('close', 1)
        started[1].handle.emit('notification', { path: COUNTERS, timestampNs: 1, value: 5, kind: 'update', target: 'lab' })
        expect(got).toHaveLength(1)
        expect(ended).toBe(false)
    })

    test('the end of an old process leaves its successor alone', async () => {
        broker.observe(REF, COUNTERS).subscribe()
        await settle()
        started[0].handle.emit('error', new Error('exited'))
        const got: any[] = []
        broker.observe(REF, COUNTERS).subscribe(s => got.push(s))
        await settle()
        started[0].handle.emit('close', 1)
        broker.observe(REF, COUNTERS).subscribe()
        await settle()
        expect(started).toHaveLength(2)
    })
})

describe('GnmiLoginService', () => {
    const target = (options: object): GnmiProfile => ({ name: 'lab', options: { host: 'lab-spine-1', useSshLogin: true, ...options } }) as GnmiProfile
    const service = (profiles: any[]) => new GnmiLoginService(
        { store: { profiles } } as any,
        { getConfigProxyForProfile: (p: any) => p } as any,
        { loadPassword: async (p: any) => p.options.password ?? null } as any,
    )
    const ssh = (host: string, password?: string) => ({ type: 'ssh', name: `ssh ${host}`, options: { host, user: 'tester', password } })

    test('uses the SSH login of the same host, also under its full name', async () => {
        const s = service([ssh('lab-spine-10', 'no'), ssh('lab-spine-1.example.net', 'pw')])
        expect((await s.withLogin(target({}))).options).toMatchObject({ host: 'lab-spine-1', username: 'tester', password: 'pw' })
        expect(s.sshProfileFor(target({ host: 'lab-spine-2' }))).toBeNull()
    })

    test('addresses only match as a whole', () => {
        const s = service([ssh('10.0.0.1', 'pw')])
        expect(s.sshProfileFor(target({ host: '10.0.0' }))).toBeNull()
        expect(s.sshProfileFor(target({ host: '10.0.0.1' }))?.name).toBe('ssh 10.0.0.1')
    })

    test('says what is missing', async () => {
        await expect(service([]).withLogin(target({}))).rejects.toThrow(/No SSH profile has the host lab-spine-1/)
        await expect(service([ssh('lab-spine-1')]).withLogin(target({}))).rejects.toThrow(/has no saved password/)
    })

    test('stays out of it when not asked', async () => {
        const own = target({ useSshLogin: false, username: 'me' })
        expect(await service([ssh('lab-spine-1', 'pw')]).withLogin(own)).toBe(own)
    })
})
