// The agent's health check (check_network_health): which read-only commands
// to run on a device for each check, and reading their output in code, so
// even a small model gets the problems spelled out instead of having to read
// pages of tables. Junos and Junos EVO get every check; EOS, IOS / IOS XE,
// NX-OS and IOS XR get links, BGP and route churn.

import type { ConfigPlatform } from './cliConfig'

export type HealthCheck = 'links' | 'bgp' | 'alarms' | 'routes' | 'forwarding'
export const HEALTH_CHECKS: HealthCheck[] = ['links', 'bgp', 'alarms', 'routes', 'forwarding']

export interface HealthCommand {
    /** Names the output for analyzeHealth. */
    key: string
    command: string
    /** Wait this long before running it (a second sample, to see change). */
    delayMs?: number
}

export const CHURN_SAMPLE_MS = 10000

const JUNOS_COMMANDS: Record<string, string> = {
    terse: 'show interfaces terse',
    ifErrors: 'show interfaces extensive | match "Physical interface|Last flapped|Errors:|Carrier transitions|CRC/Align"',
    log: 'show log messages | match "BGP_NEIGHBOR_STATE_CHANGED|bgp_hold_timeout|SNMP_TRAP_LINK_DOWN|SNMP_TRAP_LINK_UP" | last 200',
    bgp: 'show bgp summary',
    chassisAlarms: 'show chassis alarms',
    systemAlarms: 'show system alarms',
    routes: 'show route summary',
    krtQueue: 'show krt queue',
    fib: 'show route forwarding-table summary',
    pfe: 'show pfe route summary',
}

const CHECK_KEYS: Record<HealthCheck, string[]> = {
    links: ['terse', 'ifErrors', 'log'],
    bgp: ['bgp', 'log', 'terse'],
    alarms: ['chassisAlarms', 'systemAlarms'],
    routes: ['routes', 'routes2', 'krtQueue'],
    forwarding: ['routes', 'fib', 'pfe', 'krtQueue'],
}

const CLI_COMMANDS: Record<Exclude<ConfigPlatform, 'junos'>, Record<string, string>> = {
    eos: { links: 'show interfaces status', bgp: 'show ip bgp summary', routes: 'show ip route summary' },
    ios: { links: 'show ip interface brief', bgp: 'show ip bgp summary', routes: 'show ip route summary' },
    nxos: { links: 'show interface brief', bgp: 'show ip bgp summary', routes: 'show ip route summary' },
    iosxr: { links: 'show ipv4 interface brief', bgp: 'show bgp summary', routes: 'show route summary' },
}

/** The checks a platform supports. */
export function supportedChecks (platform: ConfigPlatform): HealthCheck[] {
    return platform === 'junos' ? HEALTH_CHECKS : ['links', 'bgp', 'routes']
}

/** The commands to run, in order, for these checks; each command once. */
export function healthCommands (platform: ConfigPlatform, checks: HealthCheck[]): HealthCommand[] {
    const wanted = checks.filter(check => supportedChecks(platform).includes(check))
    if (platform !== 'junos') {
        const commands = CLI_COMMANDS[platform]
        const out: HealthCommand[] = []
        for (const check of wanted) {
            out.push({ key: check, command: commands[check] })
            if (check === 'routes') {
                out.push({ key: 'routes2', command: commands.routes, delayMs: CHURN_SAMPLE_MS })
            }
        }
        return out
    }
    const keys = [...new Set(wanted.flatMap(check => CHECK_KEYS[check]))]
    // The second route sample last, so the wait overlaps nothing else.
    keys.sort((a, b) => Number(a === 'routes2') - Number(b === 'routes2'))
    return keys.map(key => key === 'routes2'
        ? { key, command: JUNOS_COMMANDS.routes, delayMs: CHURN_SAMPLE_MS }
        : { key, command: JUNOS_COMMANDS[key] })
}

export type Severity = 'problem' | 'warning' | 'ok' | 'info'

export interface Finding {
    severity: Severity
    check: HealthCheck
    text: string
}

const lines = (text: string | undefined): string[] => (text ?? '').split(/\r?\n/)

/** A device's "not a command here" answer, so a missing command isn't read as empty output. */
export function commandUnsupported (text: string | undefined): boolean {
    return /syntax error|unknown command|invalid input|% ?invalid|not supported|unrecognized command/i.test(text ?? '')
}

// ---------------------------------------------------------------- durations

/**
 * Seconds in a Junos / Cisco duration: "45", "3:05", "9:12:44", "1d 2:03:04",
 * "2w1d 03:04", "1y2w", "01:02:03", "1d02h", "never" (null).
 */
export function parseDuration (text: string): number | null {
    const value = text.trim().replace(/^\(|\s*ago\)?$/g, '').trim()
    if (!value || /^never$/i.test(value)) {
        return null
    }
    let seconds = 0
    const seen = { days: false }
    const units: Record<string, number> = { y: 31536000, w: 604800, d: 86400, h: 3600, m: 60, s: 1 }
    const rest = value.replace(/(\d+)([ywdhms])/g, (_, n: string, unit: string) => {
        seconds += Number(n) * units[unit]
        seen.days ||= 'ywd'.includes(unit)
        return ' '
    }).trim()
    if (rest) {
        const parts = rest.split(':').map(Number)
        if (parts.some(Number.isNaN) || parts.length > 3) {
            return seconds || null
        }
        // After days Junos writes h:mm ("1w2d 03:12 ago"); alone, h:mm:ss or m:ss (BGP "3:05").
        const scale = seen.days && parts.length === 2 ? 60 : 1
        seconds += parts.reduce((total, part) => total * 60 + part, 0) * scale
    }
    return seconds
}

