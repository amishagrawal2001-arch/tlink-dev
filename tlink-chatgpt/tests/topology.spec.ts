import {
    buildTopology,
    caseFixedLines,
    checkGivenLinks,
    DEFAULT_PLAN_OPTIONS,
    formatKeptPlan,
    formatPlan,
    formatTopology,
    hostnameFromPrompt,
    linksFromArgs,
    linksTheUserNamed,
    parseJunosDeviceConfig,
    parseLldpLocal,
    parseLldpNeighbors,
    planRemovalLines,
    planUnderlay,
    removalLinesNotCovered,
    TopologyDevice,
    UnderlayPlan,
    withKeptPlan,
    withUnappliedPlanNote,
} from '../src/utils/topology'

// The column layout of `show lldp neighbors` on Junos EVO (25.2); names are made up.
const HEAD = 'Local Interface    Parent Interface    Chassis Id          Port info          System Name'
const row = (local: string, chassis: string, port: string, name: string) => `${local.padEnd(19)}-                   ${chassis.padEnd(20)}${port.padEnd(19)}${name}`
const SPINE_ID = '02:00:00:00:aa:01'
const LEAF1_ID = '02:00:00:00:b1:01'
const LEAF2_ID = '02:00:00:00:b2:01'

const SPINE_LLDP = [HEAD,
    row('et-0/0/2:0', LEAF1_ID, 'et-0/0/2:0', 'leaf-1.example.net'),
    row('et-0/0/2:1', LEAF1_ID, 'et-0/0/2:1', 'leaf-1.example.net'),
    row('et-0/0/6:0', LEAF2_ID, 'et-0/0/2:0', 'leaf-2.example.net'),
    row('et-0/0/8:0', '02:00:00:00:b3:01', 'et-0/0/56:0', 'leaf-3.example.net'),
    row('re0:mgmt-0', '02:00:00:00:c0:01', 'ge-0/0/13', 'mgmt-sw.example.net'),
].join('\n')
const LEAF1_LLDP = [HEAD,
    row('et-0/0/2:0', SPINE_ID, 'et-0/0/2:0', 'spine-1.example.net'),
    row('et-0/0/2:1', SPINE_ID, 'et-0/0/2:1', 'spine-1.example.net'),
].join('\n')
// leaf-2 lists the spine by chassis only: a description in Port info, no system name match needed.
const LEAF2_LLDP = [HEAD,
    row('et-0/0/2:0', SPINE_ID, 'to spine uplink', 'spine-1'),
].join('\n')

function devices (): TopologyDevice[] {
    return [
        { terminal: 'spine-1', platform: 'junos', names: ['spine-1'], chassisId: SPINE_ID, neighbors: parseLldpNeighbors(SPINE_LLDP) },
        { terminal: 'admin@leaf-1', platform: 'junos', names: ['admin@leaf-1', 'leaf-1'], chassisId: LEAF1_ID, neighbors: parseLldpNeighbors(LEAF1_LLDP) },
        { terminal: 'Lab leaf two', platform: 'junos', names: ['Lab leaf two', 'leaf-2'], chassisId: LEAF2_ID, neighbors: parseLldpNeighbors(LEAF2_LLDP) },
    ]
}

