import {
    analyzeHealth,
    followUpCommands,
    withUnreportedFindingsNote,
    formatFindings,
    healthCommands,
    inSubnet,
    opticsVerdict,
    parseBgpSummary,
    parseDuration,
    parseJunosAlarms,
    parseJunosFibSummary,
    parseJunosInterfaceErrors,
    parseJunosOptics,
    parseJunosPfeRoutes,
    parseJunosRouteSummary,
    parseJunosTerse,
    parseKrtQueue,
    CHURN_SAMPLE_MS,
} from '../src/utils/networkHealth'

// Output in the shape real Junos / Junos EVO prints it; addresses are documentation ranges.
const TERSE = `Interface               Admin Link Proto    Local                 Remote
et-0/0/0                up    up
et-0/0/0.0              up    up   inet     10.0.0.0/31
et-0/0/1                up    down
et-0/0/1.0              up    down inet     10.0.0.2/31
et-0/0/2                up    down
et-0/0/3                down  down
et-0/0/4:0              up    up
et-0/0/4:0.0            up    up   aenet    --> ae1.0
ae1                     up    up
ae1.0                   up    up   inet     10.0.1.0/31
re0:mgmt-0              up    up
re0:mgmt-0.0            up    up   inet     192.0.2.10/24
lo0                     up    up
lo0.0                   up    up   inet     10.255.0.1          --> 0/0`

const BGP_JUNOS = `Threading mode: BGP I/O
Default eBGP mode: advertise - accept, receive - accept
Groups: 1 Peers: 3 Down peers: 1
Table          Tot Paths  Act Paths Suppressed    History Damp State    Pending
inet.0
                       6          6          0          0          0          0
Peer                     AS      InPkt     OutPkt    OutQ   Flaps Last Up/Dwn State|#Active/Received/Accepted/Damped...
10.0.0.1              65002       1204       1199       0       0  1w2d 3:04:05 Establ
  inet.0: 4/4/4/0
10.0.0.3              65003         12         15       0       7        3:05 Active
10.0.1.1              65004        310        305       0       1       42:10 2/2/2/0              0/0/0/0`

const EXTENSIVE = `Physical interface: et-0/0/0, Enabled, Physical link is Up
  Last flapped   : 2026-12-10 08:12:44 PST (1w2d 03:12 ago)
  Input errors:
    Errors: 0, Drops: 0, Framing errors: 0, Runts: 0, Policed discards: 0, L3 incompletes: 0
  Output errors:
    Carrier transitions: 1, Errors: 0, Drops: 0, Collisions: 0, Aged packets: 0, FIFO errors: 0
    CRC/Align errors                     0            0
Physical interface: et-0/0/1, Enabled, Physical link is Down
  Last flapped   : 2026-12-20 09:40:01 PST (00:00:40 ago)
  Input errors:
    Errors: 12, Drops: 0, Framing errors: 3, Runts: 0, Policed discards: 0, L3 incompletes: 0
  Output errors:
    Carrier transitions: 9, Errors: 0, Drops: 0, Collisions: 0, Aged packets: 0, FIFO errors: 0
    CRC/Align errors                    37            0
Physical interface: et-0/0/4:0, Enabled, Physical link is Up
  Last flapped   : 2026-12-20 09:30:01 PST (00:10:40 ago)
  Input errors:
    Errors: 0, Drops: 0, Framing errors: 0, Runts: 0, Policed discards: 0, L3 incompletes: 0
  Output errors:
    Carrier transitions: 3, Errors: 0, Drops: 0, Collisions: 0, Aged packets: 0, FIFO errors: 0
Physical interface: re0:mgmt-0, Enabled, Physical link is Up
  Last flapped   : 2026-12-20 09:39:01 PST (00:01:40 ago)
  Input errors:
    Errors: 99, Drops: 0, Framing errors: 0, Runts: 0, Policed discards: 0, L3 incompletes: 0`