function formatDuration (seconds: number): string {
    if (seconds < 120) {
        return `${seconds} s`
    }
    if (seconds < 7200) {
        return `${Math.round(seconds / 60)} min`
    }
    if (seconds < 172800) {
        return `${Math.round(seconds / 3600)} h`
    }
    return `${Math.round(seconds / 86400)} days`
}

// ---------------------------------------------------------------- interfaces

export interface InterfaceRow {
    name: string
    admin: 'up' | 'down'
    link: 'up' | 'down'
    /** Logical units with their protocol and address, e.g. "inet 10.0.0.1/31". */
    units: string[]
}

// Units Junos adds by itself (16386 on every port, 32767 for VLAN tagging).
const INTERNAL_UNIT = /^(?:16386|32767)$/
// Ports that carry traffic; management, loopback and internal interfaces aren't checked.
const DATA_PORT = /^(?:et|xe|ge|mge|fte|ae)-?\d/

/** Physical data ports from `show interfaces terse` (Junos, EVO). */
export function parseJunosTerse (text: string | undefined): InterfaceRow[] {
    const ports = new Map<string, InterfaceRow>()
    for (const line of lines(text)) {
        const match = /^(\S+)\s+(up|down)\s+(up|down)(?:\s+(.*))?$/.exec(line.trim())
        if (!match) {
            continue
        }
        const [, name, admin, link, rest = ''] = match
        const [physical] = name.split('.')
        if (!DATA_PORT.test(physical)) {
            continue
        }
        if (name === physical) {
            ports.set(name, { name, admin: admin as 'up' | 'down', link: link as 'up' | 'down', units: ports.get(name)?.units ?? [] })
        } else if (INTERNAL_UNIT.test(name.slice(physical.length + 1))) {
            // Junos EVO puts unit 16386 (multiservice) on every port: not configuration.
            continue
        } else {
            const port = ports.get(physical) ?? { name: physical, admin: 'up', link: 'down', units: [] }
            port.units.push(`${name.slice(physical.length + 1)} ${rest.trim().replace(/\s+/g, ' ')}`.trim())
            ports.set(physical, port)
        }
    }
    return [...ports.values()]
}

export interface InterfaceErrors {
    name: string
    up: boolean
    lastFlapSeconds: number | null
    inputErrors: number
    framingErrors: number
    crcErrors: number
    carrierTransitions: number
}

function counter (line: string, label: string): number {
    const match = new RegExp(`(?:^|[\\s,])${label}: (\\d+)`).exec(line)
    return match ? Number(match[1]) : 0
}

/** Error counters and last flap per port, from `show interfaces extensive | match ...`. */
export function parseJunosInterfaceErrors (text: string | undefined): InterfaceErrors[] {
    const out: InterfaceErrors[] = []
    let current: InterfaceErrors | null = null
    for (const line of lines(text)) {
        const physical = /Physical interface: ([^,\s]+),.*Physical link is (\w+)/.exec(line)
        if (physical) {
            current = { name: physical[1], up: /^up$/i.test(physical[2]), lastFlapSeconds: null, inputErrors: 0, framingErrors: 0, crcErrors: 0, carrierTransitions: 0 }
            out.push(current)
            continue
        }
        if (!current) {
            continue
        }
        const flap = /Last flapped\s*:\s*(.*)$/.exec(line)
        if (flap) {
            const ago = /\(([^)]*) ago\)/.exec(flap[1])
            current.lastFlapSeconds = ago ? parseDuration(ago[1]) : null
        } else if (line.includes('Carrier transitions:')) {
            current.carrierTransitions = counter(line, 'Carrier transitions')
        } else if (/^\s*Errors: \d+/.test(line)) {
            current.inputErrors = counter(line, 'Errors')
            current.framingErrors = counter(line, 'Framing errors')
        } else {
            const crc = /CRC\/Align errors\s+(\d+)/.exec(line)
            if (crc) {
                current.crcErrors = Number(crc[1])
            }
        }
    }
    return out.filter(item => DATA_PORT.test(item.name))
}

// ---------------------------------------------------------------- BGP

export interface BgpPeer {
    peer: string
    as: string
    state: string
    established: boolean
    flaps: number | null
    upDownSeconds: number | null
    upDown: string
}

const PEER_ADDRESS = /^(?:\d{1,3}(?:\.\d{1,3}){3}|[0-9a-f]*:[0-9a-f:]+)(?:\+\d+)?$/i
const JUNOS_STATE = /^(?:Establ|Active|Connect|Idle|OpenSent|OpenConfirm|\d+\/\d+\/\d+\/\d+)$/

const CISCO_UP_DOWN = /^(?:never|\d+[ywdhms]\S*|\d{1,2}:\d{2}(?::\d{2})?)$/i