describe('LLDP parsing', () => {
    it('reads Junos rows, with a port description holding spaces', () => {
        expect(parseLldpNeighbors(SPINE_LLDP)[0]).toEqual({ localPort: 'et-0/0/2:0', chassisId: LEAF1_ID, remotePort: 'et-0/0/2:0', systemName: 'leaf-1.example.net' })
        expect(parseLldpNeighbors(LEAF2_LLDP)[0]).toEqual({ localPort: 'et-0/0/2:0', chassisId: SPINE_ID, remotePort: 'to spine uplink', systemName: 'spine-1' })
        expect(parseLldpNeighbors(SPINE_LLDP)).toHaveLength(5)
    })

    it('reads Cisco and Arista tables', () => {
        const ios = `Capability codes:
    (R) Router, (B) Bridge, (T) Telephone, (C) DOCSIS Cable Device
Device ID           Local Intf     Hold-time  Capability      Port ID
leaf-9              Gi0/1          120        B,R             Gi0/2
Total entries displayed: 1`
        expect(parseLldpNeighbors(ios)).toEqual([{ localPort: 'Gi0/1', chassisId: '', remotePort: 'Gi0/2', systemName: 'leaf-9' }])
        const eos = `Port          Neighbor Device ID       Neighbor Port ID    TTL
---------- ------------------------ ---------------------- ---
Et1           leaf-8.example.net       Ethernet1           120`
        expect(parseLldpNeighbors(eos)).toEqual([{ localPort: 'Et1', chassisId: '', remotePort: 'Ethernet1', systemName: 'leaf-8.example.net' }])
    })

    it('reads the local identity and the prompt host name', () => {
        expect(parseLldpLocal(`LLDP Local Information details\n\nChassis ID   : ${SPINE_ID}\nSystem name  : spine-1\nSystem descriptor : Juniper Networks`)).toEqual({ chassisId: SPINE_ID, systemName: 'spine-1' })
        expect(hostnameFromPrompt('admin@spine-1>')).toBe('spine-1')
        expect(hostnameFromPrompt('admin@spine-1# ')).toBe('spine-1')
        expect(hostnameFromPrompt('[vrf:none] root@spine-1:~#')).toBe('spine-1')
        expect(hostnameFromPrompt('leaf-9#')).toBe('leaf-9')
        expect(hostnameFromPrompt('leaf-9(config-if)#')).toBe('leaf-9')
        expect(hostnameFromPrompt('RP/0/RP0/CPU0:xr-1#')).toBe('xr-1')
    })
})

describe('buildTopology', () => {
    it('matches neighbors to open terminals by name or chassis id and counts each link once', () => {
        const topology = buildTopology(devices())
        expect(topology.links).toEqual([
            { a: 'spine-1', aPort: 'et-0/0/2:0', b: 'admin@leaf-1', bPort: 'et-0/0/2:0', bothEnds: true },
            { a: 'spine-1', aPort: 'et-0/0/2:1', b: 'admin@leaf-1', bPort: 'et-0/0/2:1', bothEnds: true },
            // leaf-2's Port info is a description; its own row names the port.
            { a: 'spine-1', aPort: 'et-0/0/6:0', b: 'Lab leaf two', bPort: 'et-0/0/2:0', bothEnds: true },
        ])
        expect(topology.unmatched.map(item => [item.name, item.management])).toEqual([['leaf-3.example.net', false], ['mgmt-sw.example.net', true]])
        expect(topology.mismatches).toEqual([])
    })

    it('flags cabling the two ends disagree on', () => {
        const list = devices()
        list[1].neighbors = parseLldpNeighbors([HEAD, row('et-0/0/2:0', SPINE_ID, 'et-0/0/9:0', 'spine-1')].join('\n'))
        expect(buildTopology(list).mismatches[0]).toContain('admin@leaf-1 et-0/0/2:0 sees spine-1 et-0/0/9:0')
    })

    it('formats links and the neighbors without a terminal', () => {
        const text = formatTopology(buildTopology(devices()), ['spine-1', 'admin@leaf-1', 'Lab leaf two'])
        expect(text).toContain('3 links between them')
        expect(text).toContain('- spine-1 et-0/0/2:0 ↔ admin@leaf-1 et-0/0/2:0')
        expect(text).toContain('- mgmt-sw.example.net (management): spine-1 re0:mgmt-0 → ge-0/0/13')
    })

    it('says what one open device is connected to', () => {
        const [spine] = devices()
        const text = formatTopology(buildTopology([spine]), ['spine-1'])
        expect(text).toContain('LLDP neighbors of spine-1')
        expect(text).toContain('- re0:mgmt-0 is connected to mgmt-sw.example.net (management), at its port ge-0/0/13')
        expect(text).toMatch(/^- et-0\/0\/2:0 is connected to \S+, at its port et-0\/0\/2:0$/m)
        expect(text).not.toMatch(/0 links|without an open terminal/)
        expect(formatTopology(buildTopology([{ ...spine, neighbors: [] }]), ['spine-1'])).toBe('spine-1 has no LLDP neighbors.')
    })
})