const LOG = `Dec 20 09:38:12  sw1 mib2d[3120]: SNMP_TRAP_LINK_DOWN: ifIndex 512, ifAdminStatus up(1), ifOperStatus down(2), ifName et-0/0/1
Dec 20 09:39:12  sw1 mib2d[3120]: SNMP_TRAP_LINK_DOWN: ifIndex 512, ifAdminStatus up(1), ifOperStatus down(2), ifName et-0/0/1
Dec 20 09:40:01  sw1 mib2d[3120]: SNMP_TRAP_LINK_DOWN: ifIndex 512, ifAdminStatus up(1), ifOperStatus down(2), ifName et-0/0/1
Dec 20 09:40:02  sw1 rpd[3999]: bgp_hold_timeout: NOTIFICATION sent to 10.0.0.3 (External AS 65003): code 4 (Hold Timer Expired Error)
Dec 20 09:40:03  sw1 rpd[3999]: BGP_NEIGHBOR_STATE_CHANGED: BGP peer 10.0.0.3 (External AS 65003) changed state from Established to Idle (event HoldTime) (instance master)`

const ALARMS = `2 alarms currently active
Alarm time               Class  Description
2026-12-20 09:12:44 PST  Major  FPC 0 PEM 1 Not Powered
2026-12-20 09:12:44 PST  Minor  Rescue configuration is not set`

const ROUTES = (active: number, holddown = 0, hidden = 0) => `Autonomous system number: 65001
Router ID: 10.255.0.1

inet.0: ${active + 2} destinations, ${active + 4} routes (${active} active, ${holddown} holddown, ${hidden} hidden)
              Direct:      4 routes,      4 active
               Local:      4 routes,      4 active
                 BGP:     ${active - 8} routes,     ${active - 8} active`

const FIB = (user: number) => `Routing table: default.inet
Internet:
Enabled protocols: Bridging,
          Route Type  Routes
                user:  ${user} routes
                perm:  5 routes
                intf:  12 routes
                dest:  3 routes
Routing table: __master.anon__.inet
Internet:
                perm:  1 routes`

const PFE = (count: number) => `Slot 0

IPv4 Route Tables:
Index         Routes     Size(b)
--------  ----------  ----------
Default          ${count}        1240
1                  5         620

MPLS Route Tables:
Index         Routes     Size(b)
--------  ----------  ----------
Default            1         124`

describe('parseDuration', () => {
    it('reads Junos and Cisco durations', () => {
        expect(parseDuration('45')).toBe(45)
        expect(parseDuration('3:05')).toBe(185)
        expect(parseDuration('9:12:44')).toBe(33164)
        expect(parseDuration('1w2d 3:04:05')).toBe(604800 + 172800 + 11045)
        // "Last flapped" writes h:mm after days.
        expect(parseDuration('1w2d 03:12')).toBe(604800 + 172800 + 11520)
        expect(parseDuration('1d02h')).toBe(93600)
        expect(parseDuration('never')).toBeNull()
    })
})

describe('Junos parsers', () => {
    it('reads data ports with their units, not management or loopback', () => {
        const ports = parseJunosTerse(TERSE)
        expect(ports.map(port => port.name)).toEqual(['et-0/0/0', 'et-0/0/1', 'et-0/0/2', 'et-0/0/3', 'et-0/0/4:0', 'ae1'])
        expect(ports.find(port => port.name === 'et-0/0/1')).toEqual({ name: 'et-0/0/1', admin: 'up', link: 'down', units: ['0 inet 10.0.0.2/31'] })
        expect(ports.find(port => port.name === 'et-0/0/3')?.admin).toBe('down')
    })

    it('reads error counters and the last flap', () => {
        const errors = parseJunosInterfaceErrors(EXTENSIVE)
        expect(errors.map(item => item.name)).toEqual(['et-0/0/0', 'et-0/0/1', 'et-0/0/4:0'])
        expect(errors[1]).toEqual({ name: 'et-0/0/1', up: false, lastFlapSeconds: 40, inputErrors: 12, framingErrors: 3, crcErrors: 37, carrierTransitions: 9 })
        expect(errors[0].lastFlapSeconds).toBe(604800 + 172800 + 11520)
    })

    it('reads BGP peers: Establ and inline counts are up, the header lines are not peers', () => {
        const peers = parseBgpSummary(BGP_JUNOS)
        expect(peers.map(peer => [peer.peer, peer.as, peer.state, peer.flaps])).toEqual([
            ['10.0.0.1', '65002', 'Established', 0],
            ['10.0.0.3', '65003', 'Active', 7],
            ['10.0.1.1', '65004', 'Established', 1],
        ])
        expect(peers[0].upDownSeconds).toBe(604800 + 172800 + 11045)
        expect(peers[1].upDownSeconds).toBe(185)
    })

    it('reads alarms', () => {
        expect(parseJunosAlarms(ALARMS)).toEqual([
            { severity: 'Major', description: 'FPC 0 PEM 1 Not Powered' },
            { severity: 'Minor', description: 'Rescue configuration is not set' },
        ])
        expect(parseJunosAlarms('No alarms currently active')).toEqual([])
    })

    it('reads route, forwarding-table, PFE and kernel-queue summaries', () => {
        expect(parseJunosRouteSummary(ROUTES(20, 1, 2))).toEqual([{ table: 'inet.0', destinations: 22, routes: 24, active: 20, holddown: 1, hidden: 2, protocols: { Direct: 4, Local: 4, BGP: 12 } }])
        expect(parseJunosFibSummary(FIB(12))[0]).toEqual({ table: 'default.inet', counts: { user: 12, perm: 5, intf: 12, dest: 3 } })
        expect(parseJunosPfeRoutes(PFE(32))).toEqual([32])
        expect(parseKrtQueue('Routing table add queue: 0 queued\nInterface add/delete/change queue: 0 queued\nHigh-priority multicast add/change: 3 queued')).toBe(3)
        expect(parseKrtQueue('')).toBeNull()
    })
})