/** Peers from `show bgp summary` (Junos) or `show ip bgp summary` / `show bgp summary` (EOS, IOS, NX-OS, IOS XR). */
export function parseBgpSummary (text: string | undefined): BgpPeer[] {
    const peers: BgpPeer[] = []
    // Cisco and Arista tables have "Up/Down" and "PfxRcd" columns; Junos has "Last Up/Dwn".
    const cisco = !(text ?? '').includes('Last Up/Dwn') && /Up\/Down|PfxRcd/.test(text ?? '')
    for (const line of lines(text)) {
        const tokens = line.trim().split(/\s+/)
        if (tokens.length < 4 || !PEER_ADDRESS.test(tokens[0])) {
            continue
        }
        const peer = tokens[0].replace(/\+\d+$/, '')
        if (cisco) {
            // Neighbor V|Spk AS MsgRcvd MsgSent [TblVer] InQ OutQ Up/Down State/PfxRcd ...
            const upIndex = tokens.findIndex((token, index) => index > 3 && CISCO_UP_DOWN.test(token))
            if (upIndex < 0 || upIndex + 1 >= tokens.length) {
                continue
            }
            const state = tokens[upIndex + 1]
            const established = /^\d+$/.test(state) || /^Estab/i.test(state)
            peers.push({ peer, as: tokens[2], state: established ? 'Established' : state, established, flaps: null, upDown: tokens[upIndex], upDownSeconds: parseDuration(tokens[upIndex]) })
            continue
        }
        // Junos: Peer AS InPkt OutPkt OutQ Flaps Last-Up/Dwn State|#Active/Received/Accepted/Damped
        if (!/^\d+$/.test(tokens[1]) || tokens.length < 8) {
            continue
        }
        const stateIndex = tokens.findIndex((token, index) => index >= 7 && JUNOS_STATE.test(token))
        if (stateIndex < 0) {
            continue
        }
        const state = tokens[stateIndex]
        const established = state === 'Establ' || state.includes('/')
        const upDown = tokens.slice(6, stateIndex).join(' ')
        peers.push({ peer, as: tokens[1], state: established ? 'Established' : state, established, flaps: Number(tokens[5]), upDown, upDownSeconds: parseDuration(upDown) })
    }
    return peers
}

// ---------------------------------------------------------------- alarms

export interface Alarm {
    severity: string
    description: string
}

/** Rows from `show chassis alarms` / `show system alarms` (Junos). */
export function parseJunosAlarms (text: string | undefined): Alarm[] {
    const alarms: Alarm[] = []
    for (const line of lines(text)) {
        const match = /^\s*\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}(?:\s+\S+)?\s+(Major|Minor|Critical|Warning|Red|Yellow)\s+(.+?)\s*$/i.exec(line)
        if (match) {
            alarms.push({ severity: match[1], description: match[2] })
        }
    }
    return alarms
}

// ---------------------------------------------------------------- routes

export interface RouteTable {
    table: string
    destinations: number
    routes: number
    active: number
    holddown: number
    hidden: number
    /** Active routes per protocol (Direct, Local, BGP, Static, ...). */
    protocols: Record<string, number>
}

/** Tables from `show route summary` (Junos). */
export function parseJunosRouteSummary (text: string | undefined): RouteTable[] {
    const tables: RouteTable[] = []
    let current: RouteTable | null = null
    for (const line of lines(text)) {
        const table = /^(\S+): (\d+) destinations, (\d+) routes \((\d+) active, (\d+) holddown, (\d+) hidden\)/.exec(line)
        if (table) {
            current = { table: table[1], destinations: Number(table[2]), routes: Number(table[3]), active: Number(table[4]), holddown: Number(table[5]), hidden: Number(table[6]), protocols: {} }
            tables.push(current)
            continue
        }
        const protocol = /^\s+([\w-]+):\s+(\d+) routes,\s+(\d+) active/.exec(line)
        if (protocol && current) {
            current.protocols[protocol[1]] = Number(protocol[3])
        }
    }
    return tables
}

/** Route counts from `show ip route summary` / `show route summary` (EOS, IOS, NX-OS, IOS XR): the total line's first number. */
export function parseCliRouteTotal (text: string | undefined): number | null {
    for (const line of lines(text)) {
        const total = /^\s*(?:Total|Totals)\b\D*(\d+)/i.exec(line)
        if (total) {
            return Number(total[1])
        }
    }
    return null
}

/** The route summary's total line with its numbers (all columns, so IOS's subnets count too), to compare two samples. */
export function cliRouteTotalLine (text: string | undefined): string | null {
    const line = lines(text).find(item => /^\s*(?:Total|Totals)\b\D*\d/i.test(item))
    return line ? line.trim().replace(/\s+/g, ' ') : null
}

/** Queued kernel route operations from `show krt queue` (Junos): the sum of every queue. */
export function parseKrtQueue (text: string | undefined): number | null {
    let total = 0
    let seen = false
    for (const line of lines(text)) {
        const match = /:\s*(\d+) queued/.exec(line)
        if (match) {
            total += Number(match[1])
            seen = true
        }
    }
    return seen ? total : null
}

export interface FibTable {
    table: string
    counts: Record<string, number>
}

/** Route counts per type (user, perm, intf, dest, ...) from `show route forwarding-table summary` (Junos). */
export function parseJunosFibSummary (text: string | undefined): FibTable[] {
    const tables: FibTable[] = []
    let current: FibTable | null = null
    for (const line of lines(text)) {
        const table = /^Routing table:\s+(\S+)/.exec(line)
        if (table) {
            current = { table: table[1], counts: {} }
            tables.push(current)
            continue
        }
        const count = /^\s+([\w-]+):\s+(\d+) routes/.exec(line)
        if (count && current) {
            current.counts[count[1]] = Number(count[2])
        }
    }
    return tables
}

/** IPv4 routes in the PFE's default table from `show pfe route summary` (Junos), per slot. */
export function parseJunosPfeRoutes (text: string | undefined): number[] {
    const counts: number[] = []
    let inIpv4 = false
    for (const line of lines(text)) {
        if (/IPv4 Route Tables?:/i.test(line)) {
            inIpv4 = true
        } else if (/IPv6 Route Tables?:|MPLS Route Tables?:|^Slot \d+/i.test(line)) {
            inIpv4 = false
        } else if (inIpv4) {
            const match = /^\s*Default\s+(\d+)/.exec(line)
            if (match) {
                counts.push(Number(match[1]))
                inIpv4 = false
            }
        }
    }
    return counts
}

// ---------------------------------------------------------------- log

export interface LogEvents {
    /** BGP state changes and hold-timer expiries per peer. */
    bgp: Map<string, number>
    /** Link down events per interface. */
    linkDown: Map<string, number>
}