describe('planUnderlay', () => {
    const empty = () => parseJunosDeviceConfig({})

    function plan (configs: Map<string, ReturnType<typeof empty>>, options = DEFAULT_PLAN_OPTIONS): UnderlayPlan {
        const result = planUnderlay(buildTopology(devices()).links, configs, options)
        if ('error' in result) {
            throw new Error(result.error)
        }
        return result
    }

    it('gives each link a /31 and each device an AS and loopback, with matching neighbor lines', () => {
        const result = plan(new Map([['spine-1', empty()], ['admin@leaf-1', empty()], ['Lab leaf two', empty()]]))
        expect(result.links.map(link => [link.aAddress, link.bAddress])).toEqual([
            ['10.200.0.0/31', '10.200.0.1/31'],
            ['10.200.0.2/31', '10.200.0.3/31'],
            ['10.200.0.4/31', '10.200.0.5/31'],
        ])
        expect(result.devices.map(device => [device.terminal, device.asn, device.loopback])).toEqual([
            ['spine-1', 65101, '10.200.255.1'],
            ['admin@leaf-1', 65102, '10.200.255.2'],
            ['Lab leaf two', 65103, '10.200.255.3'],
        ])
        const spine = result.devices[0].lines
        expect(spine).toEqual(expect.arrayContaining([
            'set interfaces et-0/0/2:0 description "to admin@leaf-1 et-0/0/2:0"',
            'set interfaces et-0/0/2:0 unit 0 family inet address 10.200.0.0/31',
            'set interfaces lo0 unit 0 family inet address 10.200.255.1/32',
            'set routing-options router-id 10.200.255.1',
            'set routing-options autonomous-system 65101',
            'set policy-options policy-statement UNDERLAY-EXPORT term loopback from interface lo0.0',
            'set protocols bgp group UNDERLAY type external',
            'set protocols bgp group UNDERLAY neighbor 10.200.0.1 peer-as 65102',
            'set protocols bgp group UNDERLAY neighbor 10.200.0.5 peer-as 65103',
        ]))
        expect(result.devices[2].lines).toContain('set protocols bgp group UNDERLAY neighbor 10.200.0.4 peer-as 65101')
        expect(result.skipped).toEqual([])
        expect(spine.every(line => line.startsWith('set '))).toBe(true)
    })

    it('keeps what the devices already have and avoids addresses in use', () => {
        const spine = parseJunosDeviceConfig({
            interfaces: [
                'set interfaces et-0/0/2:0 unit 0 family inet address 10.200.0.0/31',
                'set interfaces et-0/0/2:1 ether-options 802.3ad ae1',
                'set interfaces lo0 unit 0 family inet address 192.0.2.1/32',
                'set interfaces et-0/0/30 unit 0 family inet address 10.200.0.4/31',
            ].join('\n'),
            routingOptions: 'set routing-options router-id 192.0.2.1\nset routing-options autonomous-system 65000',
            bgp: 'set protocols bgp group UNDERLAY type external\nset protocols bgp group UNDERLAY neighbor 10.200.0.1 peer-as 65102',
            policies: 'set policy-options policy-statement UNDERLAY-EXPORT term loopback then accept',
        })
        const leaf1 = parseJunosDeviceConfig({ interfaces: 'set interfaces et-0/0/2:0 unit 0 family inet address 10.200.0.1/31', routingOptions: 'set routing-options autonomous-system 65102' })
        const result = plan(new Map([['spine-1', spine], ['admin@leaf-1', leaf1], ['Lab leaf two', empty()]]))
        // The addressed pair is kept; the bundle member is left out; 10.200.0.4/31 is taken, so the next free /31.
        expect(result.links.map(link => [link.aPort, link.aAddress, link.bAddress, link.existing])).toEqual([
            ['et-0/0/2:0', '10.200.0.0/31', '10.200.0.1/31', true],
            ['et-0/0/6:0', '10.200.0.2/31', '10.200.0.3/31', false],
        ])
        expect(result.skipped).toEqual(['spine-1 et-0/0/2:1 ↔ admin@leaf-1 et-0/0/2:1: the port already has other configuration (set interfaces et-0/0/2:1 ether-options 802.3ad ae1)'])
        const spinePlan = result.devices.find(device => device.terminal === 'spine-1')!
        expect([spinePlan.asn, spinePlan.asnNew, spinePlan.loopback, spinePlan.loopbackNew]).toEqual([65000, false, '192.0.2.1', false])
        expect(spinePlan.lines).toEqual([
            'set interfaces et-0/0/6:0 description "to Lab leaf two et-0/0/2:0"',
            'set interfaces et-0/0/6:0 unit 0 family inet address 10.200.0.2/31',
            'set protocols bgp group UNDERLAY neighbor 10.200.0.3 peer-as 65101',
        ])
        expect(spinePlan.notes.join(' ')).toContain('UNDERLAY-EXPORT already exists')
        // AS 65101 is free (65000 and 65102 are taken), so the new leaf gets it.
        expect(result.devices.find(device => device.terminal === 'Lab leaf two')!.asn).toBe(65101)
    })

    it('leaves out links between devices in the same AS and refuses an internal group', () => {
        const same = () => parseJunosDeviceConfig({ routingOptions: 'set routing-options autonomous-system 65000' })
        const result = plan(new Map([['spine-1', same()], ['admin@leaf-1', same()], ['Lab leaf two', parseJunosDeviceConfig({ bgp: 'set protocols bgp group UNDERLAY type internal' })]]))
        expect(result.skipped.filter(item => item.includes('both devices are in AS 65000'))).toHaveLength(2)
        const leaf2 = result.devices.find(device => device.terminal === 'Lab leaf two')!
        expect(leaf2.lines.some(line => line.includes('protocols bgp'))).toBe(false)
        expect(leaf2.notes[0]).toContain('type internal')
    })

    it('leaves peers already configured in another BGP group as they are', () => {
        const peered = (lines: string[]) => parseJunosDeviceConfig({ routingOptions: 'set routing-options autonomous-system 65000', bgp: lines.join('\n') })
        const spine = peered(['set protocols bgp group FABRIC type external', 'set protocols bgp group FABRIC neighbor 10.200.0.1 peer-as 65102', 'set protocols bgp group FABRIC neighbor 10.200.0.3 peer-as 65102', 'set protocols bgp group FABRIC neighbor 10.200.0.5 peer-as 65103'])
        const result = plan(new Map([['spine-1', spine], ['admin@leaf-1', empty()], ['Lab leaf two', empty()]]))
        const spinePlan = result.devices.find(device => device.terminal === 'spine-1')!
        // Every peer is in FABRIC: no empty UNDERLAY group or unused policy either.
        expect(spinePlan.lines.some(line => line.includes('protocols bgp') || line.includes('policy-options'))).toBe(false)
        expect(spinePlan.notes).toEqual(expect.arrayContaining([
            '10.200.0.1 (admin@leaf-1) is already a BGP neighbor in group FABRIC: left as it is.',
            'Every link peer here is already a BGP neighbor: no BGP lines were planned.',
        ]))
        // With one peer left, only that one is added.
        const partly = plan(new Map([['spine-1', peered(['set protocols bgp group FABRIC neighbor 10.200.0.1 peer-as 65102'])], ['admin@leaf-1', empty()], ['Lab leaf two', empty()]]))
        const lines = partly.devices.find(device => device.terminal === 'spine-1')!.lines.filter(line => line.includes(' neighbor '))
        // The spine has AS 65000, so the leaves get 65101 and 65102.
        expect(lines).toEqual(['set protocols bgp group UNDERLAY neighbor 10.200.0.3 peer-as 65101', 'set protocols bgp group UNDERLAY neighbor 10.200.0.5 peer-as 65102'])
    })

    it('checks its options', () => {
        const configs = new Map([['spine-1', empty()], ['admin@leaf-1', empty()], ['Lab leaf two', empty()]])
        expect(planUnderlay([], configs, { ...DEFAULT_PLAN_OPTIONS, p2pPool: 'nope' })).toEqual({ error: expect.stringContaining('IPv4 prefixes') })
        expect(planUnderlay([], configs, { ...DEFAULT_PLAN_OPTIONS, group: 'bad name;' })).toEqual({ error: expect.stringContaining('group name') })
        expect(planUnderlay(buildTopology(devices()).links, configs, { ...DEFAULT_PLAN_OPTIONS, p2pPool: '10.9.0.0/31' })).toEqual({ error: expect.stringContaining('is full') })
    })

    it('formats the plan with each device\'s lines', () => {
        const options = DEFAULT_PLAN_OPTIONS
        const text = formatPlan(plan(new Map([['spine-1', empty()], ['admin@leaf-1', empty()], ['Lab leaf two', empty()]])), options)
        expect(text).toContain('spine-1: AS 65101 (new), loopback 10.200.255.1 (new)')
        expect(text).toContain('- spine-1 et-0/0/2:0 10.200.0.0/31 ↔ admin@leaf-1 et-0/0/2:0 10.200.0.1/31')
        expect(text).toContain('admin@leaf-1 (')
    })
})