describe('Cisco and Arista BGP summaries', () => {
    it('reads IOS / NX-OS', () => {
        const text = `BGP router identifier 10.255.0.2, local AS number 65002
Neighbor        V           AS MsgRcvd MsgSent   TblVer  InQ OutQ Up/Down  State/PfxRcd
10.0.0.0        4        65001     120     118       10    0    0 01:45:12        5
10.0.0.6        4        65003       0       0        1    0    0 never    Idle (Admin)`
        expect(parseBgpSummary(text).map(peer => [peer.peer, peer.state, peer.upDownSeconds])).toEqual([
            ['10.0.0.0', 'Established', 6312],
            ['10.0.0.6', 'Idle', null],
        ])
    })

    it('reads EOS and IOS XR', () => {
        const eos = `  Neighbor         V  AS           MsgRcvd   MsgSent  InQ OutQ  Up/Down State   PfxRcd PfxAcc
  10.0.0.2         4  65002            120       118    0    0 01:45:12 Estab   5      5
  10.0.0.4         4  65004              3         9    0    0 00:00:12 Active`
        expect(parseBgpSummary(eos).map(peer => [peer.peer, peer.state])).toEqual([['10.0.0.2', 'Established'], ['10.0.0.4', 'Active']])
        const xr = `Neighbor        Spk    AS MsgRcvd MsgSent   TblVer  InQ OutQ  Up/Down  St/PfxRcd
10.0.0.2          0 65002     120     118       10    0    0 1d02h          5`
        expect(parseBgpSummary(xr).map(peer => [peer.peer, peer.state, peer.upDownSeconds])).toEqual([['10.0.0.2', 'Established', 93600]])
    })
})

describe('optics', () => {
    it('reads per-lane power, including "- Inf"', () => {
        const text = `Physical interface: et-0/0/1
    Module temperature                        :  33 degrees C / 92 degrees F
  Lane 0
    Laser output power                        :  0.932 mW / -0.31 dBm
    Laser receiver power                      :  0.000 mW / - Inf dBm
  Lane 1
    Laser output power                        :  0.911 mW / -0.40 dBm
    Laser receiver power                      :  0.0000 mW / - Inf dBm`
        const reading = parseJunosOptics(text)
        expect(reading).toEqual({ rx: [-Infinity, -Infinity], tx: [-0.31, -0.4] })
        expect(opticsVerdict('et-0/0/1', reading)).toContain('no light received')
    })

    it('tells low power, a dark lane, a dead transmitter and no readings apart', () => {
        expect(opticsVerdict('p', { rx: [-16.2, -15.9], tx: [-0.3] })).toContain('low receive power')
        expect(opticsVerdict('p', { rx: [-1.2, -Infinity], tx: [-0.3, -0.3] })).toContain('no light on lane 1')
        expect(opticsVerdict('p', { rx: [-1.2], tx: [-Infinity] })).toContain('isn\'t transmitting')
        expect(opticsVerdict('p', { rx: [], tx: [] })).toContain('no optic readings')
        expect(opticsVerdict('p', { rx: [-2.1], tx: [-0.3] })).toContain('optics look normal')
    })
})

