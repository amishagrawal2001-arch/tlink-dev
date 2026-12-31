// The agent's topology tool (discover_topology): who is cabled to whom, from
// each open terminal's LLDP neighbors (or links the user gave), matched to
// the other open terminals; and, on request, an eBGP underlay plan for the
// links between them: /31 addresses, loopbacks, AS numbers and the Junos
// lines per device, worked out in code so the addresses are consistent on
// both ends and don't collide with what the devices already use.

import type { ConfigPlatform } from './cliConfig'
import { inSubnet } from './networkHealth'

export interface LldpNeighbor {
    localPort: string
    chassisId: string
    remotePort: string
    systemName: string
}

const lines = (text: string | undefined): string[] => (text ?? '').split(/\r?\n/)

const INTERFACE_NAME = /^(?:[a-z]{2,4}-\d+\/\d+\/\d+(?::\d+)?|ae\d+|re\d:mgmt-\d+|em\d|fxp\d|me\d|[A-Z][A-Za-z-]*\d+(?:\/\d+)*(?::\d+)?)$/

/** Neighbors from `show lldp neighbors` (Junos, Junos EVO, EOS, IOS / IOS XE, NX-OS, IOS XR). */
export function parseLldpNeighbors (text: string | undefined): LldpNeighbor[] {
    const all = lines(text)
    const headerIndex = all.findIndex(line => /Local Interface/i.test(line) && /System Name/i.test(line))
    if (headerIndex >= 0) {
        // Junos: Local Interface, [Parent Interface,] Chassis Id, Port info, System Name.
        const parent = /Parent Interface/i.test(all[headerIndex])
        const out: LldpNeighbor[] = []
        for (const line of all.slice(headerIndex + 1)) {
            const tokens = line.trim().split(/\s+/)
            const min = parent ? 5 : 4
            if (tokens.length < min || !INTERFACE_NAME.test(tokens[0])) {
                continue
            }
            const chassis = tokens[parent ? 2 : 1]
            const rest = tokens.slice(parent ? 3 : 2)
            // The system name has no spaces; a port description can.
            const systemName = rest.length > 1 ? rest[rest.length - 1] : ''
            const remotePort = (rest.length > 1 ? rest.slice(0, -1) : rest).join(' ')
            out.push({ localPort: tokens[0], chassisId: chassis, remotePort, systemName })
        }
        return out
    }
    const cisco = all.findIndex(line => /Device ID/i.test(line) && /Local Intf/i.test(line) && /Port ID/i.test(line))
    if (cisco >= 0) {
        // Device ID, Local Intf, Hold-time, Capability, Port ID.
        const out: LldpNeighbor[] = []
        for (const line of all.slice(cisco + 1)) {
            const tokens = line.trim().split(/\s+/)
            if (tokens.length < 4 || !/^\d+$/.test(tokens[2]) || /^Total/i.test(tokens[0])) {
                continue
            }
            out.push({ localPort: tokens[1], chassisId: '', remotePort: tokens[tokens.length - 1], systemName: tokens[0] })
        }
        return out
    }
    const eos = all.findIndex(line => /^\s*Port\s+Neighbor Device ID\s+Neighbor Port ID/i.test(line))
    if (eos >= 0) {
        const out: LldpNeighbor[] = []
        for (const line of all.slice(eos + 1)) {
            const tokens = line.trim().split(/\s+/)
            if (tokens.length < 4 || !/^\d+$/.test(tokens[tokens.length - 1]) || /^-+$/.test(tokens[0])) {
                continue
            }
            out.push({ localPort: tokens[0], chassisId: '', remotePort: tokens.slice(2, -1).join(' '), systemName: tokens[1] })
        }
        return out
    }
    return []
}

export interface LldpLocal {
    chassisId?: string
    systemName?: string
}

/** This device's own chassis id and name from `show lldp local-information` (Junos) / `show lldp local-info` (EOS). */
export function parseLldpLocal (text: string | undefined): LldpLocal {
    const field = (pattern: RegExp) => pattern.exec(text ?? '')?.[1]?.trim().replace(/^"|"$/g, '')
    return {
        chassisId: field(/Chassis ID\s*:\s*(\S+)/i),
        systemName: field(/System name\s*:\s*(\S+)/i),
    }
}