describe('formatKeptPlan', () => {
    it('lists each device and both ends of every link, so the answer can\'t garble them', () => {
        const result = planUnderlay(buildTopology(devices()).links, new Map([
            ['spine-1', parseJunosDeviceConfig({})],
            ['admin@leaf-1', parseJunosDeviceConfig({})],
            ['Lab leaf two', parseJunosDeviceConfig({})],
        ]), DEFAULT_PLAN_OPTIONS)
        if ('error' in result) {
            throw new Error(result.error)
        }
        const text = formatKeptPlan(result)
        expect(text).toContain('- spine-1: AS 65101, loopback 10.200.255.1')
        expect(text).toContain('- spine-1 et-0/0/2:0 10.200.0.0/31 ↔ admin@leaf-1 et-0/0/2:0 10.200.0.1/31')
        expect(text.split('\n').filter(line => line.includes(' ↔ '))).toHaveLength(result.links.length)
        expect(withKeptPlan('Done.', text)).toBe(`Done.\n\n${text}`)
        expect(withKeptPlan('Done.', undefined)).toBe('Done.')
    })
})

describe('planRemovalLines', () => {
    it('takes out a group and policy the plan created, whole', () => {
        expect(planRemovalLines([
            'set interfaces et-0/0/1 description "to leaf-1 et-0/0/9"',
            'set interfaces et-0/0/1 unit 0 family inet address 10.200.0.0/31',
            'set interfaces lo0 unit 0 family inet address 10.200.255.1/32',
            'set routing-options router-id 10.200.255.1',
            'set routing-options autonomous-system 65101',
            'set policy-options policy-statement UNDERLAY-EXPORT term loopback from interface lo0.0',
            'set policy-options policy-statement UNDERLAY-EXPORT term loopback then accept',
            'set protocols bgp group UNDERLAY type external',
            'set protocols bgp group UNDERLAY export UNDERLAY-EXPORT',
            'set protocols bgp group UNDERLAY multipath multiple-as',
            'set protocols bgp group UNDERLAY neighbor 10.200.0.1 peer-as 65102',
        ])).toEqual([
            'delete interfaces et-0/0/1 description',
            'delete interfaces et-0/0/1 unit 0 family inet address 10.200.0.0/31',
            'delete interfaces lo0 unit 0 family inet address 10.200.255.1/32',
            'delete routing-options router-id',
            'delete routing-options autonomous-system',
            'delete policy-options policy-statement UNDERLAY-EXPORT',
            'delete protocols bgp group UNDERLAY',
        ])
    })

    it('takes out only the neighbors it added to a group that was there', () => {
        expect(planRemovalLines([
            'set protocols bgp group UNDERLAY neighbor 10.200.0.1 peer-as 65102',
            'set protocols bgp group UNDERLAY neighbor 10.200.0.3 peer-as 65103',
        ])).toEqual([
            'delete protocols bgp group UNDERLAY neighbor 10.200.0.1',
            'delete protocols bgp group UNDERLAY neighbor 10.200.0.3',
        ])
    })
})