describe('inSubnet', () => {
    it('matches /31 and /30 neighbors', () => {
        expect(inSubnet('10.0.0.3', '10.0.0.2/31')).toBe(true)
        expect(inSubnet('10.0.0.4', '10.0.0.2/31')).toBe(false)
        expect(inSubnet('10.0.0.6', '10.0.0.5/30')).toBe(true)
        expect(inSubnet('10.0.0.1', 'bad')).toBe(false)
    })
})

describe('healthCommands', () => {
    it('runs each Junos command once, the second route sample last and after a wait', () => {
        const commands = healthCommands('junos', ['links', 'bgp', 'alarms', 'routes', 'forwarding'])
        const keys = commands.map(command => command.key)
        expect(new Set(keys).size).toBe(keys.length)
        expect(keys[keys.length - 1]).toBe('routes2')
        expect(commands[commands.length - 1]).toEqual({ key: 'routes2', command: 'show route summary', delayMs: CHURN_SAMPLE_MS })
        expect(commands.every(command => command.command.startsWith('show '))).toBe(true)
    })

    it('gives Cisco and Arista the checks they support', () => {
        expect(healthCommands('eos', ['links', 'bgp', 'alarms', 'forwarding']).map(command => command.command)).toEqual(['show interfaces status', 'show ip bgp summary'])
    })
})