/** The host name in a CLI prompt: "user@host>", "user@host#", "[vrf:none] root@host:~#", "host#", "RP/0/RP0/CPU0:host#". */
export function hostnameFromPrompt (prompt: string): string | undefined {
    const text = prompt.trim()
    if (/[>#$%]$/.test(text)) {
        // "user@host" or "user@host:path", up to the prompt's last character
        const beforeEnd = text.slice(0, -1)
        const own = beforeEnd.slice(Math.max(...[...'#>$'].map(mark => beforeEnd.lastIndexOf(mark))) + 1)
        const junos = /@([\w.-]+)(?::|$)/.exec(own)
        if (junos) {
            return junos[1]
        }
    }
    const cisco = /^(?:RP\/\d+\/\w+\/CPU\d+:)?([\w.-]+)(?:\([^)]*\))?[>#]\s*$/.exec(text)
    return cisco?.[1]
}

/** Lowercase, without the domain. */
export function shortName (name: string): string {
    return name.trim().toLowerCase().split('.')[0]
}

const MANAGEMENT_PORT = /^(?:re\d:mgmt-\d+|em\d+|fxp\d+|me\d+|vme|Ma\d|Management\d|mgmt\d|MgmtEth)/i

export function isManagementPort (port: string): boolean {
    return MANAGEMENT_PORT.test(port)
}

export interface TopologyDevice {
    /** The terminal's title, as the agent's tools name it. */
    terminal: string
    platform?: ConfigPlatform
    /** Names the device goes by: the terminal title, the prompt's host name, its LLDP system name. */
    names: string[]
    chassisId?: string
    neighbors: LldpNeighbor[]
}

export interface TopologyLink {
    a: string
    aPort: string
    b: string
    bPort: string
    /** Both devices list each other on these ports. */
    bothEnds: boolean
}

/** A link the user (or the model) states: device and port at each end. */
export interface GivenLink {
    a: string
    aPort: string
    b: string
    bPort: string
}

// One end written as text: "spine-1 et-0/0/2:0", or "spine-1:et-0/0/2:0" when the port has a known prefix.
function linkEnd (text: string): { device: string, port: string } | null {
    const words = text.trim().split(/\s+/)
    if (words.length === 2) {
        return { device: words[0], port: words[1] }
    }
    const joined = /^([^\s:]+):((?:et|xe|ge|mge|fte|ae|Ethernet|Eth|Gi|Te|Fo|Hu|GigabitEthernet|TenGigE|HundredGigE)\S*)$/i.exec(text.trim())
    return joined ? { device: joined[1], port: joined[2] } : null
}

/**
 * discover_topology's `links`: objects with a / a_port / b / b_port, or text
 * like "spine-1 et-0/0/2:0 → leaf-1 et-0/0/2:0" (↔, ->, <->, "to", or " - "),
 * as small models write them. Items that can't be read are left out.
 */
export function linksFromArgs (items: unknown): GivenLink[] {
    if (!Array.isArray(items)) {
        return []
    }
    const text = (value: unknown) => typeof value === 'string' ? value.trim() : ''
    const out: GivenLink[] = []
    for (const item of items) {
        if (typeof item === 'string') {
            const sides = item.split(/\s*(?:<->|<=>|↔|⟷|→|->|=>)\s*|\s+(?:-{1,2}|—|–|to)\s+/)
            const [a, b] = sides.length === 2 ? sides.map(linkEnd) : [null, null]
            if (a && b) {
                out.push({ a: a.device, aPort: a.port, b: b.device, bPort: b.port })
            }
            continue
        }
        if (item && typeof item === 'object') {
            const record = item as Record<string, unknown>
            const link = { a: text(record.a), aPort: text(record.a_port ?? record.aPort), b: text(record.b), bPort: text(record.b_port ?? record.bPort) }
            if (link.a && link.aPort && link.b && link.bPort) {
                out.push(link)
            }
        }
    }
    return out
}

/**
 * The given links whose two ports both appear in what the user wrote (case
 * ignored), and the rest: a model may pass cabling it made up.
 */
export function linksTheUserNamed (links: GivenLink[], userText: string): { kept: GivenLink[], dropped: GivenLink[] } {
    const text = userText.toLowerCase()
    const named = (port: string) => new RegExp(`(?<![\\w/:.-])${port.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w/:])`).test(text)
    const kept = links.filter(link => named(link.aPort) && named(link.bPort))
    return { kept, dropped: links.filter(link => !kept.includes(link)) }
}

/**
 * Links given in the arguments checked against the devices: ports missing
 * from a device's `show interfaces terse` (a made-up port), and links LLDP
 * disagrees with. Devices without output aren't checked.
 */
export function checkGivenLinks (links: GivenLink[], outputs: Map<string, { terse?: string, lldp?: string }>): { missing: string[], notes: string[] } {
    const missing: string[] = []
    const notes: string[] = []
    const portsOf = (device: string): Set<string> | null => {
        const text = outputs.get(device)?.terse
        const names = (text ?? '').split(/\r?\n/).map(line => /^(\S+)\s+(?:up|down)\s+(?:up|down)/.exec(line.trim())?.[1]).filter((name): name is string => !!name && !name.includes('.'))
        return names.length ? new Set(names) : null
    }
    for (const link of links) {
        for (const [device, port, peer, peerPort] of [[link.a, link.aPort, link.b, link.bPort], [link.b, link.bPort, link.a, link.aPort]]) {
            const ports = portsOf(device)
            if (ports && !ports.has(port)) {
                missing.push(`${device} ${port}`)
                continue
            }
            const seen = parseLldpNeighbors(outputs.get(device)?.lldp).find(neighbor => neighbor.localPort === port)
            if (seen && shortName(seen.systemName) !== shortName(peer)) {
                notes.push(`LLDP on ${device} shows ${port} connected to ${seen.systemName} ${seen.remotePort}, not ${peer} ${peerPort}.`)
            }
        }
    }
    return { missing: [...new Set(missing)], notes }
}

/**
 * The answer with a plan's lines by device that couldn't be applied
 * (configuration changes off), unless it already shows every line:
 * llama3.1:8b said "review them carefully" and showed none.
 */
export function withUnappliedPlanNote (answer: string, plan: Map<string, string[]> | undefined): string {
    if (!plan?.size || [...plan.values()].every(planned => planned.every(line => answer.includes(line)))) {
        return answer
    }
    const blocks = [...plan].map(([device, planned]) => `**${device}**\n\n\`\`\`text\n${planned.join('\n')}\n\`\`\``)
    return `${answer}\n\n_Planned configuration, not applied (configuration changes are off):_\n\n${blocks.join('\n\n')}`
}

export interface UnmatchedNeighbor {
    from: string
    localPort: string
    name: string
    remotePort: string
    management: boolean
}

export interface Topology {
    links: TopologyLink[]
    unmatched: UnmatchedNeighbor[]
    /** One end says A:p ↔ B:q, the other end disagrees. */
    mismatches: string[]
}

function matchDevice (neighbor: LldpNeighbor, devices: TopologyDevice[], self: TopologyDevice): TopologyDevice | undefined {
    const chassis = neighbor.chassisId.toLowerCase()
    const name = shortName(neighbor.systemName)
    return devices.find(device => device !== self && (
        (chassis && device.chassisId?.toLowerCase() === chassis)
        || (name && device.names.some(item => shortName(item) === name))
    ))
}

/** Links between the open devices from their LLDP neighbors; neighbors with no open terminal are listed apart. */
export function buildTopology (devices: TopologyDevice[]): Topology {
    const links: TopologyLink[] = []
    const unmatched: UnmatchedNeighbor[] = []
    const mismatches: string[] = []
    const key = (link: Omit<TopologyLink, 'bothEnds'>) => [`${link.a}|${link.aPort}`, `${link.b}|${link.bPort}`].sort().join(' ')
    const seen = new Map<string, TopologyLink>()
    for (const device of devices) {
        for (const neighbor of device.neighbors) {
            const peer = matchDevice(neighbor, devices, device)
            if (!peer) {
                unmatched.push({ from: device.terminal, localPort: neighbor.localPort, name: neighbor.systemName || neighbor.chassisId, remotePort: neighbor.remotePort, management: isManagementPort(neighbor.localPort) })
                continue
            }
            // The peer's own row back to this port names its interface exactly
            // (Port info can be a description).
            const back = peer.neighbors.find(row => matchDevice(row, devices, peer) === device && row.remotePort === neighbor.localPort)
                ?? peer.neighbors.find(row => matchDevice(row, devices, peer) === device && row.localPort === neighbor.remotePort)
            const peerPort = back?.localPort ?? neighbor.remotePort
            if (back && back.remotePort !== neighbor.localPort && INTERFACE_NAME.test(back.remotePort)) {
                mismatches.push(`${device.terminal} ${neighbor.localPort} sees ${peer.terminal} ${neighbor.remotePort}, but ${peer.terminal} ${back.localPort} sees ${device.terminal} ${back.remotePort}`)
            }
            const id = key({ a: device.terminal, aPort: neighbor.localPort, b: peer.terminal, bPort: peerPort })
            if (!seen.has(id)) {
                const link = { a: device.terminal, aPort: neighbor.localPort, b: peer.terminal, bPort: peerPort, bothEnds: !!back }
                seen.set(id, link)
                links.push(link)
            }
        }
    }
    return { links, unmatched, mismatches }
}

// ---------------------------------------------------------------- plan

export interface DeviceConfig {
    /** `set interfaces ...` lines by interface. */
    interfaces: Map<string, string[]>
    /** Every inet address configured on any interface. */
    addresses: string[]
    loopback?: string
    asn?: number
    routerId?: string
    /** BGP groups: their type and neighbors. */
    bgpGroups: Map<string, { type?: string, neighbors: Set<string> }>
    policies: Set<string>
}

/** What the plan needs from `show configuration interfaces | display set` and the routing-options, protocols bgp and policy-options ones. */
export function parseJunosDeviceConfig (outputs: { interfaces?: string, routingOptions?: string, bgp?: string, policies?: string }): DeviceConfig {
    const config: DeviceConfig = { interfaces: new Map(), addresses: [], bgpGroups: new Map(), policies: new Set() }
    for (const line of lines(outputs.interfaces)) {
        const match = /^set interfaces (\S+) (.*)$/.exec(line.trim())
        if (!match) {
            continue
        }
        const [, name, rest] = match
        if (name === 'interface-range') {
            const member = /^\S+ member (\S+)/.exec(rest)?.[1]
            if (member) {
                config.interfaces.set(member, [...config.interfaces.get(member) ?? [], line.trim()])
            }
            continue
        }
        config.interfaces.set(name, [...config.interfaces.get(name) ?? [], line.trim()])
        const address = /family inet address (\d{1,3}(?:\.\d{1,3}){3}\/\d+)/.exec(rest)?.[1]
        if (address) {
            config.addresses.push(address)
            if (name === 'lo0' && !config.loopback && rest.startsWith('unit 0 ')) {
                [config.loopback] = address.split('/')
            }
        }
    }
    for (const line of lines(outputs.routingOptions)) {
        const asn = /^set routing-options autonomous-system (\d+)/.exec(line.trim())
        if (asn) {
            config.asn = Number(asn[1])
        }
        const routerId = /^set routing-options router-id (\S+)/.exec(line.trim())
        if (routerId) {
            [, config.routerId] = routerId
        }
    }
    for (const line of lines(outputs.bgp)) {
        const match = /^set protocols bgp group (\S+) ?(.*)$/.exec(line.trim())
        if (!match) {
            continue
        }
        const [, name, rest] = match
        const group = config.bgpGroups.get(name) ?? { neighbors: new Set<string>() }
        const type = /^type (\S+)/.exec(rest)?.[1]
        if (type) {
            group.type = type
        }
        const neighbor = /^neighbor (\S+)/.exec(rest)?.[1]
        if (neighbor) {
            group.neighbors.add(neighbor)
        }
        config.bgpGroups.set(name, group)
    }
    for (const line of lines(outputs.policies)) {
        const policy = /^set policy-options policy-statement (\S+)/.exec(line.trim())?.[1]
        if (policy) {
            config.policies.add(policy)
        }
    }
    return config
}

export interface PlanOptions {
    /** /31s for the links, e.g. "10.200.0.0/24". */
    p2pPool: string
    /** /32 loopbacks, e.g. "10.200.255.0/24". */
    loopbackPool: string
    /** The first AS number for devices that have none. */
    asnStart: number
    /** The BGP group name. */
    group: string
}

export const DEFAULT_PLAN_OPTIONS: PlanOptions = { p2pPool: '10.200.0.0/24', loopbackPool: '10.200.255.0/24', asnStart: 65101, group: 'UNDERLAY' }

export interface PlannedLink extends TopologyLink {
    aAddress: string
    bAddress: string
    /** The two ports already had addresses in one subnet: kept. */
    existing: boolean
}

export interface DevicePlan {
    terminal: string
    asn: number
    asnNew: boolean
    loopback: string
    loopbackNew: boolean
    lines: string[]
    notes: string[]
}

export interface UnderlayPlan {
    links: PlannedLink[]
    devices: DevicePlan[]
    /** Links left out, with why. */
    skipped: string[]
}

function ipToInt (address: string): number {
    return address.split('.').reduce((total, part) => total * 256 + Number(part), 0)
}

function intToIp (value: number): string {
    return [24, 16, 8, 0].map(shift => Math.floor(value / 2 ** shift) % 256).join('.')
}

function poolRange (cidr: string): { first: number, last: number } | null {
    const match = /^(\d{1,3}(?:\.\d{1,3}){3})\/(\d{1,2})$/.exec(cidr.trim())
    if (!match || Number(match[2]) > 31 || Number(match[2]) < 8) {
        return null
    }
    const size = 2 ** (32 - Number(match[2]))
    const first = Math.floor(ipToInt(match[1]) / size) * size
    return { first, last: first + size - 1 }
}

/** Whether `address`/`length` overlaps any prefix in `used`. */
function overlaps (address: string, length: number, used: string[]): boolean {
    return used.some(cidr => inSubnet(address, cidr) || inSubnet(cidr.split('/')[0], `${address}/${length}`))
}

/** The address on `port` that shares a subnet with one on `peerPort`. */
function existingPair (a: { config: DeviceConfig, port: string }, b: { config: DeviceConfig, port: string }): { aAddress: string, bAddress: string } | null {
    const addressesOf = (config: DeviceConfig, port: string) => (config.interfaces.get(port) ?? [])
        .map(line => /family inet address (\d{1,3}(?:\.\d{1,3}){3}\/\d+)/.exec(line)?.[1])
        .filter((item): item is string => !!item)
    for (const aAddress of addressesOf(a.config, a.port)) {
        for (const bAddress of addressesOf(b.config, b.port)) {
            if (inSubnet(bAddress.split('/')[0], aAddress)) {
                return { aAddress, bAddress }
            }
        }
    }
    return null
}

/** Why a port can't take the plan's address: config other than a description, MTU or inet address on unit 0. */
function portConflict (config: DeviceConfig, port: string): string | null {
    const other = (config.interfaces.get(port) ?? []).filter(line => !new RegExp(`^set interfaces ${port.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')} (?:description |mtu |unit 0 description |unit 0 family inet address )`).test(line))
    return other.length ? other[0] : null
}

/**
 * An eBGP underlay over the links: a /31 per link (or the addresses the two
 * ports already share), a loopback and an AS number per device (kept when it
 * has them), and the Junos lines that add only what's missing. Links on
 * management ports, ports with other config, and links between devices in
 * the same AS are left out and listed.
 */
export function planUnderlay (links: TopologyLink[], configs: Map<string, DeviceConfig>, options: PlanOptions = DEFAULT_PLAN_OPTIONS): UnderlayPlan | { error: string } {
    const p2p = poolRange(options.p2pPool)
    const loopbacks = poolRange(options.loopbackPool)
    if (!p2p || !loopbacks) {
        return { error: `Pools must be IPv4 prefixes such as ${DEFAULT_PLAN_OPTIONS.p2pPool}.` }
    }
    if (!/^[A-Za-z][\w-]{0,40}$/.test(options.group)) {
        return { error: 'The BGP group name must be letters, digits, - or _.' }
    }
    const used = [...configs.values()].flatMap(config => config.addresses)
    const skipped: string[] = []
    const usable: TopologyLink[] = []
    for (const link of links) {
        const name = `${link.a} ${link.aPort} ↔ ${link.b} ${link.bPort}`
        const a = configs.get(link.a)
        const b = configs.get(link.b)
        if (!a || !b) {
            skipped.push(`${name}: no configuration read from ${a ? link.b : link.a}`)
        } else if (isManagementPort(link.aPort) || isManagementPort(link.bPort)) {
            skipped.push(`${name}: management port`)
        } else {
            usable.push(link)
        }
    }

    // AS numbers and loopbacks: keep what devices have.
    const terminals = [...new Set(usable.flatMap(link => [link.a, link.b]))]
    const usedAsns = new Set([...configs.values()].map(config => config.asn).filter((asn): asn is number => asn !== undefined))
    const asnOf = new Map<string, { asn: number, fresh: boolean }>()
    let nextAsn = options.asnStart
    for (const terminal of terminals) {
        const existing = configs.get(terminal)!.asn
        if (existing !== undefined) {
            asnOf.set(terminal, { asn: existing, fresh: false })
            continue
        }
        while (usedAsns.has(nextAsn)) {
            nextAsn++
        }
        usedAsns.add(nextAsn)
        asnOf.set(terminal, { asn: nextAsn, fresh: true })
    }
    const loopbackOf = new Map<string, { address: string, fresh: boolean }>()
    let nextLoopback = loopbacks.first + 1
    for (const terminal of terminals) {
        const existing = configs.get(terminal)!.loopback
        if (existing) {
            loopbackOf.set(terminal, { address: existing, fresh: false })
            continue
        }
        while (nextLoopback < loopbacks.last && overlaps(intToIp(nextLoopback), 32, used)) {
            nextLoopback++
        }
        if (nextLoopback >= loopbacks.last) {
            return { error: `The loopback pool ${options.loopbackPool} is full.` }
        }
        const address = intToIp(nextLoopback++)
        used.push(`${address}/32`)
        loopbackOf.set(terminal, { address, fresh: true })
    }

    const planned: PlannedLink[] = []
    let nextP2p = p2p.first
    for (const link of usable) {
        const name = `${link.a} ${link.aPort} ↔ ${link.b} ${link.bPort}`
        const a = configs.get(link.a)!
        const b = configs.get(link.b)!
        if (asnOf.get(link.a)!.asn === asnOf.get(link.b)!.asn) {
            skipped.push(`${name}: both devices are in AS ${asnOf.get(link.a)!.asn}, so eBGP between them won't work`)
            continue
        }
        const pair = existingPair({ config: a, port: link.aPort }, { config: b, port: link.bPort })
        if (pair) {
            planned.push({ ...link, aAddress: pair.aAddress, bAddress: pair.bAddress, existing: true })
            continue
        }
        const conflict = portConflict(a, link.aPort) ?? portConflict(b, link.bPort)
        if (conflict) {
            skipped.push(`${name}: the port already has other configuration (${conflict})`)
            continue
        }
        while (nextP2p + 1 <= p2p.last && overlaps(intToIp(nextP2p), 31, used)) {
            nextP2p += 2
        }
        if (nextP2p + 1 > p2p.last) {
            return { error: `The link pool ${options.p2pPool} is full.` }
        }
        const aAddress = `${intToIp(nextP2p)}/31`
        const bAddress = `${intToIp(nextP2p + 1)}/31`
        used.push(aAddress)
        nextP2p += 2
        planned.push({ ...link, aAddress, bAddress, existing: false })
    }

    const policy = `${options.group}-EXPORT`
    const devices: DevicePlan[] = []
    for (const terminal of terminals) {
        const config = configs.get(terminal)!
        const asn = asnOf.get(terminal)!
        const loopback = loopbackOf.get(terminal)!
        const out: string[] = []
        const notes: string[] = []
        const mine = planned.filter(link => link.a === terminal || link.b === terminal)
        if (!mine.length) {
            continue
        }
        for (const link of mine) {
            const local = link.a === terminal ? { port: link.aPort, address: link.aAddress } : { port: link.bPort, address: link.bAddress }
            const remote = link.a === terminal ? { name: link.b, port: link.bPort } : { name: link.a, port: link.aPort }
            if (!link.existing) {
                out.push(`set interfaces ${local.port} description "to ${remote.name} ${remote.port}"`)
                out.push(`set interfaces ${local.port} unit 0 family inet address ${local.address}`)
            }
        }
        if (loopback.fresh) {
            out.push(`set interfaces lo0 unit 0 family inet address ${loopback.address}/32`)
        }
        if (!config.routerId) {
            out.push(`set routing-options router-id ${loopback.address}`)
        }
        if (asn.fresh) {
            out.push(`set routing-options autonomous-system ${asn.asn}`)
        }
        const group = config.bgpGroups.get(options.group)
        if (group?.type && group.type !== 'external') {
            notes.push(`BGP group ${options.group} exists here as type ${group.type}: no BGP lines were planned; pick another group name.`)
        } else {
            // A peer already configured in another group stays there: Junos refuses one neighbor
            // in two groups, and that session may already be up (seen on a real lab, 2026-12-21).
            const neighbors: string[] = []
            for (const link of mine) {
                const peerTerminal = link.a === terminal ? link.b : link.a
                const [peerAddress] = (link.a === terminal ? link.bAddress : link.aAddress).split('/')
                const other = [...config.bgpGroups].find(([name, item]) => name !== options.group && item.neighbors.has(peerAddress))?.[0]
                if (other) {
                    notes.push(`${peerAddress} (${peerTerminal}) is already a BGP neighbor in group ${other}: left as it is.`)
                } else if (!group?.neighbors.has(peerAddress)) {
                    neighbors.push(`set protocols bgp group ${options.group} neighbor ${peerAddress} peer-as ${asnOf.get(peerTerminal)!.asn}`)
                }
            }
            if (!neighbors.length && !group) {
                notes.push('Every link peer here is already a BGP neighbor: no BGP lines were planned.')
            } else {
                if (config.policies.has(policy)) {
                    notes.push(`Policy ${policy} already exists and is used as it is.`)
                } else if (!group) {
                    out.push(`set policy-options policy-statement ${policy} term loopback from interface lo0.0`)
                    out.push(`set policy-options policy-statement ${policy} term loopback then accept`)
                }
                if (!group) {
                    out.push(`set protocols bgp group ${options.group} type external`)
                    out.push(`set protocols bgp group ${options.group} export ${policy}`)
                    out.push(`set protocols bgp group ${options.group} multipath multiple-as`)
                } else {
                    notes.push(`BGP group ${options.group} exists; only the missing neighbors are added.`)
                }
                out.push(...neighbors)
            }
        }
        devices.push({ terminal, asn: asn.asn, asnNew: asn.fresh, loopback: loopback.address, loopbackNew: loopback.fresh, lines: out, notes })
    }
    return { links: planned, devices, skipped }
}

// ---------------------------------------------------------------- text

/** The topology as lines for the model and the user. */
export function formatTopology (topology: Topology, devices: string[]): string {
    // One device: a sentence per port. From "neighbor: port → port, port → port" gemma4
    // once took a port of the neighbor for one of this device.
    const single = devices.length === 1 && !topology.links.length
    const out: string[] = single
        ? [topology.unmatched.length ? `LLDP neighbors of ${devices[0]}:` : `${devices[0]} has no LLDP neighbors.`]
        : [`Topology of ${devices.length} open devices (${devices.join(', ')}): ${topology.links.length} link${topology.links.length === 1 ? '' : 's'} between them.`]
    for (const link of topology.links) {
        out.push(`- ${link.a} ${link.aPort} ↔ ${link.b} ${link.bPort}${link.bothEnds ? '' : ' (seen from one end only)'}`)
    }
    const groups = new Map<string, UnmatchedNeighbor[]>()
    for (const item of topology.unmatched) {
        const name = item.name || 'unnamed neighbor'
        groups.set(name, [...groups.get(name) ?? [], item])
    }
    if (groups.size) {
        if (!single) { out.push('Neighbors without an open terminal:') }
        for (const [name, items] of groups) {
            const label = `${name}${items.every(item => item.management) ? ' (management)' : ''}`
            if (single) {
                out.push(...items.map(item => `- ${item.localPort} is connected to ${label}, at its port ${item.remotePort}`))
            } else {
                out.push(`- ${label}: ${items.map(item => `${item.from} ${item.localPort} → ${item.remotePort}`).join(', ')}`)
            }
        }
    }
    for (const mismatch of topology.mismatches) {
        out.push(`Cabling disagreement: ${mismatch}`)
    }
    return out.join('\n')
}

/** The plan as lines for the model and the user (the per-device config lines are listed too). */
/**
 * A kept plan, for under the answer: each device's AS and loopback, then both
 * ends of each link. Built here because llama3.1:8b, asked to list the links
 * from the plan, wrote 8 /31s from the two ends of 4 links and left the other
 * 4 out.
 */
export function formatKeptPlan (plan: UnderlayPlan): string {
    return [
        '_Underlay as applied (from the plan):_',
        ...plan.devices.map(device => `- ${device.terminal}: AS ${device.asn}, loopback ${device.loopback}`),
        ...plan.links.map(link => `- ${link.a} ${link.aPort} ${link.aAddress} ↔ ${link.b} ${link.bPort} ${link.bAddress}`),
        ...plan.skipped.map(item => `- Left out: ${item}`),
    ].join('\n')
}

/** The delete line for one planned set line (see planRemovalLines). */
function removalLine (line: string, createdGroups: Set<string>): string | undefined {
    const group = /^set protocols bgp group (\S+)(?: neighbor (\S+))?/.exec(line)
    if (group) {
        return createdGroups.has(group[1]) || !group[2] ? `delete protocols bgp group ${group[1]}` : `delete protocols bgp group ${group[1]} neighbor ${group[2]}`
    }
    const policy = /^set policy-options policy-statement (\S+)/.exec(line)
    if (policy) {
        return `delete policy-options policy-statement ${policy[1]}`
    }
    const description = /^set interfaces (\S+) description /.exec(line)
    if (description) {
        return `delete interfaces ${description[1]} description`
    }
    const routing = /^set routing-options (router-id|autonomous-system) /.exec(line)
    if (routing) {
        return `delete routing-options ${routing[1]}`
    }
    return line.startsWith('set ') ? `delete ${line.slice(4)}` : undefined
}

/**
 * Junos lines that take out what a plan's lines added, so a kept underlay can
 * be removed again: llama3.1:8b, asked to remove one, called propose_config_change
 * with from_plan on each switch and then said it was removed. The plan writes
 * a group's "type external" and the export policy only when it creates them, so
 * those go whole; otherwise only the neighbors it added.
 */
export function planRemovalLines (planned: string[]): string[] {
    const createdGroups = new Set(planned.map(line => /^set protocols bgp group (\S+) type external$/.exec(line)?.[1]).filter((name): name is string => !!name))
    const out: string[] = []
    for (const line of planned) {
        const removal = removalLine(line, createdGroups)
        if (removal && !out.includes(removal)) {
            out.push(removal)
        }
    }
    return out
}

/**
 * The removal lines that `sent` leaves in place: a removal line is covered by
 * a delete of the same statement or of one above it ("delete protocols bgp"
 * covers "delete protocols bgp group UNDERLAY"). llama3.1:8b, asked to remove
 * a kept underlay, deleted the BGP group and left the export policy.
 */
export function removalLinesNotCovered (removal: string[], sent: string[]): string[] {
    const deletes = sent
        .map(line => line.trim().split(/\s+/))
        .filter(words => words[0] === 'delete' && words.length > 1)
        .map(words => words.slice(1))
    return removal.filter(line => {
        const path = line.replace(/^delete\s+/, '').split(/\s+/)
        return !deletes.some(words => words.length <= path.length && words.every((word, i) => word === path[i]))
    })
}

/**
 * Delete lines that match a known line only when case is ignored, with the
 * known spelling: Junos names are case-sensitive, and llama3.1:8b deleted
 * "underlay-export" where the plan had made "UNDERLAY-EXPORT".
 */
export function caseFixedLines (sent: string[], known: Iterable<string>): Map<string, string> {
    const byLower = new Map<string, string>()
    for (const line of known) {
        byLower.set(line.toLowerCase(), line)
    }
    const fixed = new Map<string, string>()
    for (const line of sent) {
        const match = byLower.get(line.toLowerCase())
        if (match && match !== line) {
            fixed.set(line, match)
        }
    }
    return fixed
}

/** The answer with the kept plan under it (see formatKeptPlan). */
export function withKeptPlan (answer: string, keptPlan: string | undefined): string {
    return keptPlan ? `${answer}\n\n${keptPlan}` : answer
}

export function formatPlan (plan: UnderlayPlan, options: PlanOptions): string {
    const out: string[] = [`eBGP underlay plan (group ${options.group}, links from ${options.p2pPool}, loopbacks from ${options.loopbackPool}):`]
    for (const device of plan.devices) {
        out.push(`${device.terminal}: AS ${device.asn}${device.asnNew ? ' (new)' : ' (kept)'}, loopback ${device.loopback}${device.loopbackNew ? ' (new)' : ' (kept)'}`)
    }
    for (const link of plan.links) {
        out.push(`- ${link.a} ${link.aPort} ${link.aAddress} ↔ ${link.b} ${link.bPort} ${link.bAddress}${link.existing ? ' (already addressed)' : ''}`)
    }
    for (const item of plan.skipped) {
        out.push(`Left out: ${item}`)
    }
    for (const device of plan.devices) {
        out.push('', `${device.terminal} (${device.lines.length} line${device.lines.length === 1 ? '' : 's'}):`, ...device.lines.length ? device.lines : ['(nothing to add)'], ...device.notes.map(note => `Note: ${note}`))
    }
    return out.join('\n')
}