/** Counts BGP and link events in `show log messages | match ...` (Junos). */
export function parseJunosLog (text: string | undefined): LogEvents {
    const events: LogEvents = { bgp: new Map(), linkDown: new Map() }
    const bump = (map: Map<string, number>, key: string) => map.set(key, (map.get(key) ?? 0) + 1)
    for (const line of lines(text)) {
        const bgp = /(?:BGP_NEIGHBOR_STATE_CHANGED|bgp_hold_timeout).*?(?:peer|to)\s+(\d{1,3}(?:\.\d{1,3}){3}|[0-9a-f]*:[0-9a-f:]+)/i.exec(line)
        if (bgp) {
            bump(events.bgp, bgp[1])
            continue
        }
        const link = /SNMP_TRAP_LINK_DOWN:.*ifName ([\w/:.-]+)/.exec(line)
        if (link) {
            bump(events.linkDown, link[1])
        }
    }
    return events
}

// ---------------------------------------------------------------- follow-ups

export interface BgpNeighborDetail {
    state?: string
    lastState?: string
    lastEvent?: string
    lastError?: string
    lastFlapEvent?: string
}

/** The fields that explain a down session, from `show bgp neighbor <peer>` (Junos). */
export function parseJunosBgpNeighbor (text: string | undefined): BgpNeighborDetail {
    const detail: BgpNeighborDetail = {}
    const field = (pattern: RegExp) => pattern.exec(text ?? '')?.[1]?.trim()
    detail.state = field(/\bState: (\w+)/)
    detail.lastState = field(/Last State: (\w+)/)
    detail.lastEvent = field(/Last Event: (\w+)/)
    detail.lastError = field(/Last Error: ([^\r\n]+)/)
    detail.lastFlapEvent = field(/Last flap event: ([^\r\n]+)/)
    return detail
}

/** What a session's last error usually means. */
export function bgpErrorHint (detail: BgpNeighborDetail): string {
    const error = detail.lastError ?? ''
    if (/Open Message Error/i.test(error)) {
        return 'the peer rejected the OPEN message: usually a peer-as or router-id mismatch, or an authentication key that differs'
    }
    if (/Hold Timer Expired/i.test(error)) {
        return 'keepalives stopped arriving: look for link errors, an MTU mismatch or a busy CPU on either side'
    }
    if (/Cease/i.test(error)) {
        return 'the peer closed the session (shut down there, or a prefix limit reached)'
    }
    if (/Update Message Error/i.test(error)) {
        return 'the peer sent an UPDATE this router rejected'
    }
    if (/^(?:Active|Connect|Idle)$/i.test(detail.state ?? '') && (!error || /^None$/i.test(error))) {
        return 'the TCP session to the peer isn\'t connecting: ping the peer address, and check the neighbor address and peer-as on both sides and filters on TCP port 179'
    }
    return ''
}

export interface OpticsReading {
    /** dBm per lane; -Infinity when the device prints "- Inf". */
    rx: number[]
    tx: number[]
}

const DBM = '(-\\s*Inf|-?\\d+(?:\\.\\d+)?)\\s*dBm'

/** Receive and transmit power per lane from `show interfaces diagnostics optics <port>` (Junos). */
export function parseJunosOptics (text: string | undefined): OpticsReading {
    const reading: OpticsReading = { rx: [], tx: [] }
    const value = (raw: string) => /inf/i.test(raw) ? -Infinity : Number(raw.replace(/\s+/g, ''))
    for (const line of lines(text)) {
        const rx = new RegExp(`(?:Laser receiver power|Receiver signal average optical power|Laser rx power)\\s*:.*?${DBM}`, 'i').exec(line)
        if (rx) {
            reading.rx.push(value(rx[1]))
            continue
        }
        const tx = new RegExp(`(?:Laser output power|Laser tx power)\\s*:.*?${DBM}`, 'i').exec(line)
        if (tx) {
            reading.tx.push(value(tx[1]))
        }
    }
    return reading
}

const NO_LIGHT_DBM = -30
const LOW_RX_DBM = -14

function formatDbm (values: number[]): string {
    return values.map(item => Number.isFinite(item) ? item.toFixed(2) : '-Inf').join(', ')
}

/** What an optic's readings say about a down port. */
export function opticsVerdict (port: string, reading: OpticsReading): string {
    if (!reading.rx.length && !reading.tx.length) {
        return `${port}: no optic readings (a copper or DAC cable, or no module).`
    }
    if (reading.tx.length && reading.tx.every(item => item < NO_LIGHT_DBM)) {
        return `${port}: this end isn't transmitting (Tx ${formatDbm(reading.tx)} dBm): optic fault, or the port is disabled.`
    }
    if (reading.rx.length && reading.rx.every(item => item < NO_LIGHT_DBM)) {
        return `${port}: no light received (Rx ${formatDbm(reading.rx)} dBm): the fiber is unplugged or broken, or the far end isn't transmitting.`
    }
    const dark = reading.rx.map((item, lane) => ({ item, lane })).filter(entry => entry.item < NO_LIGHT_DBM)
    if (dark.length) {
        return `${port}: no light on lane${dark.length === 1 ? '' : 's'} ${dark.map(entry => entry.lane).join(', ')} (Rx ${formatDbm(reading.rx)} dBm): a fiber pair or the far end's lane is faulty.`
    }
    if (reading.rx.some(item => item < LOW_RX_DBM)) {
        return `${port}: low receive power (Rx ${formatDbm(reading.rx)} dBm): a dirty or bent fiber, or a run too long for the optic.`
    }
    return `${port}: optics look normal (Rx ${formatDbm(reading.rx)} dBm), so check the far end's port: is it enabled, at the same speed and FEC?`
}

const MAX_FOLLOW_UPS = 4