describe('removalLinesNotCovered', () => {
    const removal = ['delete protocols bgp group UNDERLAY', 'delete policy-options policy-statement UNDERLAY-EXPORT']

    it('names the plan lines a removal leaves: the BGP group deleted, the export policy left', () => {
        expect(removalLinesNotCovered(removal, ['delete protocols bgp group UNDERLAY', 'delete protocols bgp group UNDERLAY neighbor 10.0.0.0'])).toEqual(['delete policy-options policy-statement UNDERLAY-EXPORT'])
    })

    it('counts a delete of a statement above as covering it', () => {
        expect(removalLinesNotCovered(removal, ['delete protocols bgp', 'delete policy-options policy-statement UNDERLAY-EXPORT'])).toEqual([])
    })

    it('does not count a name in other case, or set lines', () => {
        expect(removalLinesNotCovered(removal, ['delete protocols bgp group UNDERLAY', 'delete policy-options policy-statement underlay-export'])).toEqual(['delete policy-options policy-statement UNDERLAY-EXPORT'])
        expect(removalLinesNotCovered(removal, ['set protocols bgp group UNDERLAY type external'])).toEqual(removal)
    })
})

describe('caseFixedLines', () => {
    it('gives the known spelling of a line that differs only in case', () => {
        const fixed = caseFixedLines(
            ['delete policy-options policy-statement underlay-export', 'delete protocols bgp group UNDERLAY', 'delete interfaces et-0/0/1 description'],
            ['delete protocols bgp group UNDERLAY', 'delete policy-options policy-statement UNDERLAY-EXPORT'],
        )
        expect([...fixed]).toEqual([['delete policy-options policy-statement underlay-export', 'delete policy-options policy-statement UNDERLAY-EXPORT']])
    })
})

