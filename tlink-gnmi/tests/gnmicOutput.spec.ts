import { getArgs, joinGnmiPath, notificationsFromEvent, parseGetResponse, streamsConfig } from '../src/services/gnmicOutput'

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