/**
 * Second-round commands for what the first round found down (Junos): the
 * session details of down BGP peers and the optics of in-use ports that
 * are down, at most 4 of each.
 */
export function followUpCommands (platform: ConfigPlatform, checks: HealthCheck[], outputs: Partial<Record<string, string>>): HealthCommand[] {
    if (platform !== 'junos') {
        return []
    }
    const out: HealthCommand[] = []
    if (checks.includes('bgp')) {
        for (const peer of parseBgpSummary(outputs.bgp).filter(item => !item.established).slice(0, MAX_FOLLOW_UPS)) {
            out.push({ key: `bgpNeighbor:${peer.peer}`, command: `show bgp neighbor ${peer.peer}` })
        }
    }
    if (checks.includes('links')) {
        const wentDown = parseJunosLog(outputs.log).linkDown
        const down = parseJunosTerse(outputs.terse).filter(port => port.admin === 'up' && port.link === 'down' && (port.units.length || wentDown.has(port.name)) && !port.name.startsWith('ae'))
        for (const port of down.slice(0, MAX_FOLLOW_UPS)) {
            out.push({ key: `optics:${port.name}`, command: `show interfaces diagnostics optics ${port.name}` })
        }
    }
    return out
}

// ---------------------------------------------------------------- addresses

function ipv4ToInt (address: string): number | null {
    const parts = address.split('.').map(Number)
    if (parts.length !== 4 || parts.some(part => !Number.isInteger(part) || part < 0 || part > 255)) {
        return null
    }
    return ((parts[0] << 24) >>> 0) + (parts[1] << 16) + (parts[2] << 8) + parts[3]
}

/** Whether `address` is in the subnet of `cidr` ("10.0.0.1/31"). */
export function inSubnet (address: string, cidr: string): boolean {
    const [network, bits] = cidr.split('/')
    const ip = ipv4ToInt(address)
    const net = ipv4ToInt(network)
    const length = Number(bits)
    if (ip === null || net === null || !Number.isInteger(length) || length < 8 || length > 32) {
        return false
    }
    const mask = length === 32 ? 0xffffffff : (~((1 << (32 - length)) - 1)) >>> 0
    return ((ip & mask) >>> 0) === ((net & mask) >>> 0)
}

/** The data port with an inet address in the same subnet as `peer`. */
function portToward (peer: string, ports: InterfaceRow[]): { port: InterfaceRow, address: string } | null {
    for (const port of ports) {
        for (const unit of port.units) {
            const address = /\binet\s+(\d{1,3}(?:\.\d{1,3}){3}\/\d+)/.exec(unit)?.[1]
            if (address && inSubnet(peer, address)) {
                return { port, address }
            }
        }
    }
    return null
}

// ---------------------------------------------------------------- analysis

const RECENT_SECONDS = 3600
/** A port that went down within this long still counts as lost. */
const RECENT_DOWN_SECONDS = 86400
/** A unit that only puts the port in switching (`0 eth-switch`), as switches ship every port. */
const SWITCHING_ONLY_UNIT = /^\d+\s+(?:eth-switch|multiservice)$/
const FLAPPING_EVENTS = 3

function list (items: string[], max = 8): string {
    return items.length > max ? `${items.slice(0, max).join(', ')} and ${items.length - max} more` : items.join(', ')
}

function analyzeLinks (outputs: Partial<Record<string, string>>, findings: Finding[]): void {
    const ports = parseJunosTerse(outputs.terse)
    if (!ports.length) {
        findings.push({ severity: 'info', check: 'links', text: 'No data ports in `show interfaces terse`.' })
        return
    }
    const log = parseJunosLog(outputs.log)
    const counters = new Map(parseJunosInterfaceErrors(outputs.ifErrors).map(item => [item.name, item]))
    const downsOf = (name: string) => log.linkDown.get(name) ?? 0
    const enabled = ports.filter(port => port.admin === 'up')
    // Went down lately: link-down events in the log, or a flap in the last day.
    const recentlyDown = (port: InterfaceRow) => {
        const since = counters.get(port.name)?.lastFlapSeconds
        return downsOf(port.name) > 0 || since !== null && since !== undefined && since < RECENT_DOWN_SECONDS
    }
    // Down and in use: routed or otherwise set up (an address, a LAG), or seen going down lately.
    // A switch's factory switching unit on every port isn't use: a lab QFX with
    // nothing plugged in had 60 such "problems" and the answer timed out.
    const lost = enabled.filter(port => port.link === 'down' && (port.units.some(unit => !SWITCHING_ONLY_UNIT.test(unit)) || recentlyDown(port)))
    const switchingDown = enabled.filter(port => port.link === 'down' && !lost.includes(port) && port.units.length)
    const idleDown = enabled.filter(port => port.link === 'down' && !lost.includes(port) && !port.units.length)
    for (const port of lost) {
        const optics = outputs[`optics:${port.name}`]
        const verdict = optics === undefined ? '' : ` ${commandUnsupported(optics) ? 'Optics readings aren\'t available here.' : opticsVerdict(port.name, parseJunosOptics(optics))}`
        const downs = downsOf(port.name)
        const since = counters.get(port.name)?.lastFlapSeconds
        const history = downs ? ` ${downs} link-down event${downs === 1 ? '' : 's'} in the log${since !== null && since !== undefined ? `, down for ${formatDuration(since)}` : ''}.` : ''
        const what = port.units.length ? `is down but configured (${list(port.units, 3)}).` : 'is down; it was up before (nothing configured on it).'
        findings.push({ severity: 'problem', check: 'links', text: `${port.name} ${what}${history}${verdict}` })
    }
    const up = enabled.filter(port => port.link === 'up').length
    const adminDown = ports.length - enabled.length
    findings.push({
        severity: lost.length ? 'info' : 'ok',
        check: 'links',
        text: `Ports: ${up} up, ${lost.length} in use and down${switchingDown.length ? `, ${switchingDown.length} switch ports down with no link-down in the log or the last day (nothing plugged in?: ${list(switchingDown.map(port => port.name), 6)})` : ''}${idleDown.length ? `, ${idleDown.length} enabled with nothing configured and down (likely unused: ${list(idleDown.map(port => port.name), 6)})` : ''}${adminDown ? `, ${adminDown} disabled` : ''}.`,
    })

    for (const item of counters.values()) {
        const downs = downsOf(item.name)
        const reported = lost.some(port => port.name === item.name)
        if (downs >= FLAPPING_EVENTS && !reported) {
            findings.push({ severity: 'problem', check: 'links', text: `${item.name} is flapping: ${downs} link-down events in the log${item.lastFlapSeconds !== null ? `, last change ${formatDuration(item.lastFlapSeconds)} ago` : ''}.` })
        } else if (item.up && item.lastFlapSeconds !== null && item.lastFlapSeconds < RECENT_SECONDS) {
            findings.push({ severity: 'warning', check: 'links', text: `${item.name} came up ${formatDuration(item.lastFlapSeconds)} ago (${item.carrierTransitions} carrier transitions since the counters were cleared).` })
        }
        const errors = [
            item.inputErrors ? `${item.inputErrors} input errors` : '',
            item.crcErrors ? `${item.crcErrors} CRC/align errors` : '',
            item.framingErrors ? `${item.framingErrors} framing errors` : '',
        ].filter(Boolean)
        if (errors.length) {
            findings.push({ severity: 'warning', check: 'links', text: `${item.name}: ${errors.join(', ')} (counters since last clear; recheck to see if they grow).` })
        }
    }
}