describe('analyzeHealth (Junos)', () => {
    const outputs: Record<string, string> = {
        terse: TERSE,
        ifErrors: EXTENSIVE,
        log: LOG,
        bgp: BGP_JUNOS,
        chassisAlarms: ALARMS,
        systemAlarms: 'No alarms currently active',
        routes: ROUTES(20),
        routes2: ROUTES(20),
        krtQueue: 'Routing table add queue: 0 queued',
        fib: FIB(12),
        pfe: PFE(32),
    }
    const all = ['links', 'bgp', 'alarms', 'routes', 'forwarding'] as const

    it('finds the down link, its flapping, the BGP peer it carries and the alarms', () => {
        const findings = analyzeHealth('junos', [...all], outputs)
        const problems = findings.filter(item => item.severity === 'problem').map(item => item.text)
        expect(problems).toEqual(expect.arrayContaining([
            'et-0/0/1 is down but configured (0 inet 10.0.0.2/31). 3 link-down events in the log, down for 40 s.',
            expect.stringMatching(/BGP peer 10\.0\.0\.3 \(AS 65003\) is Active.*Its link et-0\/0\/1 \(10\.0\.0\.2\/31\) is down/),
            'Major chassis alarm: FPC 0 PEM 1 Not Powered.',
        ]))
        // Management ports and enabled ports without config aren't problems.
        expect(problems.join('\n')).not.toMatch(/re0:mgmt-0|et-0\/0\/2 /)
        expect(findings.find(item => item.text.startsWith('Ports:'))?.text).toContain('likely unused: et-0/0/2')
        expect(findings[0].severity).toBe('problem')
    })

    it('calls a port with nothing configured that went down in the log a lost link, and flapping only while up', () => {
        const log = `${LOG}
Dec 20 09:41:00  sw1 mib2d[3120]: SNMP_TRAP_LINK_DOWN: ifIndex 513, ifAdminStatus up(1), ifOperStatus down(2), ifName et-0/0/2
${[1, 2, 3].map(i => `Dec 20 09:4${i}:30  sw1 mib2d[3120]: SNMP_TRAP_LINK_DOWN: ifIndex 514, ifAdminStatus up(1), ifOperStatus down(2), ifName et-0/0/4:0`).join('\n')}`
        const findings = analyzeHealth('junos', ['links'], { ...outputs, log, 'optics:et-0/0/2': 'Physical interface: et-0/0/2\n  Lane 0\n    Laser output power : 0.9 mW / -0.31 dBm\n    Laser receiver power : 0.000 mW / - Inf dBm' })
        const problems = findings.filter(item => item.severity === 'problem').map(item => item.text)
        expect(problems).toContain('et-0/0/2 is down; it was up before (nothing configured on it). 1 link-down event in the log. et-0/0/2: no light received (Rx -Inf dBm): the fiber is unplugged or broken, or the far end isn\'t transmitting.')
        expect(problems.filter(text => text.includes('flapping'))).toEqual([expect.stringMatching(/^et-0\/0\/4:0 is flapping: 3 link-down events/)])
        expect(findings.find(item => item.text.startsWith('Ports:'))?.text).toBe('Ports: 3 up, 2 in use and down, 1 disabled.')
    })

    it('asks for the optics of a port that went down with nothing configured', () => {
        const log = `${LOG}\nDec 20 09:41:00  sw1 mib2d[3120]: SNMP_TRAP_LINK_DOWN: ifIndex 513, ifAdminStatus up(1), ifOperStatus down(2), ifName et-0/0/2`
        expect(followUpCommands('junos', ['links'], { ...outputs, log }).map(command => command.command)).toEqual(['show interfaces diagnostics optics et-0/0/1', 'show interfaces diagnostics optics et-0/0/2'])
    })

    it('says the routing and forwarding tables agree when they do', () => {
        const findings = analyzeHealth('junos', ['routes', 'forwarding'], outputs)
        expect(findings.map(item => item.severity)).toEqual(['ok', 'ok', 'ok'])
        expect(findings.map(item => item.text).join('\n')).toContain('Routing and forwarding tables agree: 12 learned/static routes in inet.0, 12 user routes')
    })

    it('flags churn, holddown and queued kernel updates', () => {
        const findings = analyzeHealth('junos', ['routes'], { ...outputs, routes2: ROUTES(26, 3), krtQueue: 'Routing table add queue: 40 queued' })
        const text = findings.map(item => item.text).join('\n')
        expect(text).toContain('Route churn in 10 s: inet.0 20 → 26 active')
        expect(text).toContain('3 routes in holddown')
        expect(text).toContain('40 route operations waiting in the kernel queue')
    })

    it('flags a control plane / forwarding table mismatch and a PFE mismatch', () => {
        const findings = analyzeHealth('junos', ['forwarding'], { ...outputs, fib: FIB(4), pfe: PFE(9) })
        const problems = findings.filter(item => item.severity === 'problem').map(item => item.text)
        expect(problems[0]).toContain('Control plane and forwarding table disagree: inet.0 has 12 active learned/static routes, the forwarding table (default.inet) has 4 user routes')
        expect(problems[1]).toContain('PFE and kernel forwarding table disagree: default.inet has 24 entries, the PFE has 9 (slot 0)')
    })

    it('says when a command isn\'t available instead of guessing', () => {
        const findings = analyzeHealth('junos', ['forwarding'], { ...outputs, pfe: 'syntax error, expecting <command>.' })
        expect(findings.map(item => item.text).join('\n')).toContain('`show pfe route summary` isn\'t available here')
    })

    it('adds the follow-ups: why the peer is down and what the optic sees', () => {
        const follow = followUpCommands('junos', [...all], outputs)
        expect(follow).toEqual([
            { key: 'bgpNeighbor:10.0.0.3', command: 'show bgp neighbor 10.0.0.3' },
            { key: 'optics:et-0/0/1', command: 'show interfaces diagnostics optics et-0/0/1' },
        ])
        const findings = analyzeHealth('junos', ['links', 'bgp'], {
            ...outputs,
            terse: TERSE.replace('et-0/0/1                up    down', 'et-0/0/1                up    up').replace('et-0/0/1.0              up    down', 'et-0/0/1.0              up    up'),
            'bgpNeighbor:10.0.0.3': `Peer: 10.0.0.3+179 AS 65003 Local: 10.0.0.2 AS 65001
  Type: External    State: Active         Flags: <>
  Last State: OpenSent      Last Event: RecvNotify
  Last Error: Open Message Error`,
        })
        const peer = findings.find(item => item.text.startsWith('BGP peer 10.0.0.3'))!.text
        expect(peer).toContain('Its link et-0/0/1 (10.0.0.2/31) is up.')
        expect(peer).toContain('Last error: Open Message Error.')
        expect(peer).toContain('peer-as or router-id mismatch')

        const optics = analyzeHealth('junos', ['links'], { ...outputs, 'optics:et-0/0/1': 'Laser receiver power  :  0.000 mW / - Inf dBm\nLaser output power  :  0.932 mW / -0.31 dBm' })
        expect(optics.find(item => item.text.startsWith('et-0/0/1 is down'))!.text).toContain('no light received')
    })

    it('formats findings with a headline per device', () => {
        const text = formatFindings('sw1', 'Junos EVO', analyzeHealth('junos', ['alarms'], outputs))
        expect(text.split('\n')[0]).toBe('sw1 (Junos EVO): 1 problem, 1 warning')
        expect(text).toContain('- PROBLEM [alarms] Major chassis alarm: FPC 0 PEM 1 Not Powered.')
        expect(formatFindings('sw2', 'Junos', analyzeHealth('junos', ['alarms'], { chassisAlarms: 'No alarms currently active' })).split('\n')[0]).toBe('sw2 (Junos): no problems found')
    })
})

