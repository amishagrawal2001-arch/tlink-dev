import { floatOf, getArgs, joinGnmiPath, leavesOf, notificationsFromEvent, parseGetResponse, streamsConfig } from '../src/services/gnmicOutput'

describe('joinGnmiPath', () => {
    it('puts exactly one slash between prefix and path', () => {
        expect(joinGnmiPath('/interfaces', 'interface[name=eth0]/state')).toBe('/interfaces/interface[name=eth0]/state')
        expect(joinGnmiPath('/interfaces/', '/interface')).toBe('/interfaces/interface')
    })

    it('roots a path without a prefix and keeps a prefix without a path', () => {
        expect(joinGnmiPath('', 'system/state/hostname')).toBe('/system/state/hostname')
        expect(joinGnmiPath('/system', '')).toBe('/system')
        expect(joinGnmiPath('', '')).toBe('/')
    })
})

describe('notificationsFromEvent', () => {
    it('reads updates under a prefix (--format json)', () => {
        const { sync, notifications } = notificationsFromEvent({
            timestamp: 1700000000000000000,
            prefix: 'interfaces/interface[name=Ethernet1]',
            updates: [
                { Path: 'state/counters/in-octets', values: { 'state/counters/in-octets': 1234 } },
                { Path: 'state/oper-status', values: { 'state/oper-status': 'UP' } },
            ],
        }, 'r1')
        expect(sync).toBe(false)
        expect(notifications).toEqual([
            { timestampNs: 1700000000000000000, path: '/interfaces/interface[name=Ethernet1]/state/counters/in-octets', value: 1234, kind: 'update', target: 'r1' },
            { timestampNs: 1700000000000000000, path: '/interfaces/interface[name=Ethernet1]/state/oper-status', value: 'UP', kind: 'update', target: 'r1' },
        ])
    })

    it('reads a flat values map (--format event)', () => {
        const { notifications } = notificationsFromEvent({
            timestamp: 5,
            values: { '/system/state/hostname': 'spine1' },
        }, 'r1')
        expect(notifications).toEqual([{ timestampNs: 5, path: '/system/state/hostname', value: 'spine1', kind: 'update', target: 'r1' }])
    })

    it('reads a value given as `val` on the update', () => {
        const { notifications } = notificationsFromEvent({ timestamp: 5, updates: [{ Path: 'system/config/hostname', val: 'leaf2' }] }, 'r1')
        expect(notifications.map(n => [n.path, n.value])).toEqual([['/system/config/hostname', 'leaf2']])
    })

    it('reads deletes as delete notifications with no value', () => {
        const { notifications } = notificationsFromEvent({ timestamp: 5, prefix: '/acl', deletes: ['acl-set[name=old]'] }, 'r1')
        expect(notifications).toEqual([{ timestampNs: 5, path: '/acl/acl-set[name=old]', value: null, kind: 'delete', target: 'r1' }])
    })

    it('recognises a sync response however it is tagged', () => {
        expect(notificationsFromEvent({ sync: true }, 'r1').sync).toBe(true)
        expect(notificationsFromEvent({ name: 'sync' }, 'r1').sync).toBe(true)
        expect(notificationsFromEvent({ tags: { event: 'sync' } }, 'r1').sync).toBe(true)
    })

    it('ignores what is not an event', () => {
        expect(notificationsFromEvent(null, 'r1')).toEqual({ sync: false, notifications: [] })
        expect(notificationsFromEvent('text', 'r1')).toEqual({ sync: false, notifications: [] })
    })
})

describe('parseGetResponse', () => {
    // What `gnmic get --format json` prints: an array of notifications.
    const response = JSON.stringify([
        {
            source: '192.0.2.10:6030',
            timestamp: 1700000000000000001,
            time: '2023-11-14T22:13:20.000000001Z',
            updates: [
                {
                    Path: 'interfaces/interface[name=Ethernet1]/config',
                    values: { 'interfaces/interface/config': { 'openconfig-interfaces:name': 'Ethernet1', 'openconfig-interfaces:mtu': 9214 } },
                },
            ],
        },
        {
            source: '192.0.2.10:6030',
            timestamp: 1700000000000000002,
            updates: [{ Path: 'system/state/hostname', values: { 'system/state/hostname': 'spine1' } }],
        },
    ], null, 2)

    it('turns each update of each notification into a row', () => {
        expect(parseGetResponse(response, 'spine1')).toEqual([
            {
                timestampNs: 1700000000000000001,
                path: '/interfaces/interface[name=Ethernet1]/config',
                value: { 'openconfig-interfaces:name': 'Ethernet1', 'openconfig-interfaces:mtu': 9214 },
                kind: 'update',
                target: 'spine1',
            },
            { timestampNs: 1700000000000000002, path: '/system/state/hostname', value: 'spine1', kind: 'update', target: 'spine1' },
        ])
    })

    it('accepts a single notification object', () => {
        const single = JSON.stringify({ timestamp: 7, updates: [{ Path: 'system/state/hostname', values: { 'system/state/hostname': 'leaf1' } }] })
        expect(parseGetResponse(single, 'leaf1').map(n => n.value)).toEqual(['leaf1'])
    })

    it('keeps the origin of a path in front', () => {
        const single = JSON.stringify({ timestamp: 7, updates: [{ Path: 'juniper:/system/services', values: { 'juniper:/system/services': 1 } }] })
        expect(parseGetResponse(single, 'leaf1').map(n => n.path)).toEqual(['juniper:/system/services'])
        expect(joinGnmiPath('juniper:/system', 'services')).toBe('juniper:/system/services')
    })

    it('returns no rows for empty output', () => {
        expect(parseGetResponse('  \n', 'r1')).toEqual([])
        expect(parseGetResponse('[]', 'r1')).toEqual([])
    })

    it('says what came back when it is not JSON', () => {
        expect(() => parseGetResponse('target "r1" error: rpc error: code = NotFound', 'r1'))
            .toThrow('Get response was not JSON: target "r1" error: rpc error: code = NotFound')
    })
})