function analyzeBgp (outputs: Partial<Record<string, string>>, findings: Finding[]): void {
    const peers = parseBgpSummary(outputs.bgp)
    if (!peers.length) {
        findings.push({
            severity: 'info',
            check: 'bgp',
            text: /BGP is not running|not running|not active/i.test(outputs.bgp ?? '') ? 'BGP is not running.' : 'No BGP peers.',
        })
        return
    }
    const log = parseJunosLog(outputs.log)
    const ports = parseJunosTerse(outputs.terse)
    for (const peer of peers) {
        const events = log.bgp.get(peer.peer) ?? 0
        const flaps = peer.flaps === null ? '' : `, ${peer.flaps} flap${peer.flaps === 1 ? '' : 's'}`
        if (!peer.established) {
            const toward = portToward(peer.peer, ports)
            // A directly connected peer needs an address of ours in its subnet; a loopback (multihop or iBGP) peer doesn't.
            const noSubnet = /^\d{1,3}(?:\.\d{1,3}){3}$/.test(peer.peer) && ports.length
                ? ` No port here has an address in ${peer.peer}'s subnet: for a directly connected peer, this end's link address is missing or wrong (a multihop or iBGP peer on a loopback doesn't need one).`
                : ''
            const link = !toward
                ? noSubnet
                : toward.port.link === 'down'
                    ? ` Its link ${toward.port.name} (${toward.address}) is down: that is the likely cause, so fix the link first.`
                    : ` Its link ${toward.port.name} (${toward.address}) is up.`
            const detailText = outputs[`bgpNeighbor:${peer.peer}`]
            const detail = detailText ? parseJunosBgpNeighbor(detailText) : null
            const why = detail
                ? [
                    detail.lastError && !/^None$/i.test(detail.lastError) ? ` Last error: ${detail.lastError}.` : '',
                    detail.lastState ? ` Last state ${detail.lastState}${detail.lastEvent ? ` (event ${detail.lastEvent})` : ''}.` : '',
                    bgpErrorHint(detail) && !toward?.port.link.includes('down') ? ` Meaning: ${bgpErrorHint(detail)}.` : '',
                ].join('')
                : ''
            findings.push({ severity: 'problem', check: 'bgp', text: `BGP peer ${peer.peer} (AS ${peer.as}) is ${peer.state}${peer.upDownSeconds !== null ? `, down for ${formatDuration(peer.upDownSeconds)}` : ''}${flaps}.${link}${why}` })
        } else if (events >= FLAPPING_EVENTS) {
            findings.push({ severity: 'problem', check: 'bgp', text: `BGP peer ${peer.peer} (AS ${peer.as}) is flapping: ${events} state changes in the log${flaps}.` })
        } else if (peer.upDownSeconds !== null && peer.upDownSeconds < RECENT_SECONDS && (peer.flaps ?? 0) > 0) {
            findings.push({ severity: 'warning', check: 'bgp', text: `BGP peer ${peer.peer} (AS ${peer.as}) came up ${formatDuration(peer.upDownSeconds)} ago${flaps}.` })
        }
    }
    const up = peers.filter(peer => peer.established).length
    findings.push({ severity: up === peers.length ? 'ok' : 'info', check: 'bgp', text: `BGP: ${up} of ${peers.length} peers established.` })
}

function analyzeAlarms (outputs: Partial<Record<string, string>>, findings: Finding[]): void {
    const alarms = [
        ...parseJunosAlarms(outputs.chassisAlarms).map(alarm => ({ ...alarm, kind: 'chassis' })),
        ...parseJunosAlarms(outputs.systemAlarms).map(alarm => ({ ...alarm, kind: 'system' })),
    ]
    for (const alarm of alarms) {
        const major = /major|critical|red/i.test(alarm.severity)
        findings.push({ severity: major ? 'problem' : 'warning', check: 'alarms', text: `${alarm.severity} ${alarm.kind} alarm: ${alarm.description}.` })
    }
    if (!alarms.length) {
        const known = [outputs.chassisAlarms, outputs.systemAlarms].some(text => /No alarms currently active/i.test(text ?? ''))
        findings.push({ severity: known ? 'ok' : 'info', check: 'alarms', text: known ? 'No chassis or system alarms.' : 'Alarm output not recognized.' })
    }
}

