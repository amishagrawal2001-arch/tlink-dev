import { EventEmitter } from 'events'
import { Subject } from 'rxjs'
import { GnmiProfile } from '../src/api'
import { GnmiLoginService } from '../src/services/login.service'
import * as reconnect from '../src/services/reconnect'
import { GnmiTelemetryBroker, widerPath } from '../src/services/telemetryBroker.service'

jest.mock('@angular/core', () => ({ Injectable: () => () => undefined }))

const REF = { kind: 'gnmi' as const, profileId: 'gnmi:1' }
const COUNTERS = '/interfaces/interface/state/counters'
const MEMORY = '/system/memory/state'
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
/** Until what was asked for has been gathered and started. */
// A good deal more than the 100 ms in which subscriptions are gathered: the computer may be busy.
const settle = () => wait(180)

describe('GnmiTelemetryBroker', () => {
    let saved: any[]
    let started: { target: GnmiProfile, handle: any, paths: string[], names: string[] }[]
    let broker: GnmiTelemetryBroker
    let changed: Subject<void>
    const watching: { unsubscribe: () => void }[] = []
    afterEach(() => {
        watching.splice(0).forEach(s => s.unsubscribe());
        [...(broker as any).connections.values()].forEach(c => c.watch?.stop())
    })

    beforeEach(() => {
        saved = [{ id: 'gnmi:1', type: 'gnmi', name: 'lab', options: { host: 'switch-1' } }]
        started = []
        changed = new Subject<void>()
        const start = (target: GnmiProfile, streams: { name: string, path: string }[]) => {
            const handle: any = new EventEmitter()
            handle.ended = new Promise<void>(resolve => { handle.kill = jest.fn(() => { setTimeout(resolve, 5) }) })
            started.push({ target, handle, paths: streams.map(x => x.path), names: streams.map(x => x.name) })
            return handle
        }
        const gnmi = { stream: start, once: (target: GnmiProfile, path: string) => start(target, [{ name: 'default', path }]) }
        const profiles = { getProfiles: async () => saved, getConfigProxyForProfile: (p: any) => ({ ...p, options: { port: 32767, ...p.options } }) }
        broker = new GnmiTelemetryBroker(gnmi as any, profiles as any, { withLogin: async (p: GnmiProfile) => p } as any, { changed$: changed } as any)
    })

    test('every value keeps its own path', async () => {
        const got: any[] = []
        const sub = broker.observe(REF, COUNTERS).subscribe(s => got.push(s))
        await settle()
        for (const name of ['et-0/0/1', 'et-0/0/2']) {
            started[0].handle.emit('notification', { path: `/interfaces/interface[name=${name}]/state/counters/in-octets`, timestampNs: 1, value: 5, kind: 'update', target: 'lab' }, started[0].names[0])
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

    test('two watchers of a path get the same values, until the last one leaves', async () => {
        const a = broker.observe(REF, COUNTERS).subscribe()
        const b = broker.observe(REF, COUNTERS).subscribe()
        await settle()
        expect(started).toHaveLength(1)
        a.unsubscribe()
        await wait(700)
        expect(started[0].handle.kill).not.toHaveBeenCalled()
        b.unsubscribe()
        await wait(700)
        expect(started[0].handle.kill).toHaveBeenCalledTimes(1)
    })

    test('no process is started for a tab that is closed again', async () => {
        const slow: { go: (list: any[]) => void } = { go: () => null };
        (broker as any).profiles.getProfiles = () => new Promise(resolve => { slow.go = resolve })
        broker.observe(REF, COUNTERS).subscribe().unsubscribe()
        await wait(700)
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
        await wait(450)
        expect(started).toHaveLength(1)

        saved = [{ ...saved[0], options: { host: 'switch-2' } }]
        changed.next()
        changed.next()
        await wait(450)
        expect(started.map(s => s.target.options.host)).toEqual(['switch-1', 'switch-2'])
        expect(started[0].handle.kill).toHaveBeenCalledTimes(1)
        // The old one still ends, and says nothing any more.
        started[0].handle.emit('error', new Error('killed'))
        started[0].handle.emit('close', 1)
        started[1].handle.emit('notification', { path: COUNTERS, timestampNs: 1, value: 5, kind: 'update', target: 'lab' }, started[1].names[0])
        expect(got).toHaveLength(1)
        expect(ended).toBe(false)
    })

    describe('one connection for all streams of a device', () => {
        const value = (i: number, name: string, path: string) => started[i].handle.emit('notification', { path, timestampNs: 1, value: 5, kind: 'update', target: 'lab' }, name)

        test('each gets its own values, and errors', async () => {
            const got: Record<string, any[]> = { a: [], b: [] }
            const errors: Record<string, string[]> = { a: [], b: [] }
            broker.observe(REF, COUNTERS).subscribe(s => got.a.push(s.path))
            broker.observe({ ...REF, sampleIntervalSec: 60 }, MEMORY).subscribe(s => got.b.push(s.path))
            broker.observeErrors(REF, COUNTERS).subscribe(e => errors.a.push(e.message))
            broker.observeErrors({ ...REF, sampleIntervalSec: 60 }, MEMORY).subscribe(e => errors.b.push(e.message))
            await settle()
            expect(started.map(s => s.paths)).toEqual([[COUNTERS, MEMORY]])
            value(0, started[0].names[1], MEMORY + '/used')
            started[0].handle.emit('error', Object.assign(new Error('try later'), { 'transient': true }), started[0].names[0])
            started[0].handle.emit('error', Object.assign(new Error('lost'), { 'transient': true }))
            expect(got).toEqual({ a: [], b: [MEMORY + '/used'] })
            expect(errors).toEqual({ a: ['try later', 'lost'], b: ['lost'] })
        })

        test('one more or one fewer: the old connection is closed before the new one opens', async () => {
            broker.observe(REF, COUNTERS).subscribe()
            await settle()
            let closed: () => void = () => null
            started[0].handle.ended = new Promise<void>(resolve => { closed = resolve })
            const sub = broker.observe(REF, MEMORY).subscribe()
            await settle()
            expect(started[0].handle.kill).toHaveBeenCalledTimes(1)
            expect(started).toHaveLength(1)
            closed()
            await wait(5)
            expect(started[1].paths).toEqual([COUNTERS, MEMORY])
            sub.unsubscribe()
            await wait(700)
            expect(started.map(s => s.paths)).toEqual([[COUNTERS], [COUNTERS, MEMORY], [COUNTERS]])
        })

        test('a path the device doesn\'t have ends alone', async () => {
            const ended: string[] = []
            broker.observe(REF, COUNTERS).subscribe({ complete: () => ended.push('counters') })
            broker.observe(REF, '/no/such').subscribe({ complete: () => ended.push('no') })
            await settle()
            started[0].handle.emit('error', new Error('not supported'), started[0].names[1])
            await settle()
            expect(ended).toEqual(['no'])
            // Without it, or gnmic would ask for it every few seconds.
            expect(started.map(s => s.paths)).toEqual([[COUNTERS, '/no/such'], [COUNTERS]])
        })

        test('a refused login ends them all, and isn\'t tried again', async () => {
            const errors: string[] = []
            for (const path of [COUNTERS, MEMORY]) {
                broker.observe(REF, path).subscribe()
                broker.observeErrors(REF, path).subscribe(e => errors.push(e.message))
            }
            await settle()
            started[0].handle.emit('error', Object.assign(new Error('refused'), { login: true }), started[0].names[0])
            await settle()
            expect(errors).toEqual(['refused', 'refused'])
            expect(started[0].handle.kill).toHaveBeenCalledTimes(1)
            expect(started).toHaveLength(1)
        })

        test('two devices have one each', async () => {
            saved.push({ id: 'gnmi:2', type: 'gnmi', name: 'lab 2', options: { host: 'switch-2' } })
            broker.observe(REF, COUNTERS).subscribe()
            broker.observe({ ...REF, profileId: 'gnmi:2' }, COUNTERS).subscribe()
            await settle()
            expect(started.map(s => s.target.options.host)).toEqual(['switch-1', 'switch-2'])
        })

        test('a deleted target goes on, also with one more path', async () => {
            broker.observe(REF, COUNTERS).subscribe()
            await settle()
            saved = []
            changed.next()
            await wait(450)
            expect(started).toHaveLength(1)
            broker.observe(REF, MEMORY).subscribe()
            await settle()
            expect(started[1]).toMatchObject({ paths: [COUNTERS, MEMORY], target: { options: { host: 'switch-1' } } })
        })
    })

    describe('a device that refuses a single value', () => {
        const LEAF = COUNTERS + '/in-octets'
        const ref = { ...REF, sampleIntervalSec: 1 }
        const refusal = () => Object.assign(new Error('Unsupported subscription path'), { badPath: true })
        const of = (name: string, leaf: string) => `/interfaces/interface[name=${name}]/state/counters/${leaf}`
        const send = (i: number, path: string) => started[i].handle.emit('notification', { path, timestampNs: 1, value: 5, kind: 'update', target: 'lab' }, started[i].names[0])
        const watch = (path: string, r: any = ref) => {
            const seen = { paths: [] as string[], errors: [] as string[], ended: false }
            watching.push(broker.observe(r, path).subscribe({ next: s => seen.paths.push(s.path!), complete: () => { seen.ended = true } }))
            broker.observeErrors(r, path).subscribe(e => seen.errors.push(e.message))
            return seen
        }

        test('is asked for all around it, and only that value is passed on', async () => {
            const got = watch(LEAF)
            await settle()
            started[0].handle.emit('error', refusal(), started[0].names[0])
            await settle()
            expect(started.map(s => s.paths)).toEqual([[LEAF], [COUNTERS]])
            send(1, of('et-0/0/1', 'in-pkts'))
            send(1, of('et-0/0/1', 'in-octets'))
            expect(got).toEqual({ paths: [of('et-0/0/1', 'in-octets')], errors: [], ended: false })
            expect(broker.pathsOf(REF.profileId)).toEqual([of('et-0/0/1', 'in-pkts'), of('et-0/0/1', 'in-octets')])
        })

        test('two values of one group take one stream, and it is remembered', async () => {
            const a = watch(LEAF)
            await settle()
            started[0].handle.emit('error', refusal(), started[0].names[0])
            await settle()
            const b = watch(COUNTERS + '/out-octets')
            const all = watch(COUNTERS)
            await settle()
            started[2].handle.emit('error', refusal(), started[2].names[1])
            await settle()
            expect(started.map(s => s.paths)).toEqual([[LEAF], [COUNTERS], [COUNTERS, COUNTERS + '/out-octets'], [COUNTERS]])
            send(3, of('et-0/0/1', 'in-octets'))
            send(3, of('et-0/0/1', 'out-octets'))
            expect([a, b, all].map(x => x.paths.length)).toEqual([1, 1, 2])
            // Another watcher of the same value, later.
            const later = watch(LEAF, { ...ref, sampleIntervalSec: 60 })
            await settle()
            expect(started[4].paths).toEqual([COUNTERS, COUNTERS])
            expect(later.errors).toEqual([])
        })

        test('says what the device said when that doesn\'t help either', async () => {
            const got = watch(LEAF)
            await settle()
            started[0].handle.emit('error', refusal(), started[0].names[0])
            await settle()
            started[1].handle.emit('error', Object.assign(new Error('nor this'), { badPath: true }), started[1].names[0])
            expect(got).toEqual({ paths: [], errors: ['Unsupported subscription path'], ended: true })
        })

        test('says so too when the value isn\'t among what comes', async () => {
            const got = watch(COUNTERS + '/no-such')
            await settle()
            started[0].handle.emit('error', refusal(), started[0].names[0])
            await settle()
            jest.useFakeTimers()
            try {
                send(1, of('et-0/0/1', 'in-octets'))
                await jest.advanceTimersByTimeAsync(6900)
                expect(got.ended).toBe(false)
                await jest.advanceTimersByTimeAsync(200)
                expect(got).toEqual({ paths: [], errors: ['Unsupported subscription path'], ended: true })
            } finally {
                jest.useRealTimers()
            }
        })

        test('ONCE asks again by itself', async () => {
            const once = { ...REF, mode: 'ONCE' as const }
            const got = watch(LEAF, once)
            const none = watch(COUNTERS + '/no-such', once)
            await settle()
            for (const i of [0, 1]) { started[i].handle.emit('error', refusal()) }
            expect(started.map(s => s.paths[0])).toEqual([LEAF, COUNTERS + '/no-such', COUNTERS, COUNTERS])
            for (const i of [0, 1]) { started[i].handle.emit('close', 1) }
            for (const i of [2, 3]) {
                send(i, of('et-0/0/1', 'in-octets'))
                started[i].handle.emit('close', 0)
            }
            expect(got).toEqual({ paths: [of('et-0/0/1', 'in-octets')], errors: [], ended: true })
            expect(none).toEqual({ paths: [], errors: ['Unsupported subscription path'], ended: true })
        })

        test('never asks for a whole model', () => {
            expect(widerPath('/interfaces/interface[name=et-0/0/1]/state/counters/in-octets')).toBe('/interfaces/interface[name=et-0/0/1]/state/counters')
            expect(widerPath('/system/state/hostname')).toBeNull()
            expect(widerPath('/interfaces')).toBeNull()
        })
    })

    describe('a device that was away', () => {
        const away = { transient: true, lost: true }
        let up: boolean
        beforeEach(() => {
            jest.useFakeTimers()
            up = true
            jest.spyOn(reconnect, 'answers').mockImplementation(async () => up)
        })
        afterEach(() => {
            jest.restoreAllMocks()
            jest.useRealTimers()
        })

        test('gets a new process as soon as it answers, and those who watch notice nothing', async () => {
            const got: any[] = []
            let ended = false
            watching.push(broker.observe(REF, COUNTERS).subscribe({ next: s => got.push(s), complete: () => { ended = true } }))
            await jest.advanceTimersByTimeAsync(200)
            up = false
            started[0].handle.emit('error', Object.assign(new Error('The connection was lost.'), away), started[0].names[0])
            await jest.advanceTimersByTimeAsync(120_000)
            expect(started).toHaveLength(1)
            up = true
            await jest.advanceTimersByTimeAsync(5200)
            expect(started).toHaveLength(2)
            expect(started[0].handle.kill).toHaveBeenCalledTimes(1)
            started[1].handle.emit('notification', { path: COUNTERS, timestampNs: 1, value: 5, kind: 'update', target: 'lab' }, started[1].names[0])
            expect(got).toHaveLength(1)
            expect(ended).toBe(false)
            await jest.advanceTimersByTimeAsync(120_000)
            expect(started).toHaveLength(2)
        })

        test('isn\'t asked again when it refuses the login', async () => {
            broker.observe(REF, COUNTERS).subscribe()
            await jest.advanceTimersByTimeAsync(200)
            up = false
            started[0].handle.emit('error', Object.assign(new Error('The connection was lost.'), away), started[0].names[0])
            await jest.advanceTimersByTimeAsync(10_000)
            started[0].handle.emit('error', Object.assign(new Error('The device refused the login.'), { transient: false, login: true }))
            up = true
            await jest.advanceTimersByTimeAsync(300_000)
            expect(started).toHaveLength(1)
        })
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
    const service = (profiles: any[], load = (p: any) => p.options.password ?? null) => new GnmiLoginService(
        { store: { profiles } } as any,
        { getConfigProxyForProfile: (p: any) => p } as any,
        { loadPassword: async (p: any) => load(p) } as any,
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

    test('a password the keychain keeps back is not called missing', async () => {
        const s = service([ssh('lab-spine-1', 'encrypted:abc')], () => null)
        await expect(s.withLogin(target({}))).rejects.toThrow(/can't read the saved password.*keychain refused access/)
    })

    test('stays out of it when not asked', async () => {
        // Not even what is still saved.
        const none = (await service([ssh('lab-spine-1', 'pw')]).withLogin(target({ noLogin: true, username: 'me', password: 'old' }))).options
        expect([none.host, none.username, none.password]).toEqual(['lab-spine-1', undefined, undefined])
        const own = target({ useSshLogin: false, username: 'me' })
        expect(await service([ssh('lab-spine-1', 'pw')]).withLogin(own)).toBe(own)
    })
})