describe('linksFromArgs', () => {
    it('reads objects and text links the way small models write them', () => {
        expect(linksFromArgs([
            { a: 'sw-a', a_port: 'et-0/0/1', b: 'sw-b', b_port: 'et-0/0/2' },
            { a: 'sw-a', aPort: 'et-0/0/3', b: 'sw-c', bPort: 'et-0/0/4' },
            'sw-a et-0/0/2:0 → sw-b et-0/0/2:0',
            'sw-a et-0/0/2:1 <-> sw-b et-0/0/2:1',
            'sw-a xe-0/0/5 - sw-c xe-0/0/6',
            'sw-a:et-0/0/7 to sw-c:et-0/0/8',
            'sw-a Ethernet1 ↔ sw-d Ethernet2',
            'not a link',
            { a: 'sw-a', a_port: '', b: 'sw-b', b_port: 'x' },
        ])).toEqual([
            { a: 'sw-a', aPort: 'et-0/0/1', b: 'sw-b', bPort: 'et-0/0/2' },
            { a: 'sw-a', aPort: 'et-0/0/3', b: 'sw-c', bPort: 'et-0/0/4' },
            { a: 'sw-a', aPort: 'et-0/0/2:0', b: 'sw-b', bPort: 'et-0/0/2:0' },
            { a: 'sw-a', aPort: 'et-0/0/2:1', b: 'sw-b', bPort: 'et-0/0/2:1' },
            { a: 'sw-a', aPort: 'xe-0/0/5', b: 'sw-c', bPort: 'xe-0/0/6' },
            { a: 'sw-a', aPort: 'et-0/0/7', b: 'sw-c', bPort: 'et-0/0/8' },
            { a: 'sw-a', aPort: 'Ethernet1', b: 'sw-d', bPort: 'Ethernet2' },
        ])
        expect(linksFromArgs('sw-a et-0/0/1 → sw-b et-0/0/2')).toEqual([])
    })
})