describe('analyzeHealth (Cisco / Arista)', () => {
    it('counts down ports, skipping shut ones and management', () => {
        const findings = analyzeHealth('ios', ['links'], {
            links: `Interface              IP-Address      OK? Method Status                Protocol
GigabitEthernet0/0     10.0.0.1        YES manual up                    up
GigabitEthernet0/1     unassigned      YES unset  administratively down down
GigabitEthernet0/2     10.0.0.5        YES manual down                  down
Loopback0              10.255.0.2      YES manual up                    up`,
        })
        expect(findings[0].text).toBe('Ports: 1 up, 1 enabled and down (GigabitEthernet0/2).')
        const eos = analyzeHealth('eos', ['links'], {
            links: `Port       Name   Status       Vlan     Duplex Speed  Type            Flags Encapsulation
Et1               connected    1        full   10G    10GBASE-SR
Et2               notconnect   1        full   10G    Not Present
Et3               disabled     1        auto   auto   10GBASE-SR
Et4               errdisabled  1        auto   auto   10GBASE-SR
Ma1               connected    routed   a-full a-1G   10/100/1000`,
        })
        expect(eos[0].text).toBe('Ports: 1 up, 2 enabled and down (Et2, Et4).')
    })

    it('compares the route totals for churn', () => {
        const sample = (n: number) => `Route Source    Networks    Subnets     Replicates  Overhead    Memory (bytes)\nconnected       0           4           0           384         1216\nTotal           1           ${n}          0           1056        3344`
        expect(analyzeHealth('ios', ['routes'], { routes: sample(10), routes2: sample(10) })[0].severity).toBe('ok')
        expect(analyzeHealth('ios', ['routes'], { routes: sample(10), routes2: sample(14) })[0].text).toContain('Route churn in 10 s')
    })
})

describe('analyzeHealth (BGP peer outside every subnet)', () => {
    it('says this end\'s link address is missing when no port is in the peer\'s subnet', () => {
        const terse = 'et-0/0/2:0              up    up\net-0/0/2:1              up    up\net-0/0/2:1.0            up    up   eth-switch'
        const bgp = `Groups: 1 Peers: 1 Down peers: 1
Peer                     AS      InPkt     OutPkt    OutQ   Flaps Last Up/Dwn State|#Active/Received/Accepted/Damped...
10.0.0.4              65101          0          3       0       0        0:40 Active`
        const problems = analyzeHealth('junos', ['bgp'], { bgp, terse, log: '' }).filter(item => item.severity === 'problem').map(item => item.text)
        expect(problems).toEqual([expect.stringContaining('No port here has an address in 10.0.0.4\'s subnet: for a directly connected peer, this end\'s link address is missing or wrong')])
    })
})