function analyzeRoutes (outputs: Partial<Record<string, string>>, findings: Finding[], platform: ConfigPlatform): void {
    const seconds = Math.round(CHURN_SAMPLE_MS / 1000)
    if (platform !== 'junos') {
        const before = cliRouteTotalLine(outputs.routes)
        const after = cliRouteTotalLine(outputs.routes2)
        if (before === null || after === null) {
            findings.push({ severity: 'info', check: 'routes', text: 'Route summary not recognized.' })
        } else if (before !== after) {
            findings.push({ severity: 'warning', check: 'routes', text: `Route churn in ${seconds} s: "${before}" → "${after}".` })
        } else {
            findings.push({ severity: 'ok', check: 'routes', text: `Routes stable for ${seconds} s (${parseCliRouteTotal(outputs.routes2)} routes).` })
        }
        return
    }
    const before = parseJunosRouteSummary(outputs.routes)
    const after = parseJunosRouteSummary(outputs.routes2)
    if (!before.length || !after.length) {
        findings.push({ severity: 'info', check: 'routes', text: 'Route summary not recognized.' })
        return
    }
    const changes: string[] = []
    for (const table of after) {
        const old = before.find(item => item.table === table.table)
        if (old && (old.active !== table.active || old.routes !== table.routes)) {
            changes.push(`${table.table} ${old.active} → ${table.active} active (${old.routes} → ${table.routes} routes)`)
        }
        if (table.holddown) {
            changes.push(`${table.table} has ${table.holddown} routes in holddown`)
        }
        if (table.hidden) {
            findings.push({ severity: 'warning', check: 'routes', text: `${table.table} has ${table.hidden} hidden routes (unusable next hop or rejected by policy; \`show route hidden\` lists them).` })
        }
    }
    const queued = parseKrtQueue(outputs.krtQueue)
    if (changes.length) {
        findings.push({ severity: 'warning', check: 'routes', text: `Route churn in ${seconds} s: ${changes.join('; ')}.` })
    } else {
        findings.push({ severity: 'ok', check: 'routes', text: `Routes stable for ${seconds} s: ${after.map(table => `${table.table} ${table.active} active`).join(', ')}.` })
    }
    if (queued) {
        findings.push({ severity: 'warning', check: 'routes', text: `${queued} route operations waiting in the kernel queue (\`show krt queue\`): the forwarding table is behind the routing table.` })
    }
}

// Active routes that the forwarding table doesn't list as "user" routes.
const NOT_USER_ROUTES = new Set(['Direct', 'Local', 'Access-internal', 'Access'])

function analyzeForwarding (outputs: Partial<Record<string, string>>, findings: Finding[]): void {
    const rib = parseJunosRouteSummary(outputs.routes).find(table => table.table === 'inet.0')
    const fib = parseJunosFibSummary(outputs.fib).find(table => table.table === 'default.inet')
    if (!rib || !fib) {
        findings.push({ severity: 'info', check: 'forwarding', text: 'Routing or forwarding table summary not recognized, so the two weren\'t compared.' })
        return
    }
    const expected = Object.entries(rib.protocols).filter(([protocol]) => !NOT_USER_ROUTES.has(protocol)).reduce((sum, [, count]) => sum + count, 0)
    const user = (fib.counts.user as number | undefined) ?? 0
    const tolerance = Math.max(2, Math.ceil(expected * 0.01))
    const queued = parseKrtQueue(outputs.krtQueue)
    if (Math.abs(expected - user) > tolerance) {
        findings.push({
            severity: 'problem',
            check: 'forwarding',
            text: `Control plane and forwarding table disagree: inet.0 has ${expected} active learned/static routes, the forwarding table (default.inet) has ${user} user routes${queued ? `, with ${queued} operations still queued in the kernel` : ''}. \`show route forwarding-table destination <prefix>\` for a missing prefix shows which side lacks it.`,
        })
    } else {
        findings.push({ severity: 'ok', check: 'forwarding', text: `Routing and forwarding tables agree: ${expected} learned/static routes in inet.0, ${user} user routes in default.inet.` })
    }
    const total = Object.values(fib.counts).reduce((sum, count) => sum + count, 0)
    const pfe = parseJunosPfeRoutes(outputs.pfe)
    if (!pfe.length) {
        findings.push({ severity: 'info', check: 'forwarding', text: commandUnsupported(outputs.pfe) ? '`show pfe route summary` isn\'t available here, so the PFE wasn\'t compared.' : 'PFE route summary not recognized, so the PFE wasn\'t compared.' })
        return
    }
    const pfeTolerance = Math.max(4, Math.ceil(total * 0.02))
    const off = pfe.map((count, slot) => ({ count, slot })).filter(item => Math.abs(item.count - total) > pfeTolerance)
    if (off.length) {
        findings.push({ severity: 'problem', check: 'forwarding', text: `PFE and kernel forwarding table disagree: default.inet has ${total} entries, the PFE has ${off.map(item => `${item.count} (slot ${item.slot})`).join(', ')}.` })
    } else {
        findings.push({ severity: 'ok', check: 'forwarding', text: `PFE agrees with the forwarding table (${total} IPv4 entries${pfe.length > 1 ? `, ${pfe.length} slots` : ''}).` })
    }
}