describe('getArgs', () => {
    it('passes every path, the data type and JSON output', () => {
        expect(getArgs(['/system/state', '/interfaces'], 'STATE')).toEqual([
            'get', '--path', '/system/state', '--path', '/interfaces', '--type', 'STATE', '--format', 'json',
        ])
    })
})

test('streamsConfig: each path of a connection has its own mode and interval', () => {
    expect(streamsConfig([
        { name: 's1', path: '/interfaces/interface/state/counters', streamMode: 'SAMPLE', sampleIntervalSec: 5 },
        { name: 's2', path: '/system/state', streamMode: 'ON_CHANGE', sampleIntervalSec: 10 },
        { name: 's3', path: '/lldp', streamMode: 'TARGET_DEFINED', sampleIntervalSec: 10 },
    ])).toEqual({ subscriptions: {
        s1: { paths: ['/interfaces/interface/state/counters'], mode: 'stream', 'stream-mode': 'sample', 'sample-interval': '5s' },
        s2: { paths: ['/system/state'], mode: 'stream', 'stream-mode': 'on-change' },
        s3: { paths: ['/lldp'], mode: 'stream', 'stream-mode': 'target-defined' },
    } })
})

describe('values that are the bytes of a float', () => {
    const bytes = (n: number) => { const b = Buffer.alloc(4); b.writeFloatBE(n); return b }
    // How Junos and then gnmic pass them on: up to the first zero, and what isn't text replaced.
    const asText = (n: number, rest = '') => { const b = bytes(n); return (b.includes(0) ? b.subarray(0, b.indexOf(0)) : Buffer.concat([b, Buffer.from(rest)])).toString('utf8') }

    test('are numbers when they come as base64', () => {
        for (const n of [3000, 236, 235.6, 1.05, 0, -4.5]) { expect(floatOf(bytes(n).toString('base64'))).toBeCloseTo(n, 4) }
        // Junos in bytes_val: without the zeros at the end.
        expect(floatOf('Q2w=')).toBe(236)
        expect(floatOf('RTuA')).not.toBeNull()
    })

    test('are numbers when they come as text, as far as the bytes are still there', () => {
        expect(floatOf(asText(236))).toBe(236)
        expect(floatOf(asText(545))).toBe(545)
        expect(floatOf(asText(0))).toBe(0)
        expect(floatOf(asText(3000))).toBe(3000)
        // Within half a watt when the third byte is lost, closer with the fourth.
        expect(floatOf(asText(235.5625))).toBe(236)
        expect(floatOf(asText(235.0645))).toBeCloseTo(235.065, 2)
        // What is behind the four bytes isn't part of the number.
        expect(floatOf(asText(235.6, 'ame'))).toBeCloseTo(236, 0)
        // Here the second byte is lost: anything from 16 to 32.
        expect(floatOf(asText(20.4))).toBeNull()
    })

    test('only on the paths that have them', () => {
        const values = (path: string, value: unknown) => notificationsFromEvent({ prefix: '/components/component[name=PSM1]', updates: [{ Path: path, values: { [path]: value } }] }, 't').notifications[0].value
        expect(values('power-supply/state/output-power', 'Q2wAAA==')).toBe(236)
        expect(values('power-supply/state/output-power', '236.5')).toBe('236.5')
        expect(values('power-supply/state/output-power', 236.5)).toBe(236.5)
        expect(values('power-supply/state/output-power', '')).toBe(0)
        expect(values('state/description', 'Q2wAAA==')).toBe('Q2wAAA==')
    })
})

test('a group sent as one object is its single values', () => {
    const sent = { timestampNs: 1, target: 't', kind: 'update' as const, path: '/interfaces/interface[name=et-1]' }
    const values = (value: unknown) => leavesOf({ ...sent, value }).map(n => [n.path, n.value])
    expect(values({ 'openconfig-interfaces:state': { mtu: 9000, counters: { 'in-octets': '5' } } })).toEqual([
        ['/interfaces/interface[name=et-1]/state/mtu', 9000], ['/interfaces/interface[name=et-1]/state/counters/in-octets', '5'],
    ])
    for (const whole of [5, 'UP', null, [{ a: 1 }], {}]) { expect(values(whole)).toEqual([[sent.path, whole]]) }
    expect(leavesOf({ ...sent, kind: 'delete', value: null })).toHaveLength(1)
})