describe('withUnreportedFindingsNote', () => {
    const latest = new Map([
        ['sw-a', [
            { severity: 'problem' as const, check: 'links' as const, text: 'et-0/0/6:0 is down but configured (0 inet 10.0.0.4/31).' },
            { severity: 'problem' as const, check: 'bgp' as const, text: 'BGP peer 10.0.0.5 (AS 65102) is Active, down for 40 s, 0 flaps.' },
            { severity: 'problem' as const, check: 'forwarding' as const, text: 'PFE and kernel forwarding table disagree: default.inet has 24 entries, the PFE has 18 (slot 0).' },
            { severity: 'warning' as const, check: 'routes' as const, text: 'Route churn in 10 s: inet.0 10 → 15 active (10 → 15 routes).' },
            { severity: 'warning' as const, check: 'routes' as const, text: '40 route operations waiting in the kernel queue (`show krt queue`): the forwarding table is behind the routing table.' },
            { severity: 'ok' as const, check: 'alarms' as const, text: 'No chassis or system alarms.' },
        ]],
        ['sw-b', [{ severity: 'problem' as const, check: 'alarms' as const, text: 'Major chassis alarm: FPC 0 PEM 1 Not Powered.' }]],
    ])

    it('lists the problems and warnings the answer leaves out, and only those', () => {
        const answer = 'On sw-a, et-0/0/6:0 is down, so BGP peer 10.0.0.5 is down. Fix the fiber first.'
        expect(withUnreportedFindingsNote(answer, latest)).toBe(`${answer}

_Also found by the health check:_
- sw-a: PROBLEM PFE and kernel forwarding table disagree: default.inet has 24 entries, the PFE has 18 (slot 0).
- sw-a: WARNING Route churn in 10 s: inet.0 10 → 15 active (10 → 15 routes).
- sw-a: WARNING 40 route operations waiting in the kernel queue (\`show krt queue\`): the forwarding table is behind the routing table.
- sw-b: PROBLEM Major chassis alarm: FPC 0 PEM 1 Not Powered.`)
    })

    it('leaves an answer that covers everything as it is', () => {
        const answer = 'et-0/0/6:0 down (peer 10.0.0.5); the pfe is 6 entries short; route CHURN and a kernel queue backlog; sw-b has FPC 0 PEM 1 Not Powered.'
        expect(withUnreportedFindingsNote(answer, latest)).toBe(answer)
        expect(withUnreportedFindingsNote('All good.', new Map())).toBe('All good.')
    })

    it('knows an aggregated port the answer names (real switch: ae1 was listed twice)', () => {
        const ae = new Map([['sw-c', [
            { severity: 'problem' as const, check: 'links' as const, text: 'ae1 is down but configured (0 ethernet-switching).' },
            { severity: 'warning' as const, check: 'alarms' as const, text: 'Something without a port or a known topic that runs on for a long while.' },
        ]]])
        const answer = 'sw-c: ae1 is down but configured (0 ethernet-switching). Something without a port or a known topic that runs on for a long while.'
        expect(withUnreportedFindingsNote(answer, ae)).toBe(answer)
        expect(withUnreportedFindingsNote('sw-c is fine.', ae)).toContain('- sw-c: PROBLEM ae1 is down')
    })
})

describe('down ports nobody uses', () => {
    // A lab switch: every port carries Junos EVO's own unit 16386, or the factory switching unit.
    const terse = [
        'Interface               Admin Link Proto    Local                 Remote',
        'et-0/0/0                up    up',
        'et-0/0/0.0              up    up   inet     10.0.0.0/31',
        'et-0/0/1                up    down',
        'et-0/0/1.16386          up    down multiservice',
        'et-0/0/2                up    down',
        'et-0/0/2.16386          up    down multiservice',
        'et-0/0/3                up    down',
        'et-0/0/3.0              up    down eth-switch',
        'et-0/0/4                up    down',
        'et-0/0/4.0              up    down inet     10.0.0.2/31',
        'et-0/0/5                up    down',
        'et-0/0/5.0              up    down eth-switch',
    ].join('\n')

    it('leaves out the internal unit', () => {
        expect(parseJunosTerse(terse).find(port => port.name === 'et-0/0/1')?.units).toEqual([])
    })

    it('reports a routed port down, and only lists switch ports that never went down lately', () => {
        const findings = analyzeHealth('junos', ['links'], { terse, log: '', ifErrors: '' })
        const problems = findings.filter(item => item.severity === 'problem').map(item => item.text)
        expect(problems).toEqual([expect.stringMatching(/^et-0\/0\/4 is down but configured \(0 inet 10\.0\.0\.2\/31\)/)])
        const summary = findings.find(item => item.text.startsWith('Ports:'))?.text
        expect(summary).toContain('1 in use and down')
        expect(summary).toContain('2 switch ports down with no link-down in the log or the last day')
        expect(summary).toContain('2 enabled with nothing configured and down')
    })

    it('still reports a switch port that went down in the log', () => {
        const log = 'Dec 20 10:00:00 sw1 mib2d[1]: SNMP_TRAP_LINK_DOWN: ifIndex 520, ifAdminStatus up(1), ifOperStatus down(2), ifName et-0/0/5'
        const problems = analyzeHealth('junos', ['links'], { terse, log, ifErrors: '' }).filter(item => item.severity === 'problem').map(item => item.text)
        expect(problems.some(text => text.startsWith('et-0/0/5 is down but configured (0 eth-switch). 1 link-down event'))).toBe(true)
    })
})