// Interface names in Cisco / Arista tables; loopback, management, VLAN and tunnel interfaces aren't checked.
const CLI_PORT = /^[a-z][\w-]*\d+(?:\/\d+)*(?::\d+)?$/i
const CLI_NOT_A_PORT = /^(?:lo|loopback|mg|mgmt|ma|management|vl|vlan|null|tu|tunnel|bvi|nve)/i

function analyzeCliLinks (outputs: Partial<Record<string, string>>, findings: Finding[]): void {
    const down: string[] = []
    let up = 0
    for (const line of lines(outputs.links)) {
        const tokens = line.trim().split(/\s+/)
        if (!CLI_PORT.test(tokens[0] ?? '') || CLI_NOT_A_PORT.test(tokens[0])) {
            continue
        }
        const words = tokens.slice(1).map(token => token.toLowerCase())
        if (/administratively\s+down|\bshutdown\b|(?<![\w-])disabled\b/i.test(line)) {
            continue
        }
        if (words.some(word => ['down', 'notconnect', 'err-disabled', 'errdisabled'].includes(word))) {
            down.push(tokens[0])
        } else if (words.some(word => word === 'up' || word === 'connected')) {
            up++
        }
    }
    findings.push({ severity: 'info', check: 'links', text: `Ports: ${up} up, ${down.length} enabled and down${down.length ? ` (${list(down, 8)})` : ''}.` })
}

/**
 * The findings for one device, from its outputs by command key (see
 * healthCommands): problems first, then warnings, then what is fine.
 */
export function analyzeHealth (platform: ConfigPlatform, checks: HealthCheck[], outputs: Partial<Record<string, string>>): Finding[] {
    const findings: Finding[] = []
    for (const check of checks) {
        if (!supportedChecks(platform).includes(check)) {
            findings.push({ severity: 'info', check, text: `The ${check} check isn't available for this device type here.` })
            continue
        }
        if (check === 'links') {
            if (platform === 'junos') {
                analyzeLinks(outputs, findings)
            } else {
                analyzeCliLinks(outputs, findings)
            }
        } else if (check === 'bgp') {
            analyzeBgp(outputs, findings)
        } else if (check === 'alarms') {
            analyzeAlarms(outputs, findings)
        } else if (check === 'routes') {
            analyzeRoutes(outputs, findings, platform)
        } else {
            analyzeForwarding(outputs, findings)
        }
    }
    const order: Record<Severity, number> = { problem: 0, warning: 1, ok: 2, info: 3 }
    return findings.sort((a, b) => order[a.severity] - order[b.severity])
}

const MARK: Record<Severity, string> = { problem: 'PROBLEM', warning: 'WARNING', ok: 'OK', info: 'NOTE' }

/** One device's findings as lines for the model and the user. */
export function formatFindings (device: string, deviceType: string, findings: Finding[]): string {
    const problems = findings.filter(item => item.severity === 'problem').length
    const warnings = findings.filter(item => item.severity === 'warning').length
    const head = problems || warnings
        ? `${device} (${deviceType}): ${problems} problem${problems === 1 ? '' : 's'}, ${warnings} warning${warnings === 1 ? '' : 's'}`
        : `${device} (${deviceType}): no problems found`
    return [head, ...findings.map(item => `- ${MARK[item.severity]} [${item.check}] ${item.text}`)].join('\n')
}

// ---------------------------------------------------------------- the answer

/** The words that show an answer covers a finding: its port or peer address, else what it is about. */
function findingKeys (finding: Finding): string[] {
    // Junos aggregated ports have no dash (ae1), nor do EOS/IOS port-channels (Port-Channel1, Po1).
    const named = finding.text.match(/\b(?:\d{1,3}(?:\.\d{1,3}){3}|(?:et|xe|ge|mge|fte|ae)-\d[\w/:.]*|ae\d+(?:\.\d+)?|(?:Port-[Cc]hannel|Po)\d+|(?:Ethernet|Eth|Gi|Te|Fo|Hu)[\d/.]+)/g)
    if (named?.length) {
        return [named[0].replace(/[.:]$/, '')]
    }
    const alarm = /alarm: (.+?)\.?$/.exec(finding.text)
    if (alarm) {
        return [alarm[1]]
    }
    // Most specific first: a kernel queue finding also mentions the forwarding table.
    const topics: [RegExp, string[]][] = [
        [/PFE/, ['PFE']],
        [/churn/i, ['churn']],
        [/queue/i, ['queue', 'queued']],
        [/holddown|hidden/i, ['holddown', 'hidden']],
        [/forwarding table/i, ['forwarding table', 'forwarding-table', 'FIB']],
    ]
    const topic = topics.find(([pattern]) => pattern.test(finding.text))
    if (topic) {
        return topic[1]
    }
    // Whole words: a key cut mid-word never matches the answer's whole-word test.
    return [finding.text.length > 40 ? finding.text.slice(0, 40).replace(/\s+\S*$/, '') : finding.text]
}

/**
 * The answer with the PROBLEM and WARNING findings it doesn't mention listed
 * under it, so a model that reports only some of them (llama3.1:8b left out a
 * PFE mismatch and route churn) can't hide the rest. `latest` holds each
 * device's findings from its latest health check.
 */
export function withUnreportedFindingsNote (answer: string, latest: Map<string, Finding[]>): string {
    const lower = answer.toLowerCase()
    const missing: string[] = []
    for (const [device, findings] of latest) {
        for (const finding of findings) {
            if (finding.severity !== 'problem' && finding.severity !== 'warning') {
                continue
            }
            if (!findingKeys(finding).some(key => new RegExp(`(?<!\\w)${key.toLowerCase().replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}(?!\\w)`).test(lower))) {
                missing.push(`- ${device}: ${MARK[finding.severity]} ${finding.text}`)
            }
        }
    }
    return missing.length ? `${answer}\n\n_Also found by the health check:_\n${missing.join('\n')}` : answer
}