describe('checkGivenLinks', () => {
    const terse = (ports: string[]) => ['Interface               Admin Link Proto    Local                 Remote', ...ports.map(port => `${port.padEnd(24)}up    up`), 'et-0/0/2:0.0            up    up   inet     10.0.0.0/31'].join('\n')
    const lldp = `Local Interface    Parent Interface    Chassis Id          Port info          System Name
et-0/0/2:0         -                   02:00:00:00:b1:01   et-0/0/2:0         sw-b.example.net
et-0/0/6:0         -                   02:00:00:00:c1:01   et-0/0/1           sw-x.example.net`
    const outputs = new Map([['sw-a', { terse: terse(['et-0/0/2:0', 'et-0/0/6:0']), lldp }], ['sw-b', { terse: terse(['et-0/0/2:0']) }]])

    it('refuses ports a device doesn\'t have (made-up cabling)', () => {
        expect(checkGivenLinks([{ a: 'sw-a', aPort: 'ge-0/0/0', b: 'sw-b', bPort: 'ge-0/0/0' }], outputs).missing).toEqual(['sw-a ge-0/0/0', 'sw-b ge-0/0/0'])
    })

    it('accepts real ports and says where LLDP disagrees', () => {
        expect(checkGivenLinks([
            { a: 'sw-a', aPort: 'et-0/0/2:0', b: 'sw-b', bPort: 'et-0/0/2:0' },
            { a: 'sw-a', aPort: 'et-0/0/6:0', b: 'sw-b', bPort: 'et-0/0/2:0' },
        ], outputs)).toEqual({ missing: [], notes: ['LLDP on sw-a shows et-0/0/6:0 connected to sw-x.example.net et-0/0/1, not sw-b et-0/0/2:0.'] })
    })

    it('doesn\'t check devices it has no port list for', () => {
        expect(checkGivenLinks([{ a: 'sw-c', aPort: 'Ethernet1', b: 'sw-d', bPort: 'Ethernet2' }], outputs)).toEqual({ missing: [], notes: [] })
    })
})

describe('withUnappliedPlanNote', () => {
    const plan = new Map([['sw-a', ['set interfaces et-0/0/1 unit 0 family inet address 10.0.0.0/31']], ['sw-b', ['set interfaces et-0/0/1 unit 0 family inet address 10.0.0.1/31']]])

    it('adds each device\'s planned lines when the answer leaves them out', () => {
        expect(withUnappliedPlanNote('Review them carefully.', plan)).toBe(`Review them carefully.

_Planned configuration, not applied (configuration changes are off):_

**sw-a**

\`\`\`text
set interfaces et-0/0/1 unit 0 family inet address 10.0.0.0/31
\`\`\`

**sw-b**

\`\`\`text
set interfaces et-0/0/1 unit 0 family inet address 10.0.0.1/31
\`\`\``)
    })

    it('leaves an answer that shows every line, or no plan, as it is', () => {
        const answer = 'sw-a: set interfaces et-0/0/1 unit 0 family inet address 10.0.0.0/31\nsw-b: set interfaces et-0/0/1 unit 0 family inet address 10.0.0.1/31'
        expect(withUnappliedPlanNote(answer, plan)).toBe(answer)
        expect(withUnappliedPlanNote('x', undefined)).toBe('x')
    })
})

describe('linksTheUserNamed', () => {
    const made = { a: 'sw-a', aPort: 'ge-0/0/0', b: 'sw-b', bPort: 'ge-0/0/0' }
    const real = { a: 'sw-a', aPort: 'et-0/0/2:0', b: 'sw-b', bPort: 'et-0/0/2:1' }

    it('keeps links whose ports the user wrote, and drops made-up ones', () => {
        expect(linksTheUserNamed([made, real], 'Configure sw-a ET-0/0/2:0 to sw-b et-0/0/2:1')).toEqual({ kept: [real], dropped: [made] })
    })

    it('doesn\'t take one port for another that starts the same', () => {
        expect(linksTheUserNamed([real], 'sw-a et-0/0/2:0 to sw-b et-0/0/2:10').kept).toEqual([])
        expect(linksTheUserNamed([made], 'xge-0/0/0 and ge-0/0/0/1').kept).toEqual([])
    })
})
