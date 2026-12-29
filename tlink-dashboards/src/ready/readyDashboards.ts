import { Dashboard, DashboardSourceRef, DashboardTile, TileThreshold } from '../api'

/** A path that most devices have, or by vendor. A device whose vendor has null goes without the tile. */
type ReadyPath = string | { usual: string, 'nokia-srlinux': string | null, 'juniper-junos'?: null } // eslint-disable-line @typescript-eslint/no-type-alias

interface ReadyTile extends Pick<DashboardTile, 'type' | 'pick' | 'display' | 'averageSec' | 'w' | 'h'> {
    title: string
    path: ReadyPath
    /** Seconds between two samples, where the source can be asked for that. */
    every?: number
    alert?: Pick<TileThreshold, 'op' | 'value' | 'severity'>
}

/** A dashboard that only needs a device. */
export interface ReadyDashboard {
    id: string
    name: string
    /** What it answers, in a line. */
    hint: string
    icon: string
    kind: DashboardSourceRef['kind']
    /** The kind of Collector source it is for. */
    source?: 'mock' | 'prometheus' | 'snmp'
    /** Ids of the ready-made profiles to add a device with; with a `-` at the end, all that begin so. */
    templates: string[]
    tiles: ReadyTile[]
}

/** The profile fields that decide what fits. */
export interface ReadyDevice {
    id?: string
    type?: string
    name?: string
    options?: { vendor?: string, source?: string }
}

const GNMI = { kind: 'gnmi' as const, templates: ['gnmi:ready-', 'gnmi:template'] }
const HIGHEST = { type: 'chart' as const, pick: 'highest' as const }
const ERRORS = { ...HIGHEST, averageSec: 60, alert: { op: '>' as const, value: 0, severity: 'warning' as const } }

/** A counter of all ports. */
const port = (counter: string, srlinux: string | null = counter): Exclude<ReadyPath, string> => ({
    usual: `/interfaces/interface/state/counters/${counter}`, 'nokia-srlinux': srlinux && `/interface/statistics/${srlinux}`,
})
const BGP = '/network-instances/network-instance/protocols/protocol/bgp/neighbors/neighbor'
const BGP_SRL = '/network-instance/protocols/bgp/neighbor'
const LANE = '/components/component/transceiver/physical-channels/channel/state'
const LANE_SRL = '/interface/transceiver/channel'

const CPU: ReadyPath = { usual: '/components/component/cpu/utilization/state/instant', 'nokia-srlinux': '/platform/control/cpu[index=all]/total/instant' }
const MEMORY: ReadyPath = { usual: '/system/memory/state/used', 'nokia-srlinux': '/platform/control/memory/utilization' }
const HEAT: ReadyPath = { usual: '/components/component/state/temperature/instant', 'nokia-srlinux': '/platform/control/temperature/instant' }

export const READY_DASHBOARDS: ReadyDashboard[] = [
    {
        id: 'switch', name: 'Switch overview', hint: 'Busiest ports, CPU, memory, temperature and errors', icon: 'fas fa-tachometer-alt', ...GNMI,
        tiles: [
            { ...HIGHEST, title: 'Busiest ports: traffic in', path: port('in-octets'), averageSec: 30, w: 2 },
            { ...HIGHEST, title: 'CPU load', path: CPU },
            { ...HIGHEST, title: 'Busiest ports: traffic out', path: port('out-octets'), averageSec: 30, w: 2 },
            { ...HIGHEST, title: 'Memory used', path: MEMORY, every: 30 },
            { ...ERRORS, title: 'Input errors', path: port('in-errors', 'in-error-packets') },
            { ...ERRORS, title: 'Dropped on output', path: port('out-discards', 'out-discarded-packets'), alert: undefined },
            { ...HIGHEST, title: 'Hottest sensors', path: HEAT, every: 30 },
        ],
    },
    {
        id: 'ports', name: 'Port errors', hint: 'Errors, drops, link state and link changes of all ports', icon: 'fas fa-exclamation-triangle', ...GNMI,
        tiles: [
            { ...ERRORS, title: 'Input errors', path: port('in-errors', 'in-error-packets') },
            { ...ERRORS, title: 'Output errors', path: port('out-errors', 'out-error-packets') },
            { type: 'list', title: 'Link state', path: { usual: '/interfaces/interface/state/oper-status', 'nokia-srlinux': '/interface/oper-state' }, every: 30, h: 3 },
            // Junos refuses it, and what it sends instead (ethernet/state/counters/in-crc-errors) is 0 whatever the port
            // has counted. A tile that says "no errors" must be right. Its "Input errors" include these frames.
            { ...ERRORS, title: 'Frames with a bad checksum', path: { ...port('in-fcs-errors', 'in-fcs-error-packets'), 'juniper-junos': null } },
            { type: 'list', pick: 'highest', title: 'Link changes', path: port('carrier-transitions'), display: 'value', every: 30, h: 2 },
            { ...ERRORS, title: 'Dropped on input', path: port('in-discards', 'in-discarded-packets'), alert: undefined },
        ],
    },
    {
        id: 'hardware', name: 'Hardware health', hint: 'Temperatures, fans, power, CPU and memory', icon: 'fas fa-microchip', ...GNMI,
        tiles: [
            { ...HIGHEST, title: 'Hottest sensors', path: HEAT, every: 30, w: 2 },
            { type: 'list', pick: 'highest', title: 'All temperatures', path: HEAT, every: 30, h: 2 },
            { ...HIGHEST, title: 'CPU load', path: CPU },
            { ...HIGHEST, title: 'Memory used', path: MEMORY, every: 30 },
            { type: 'list', pick: 'lowest', title: 'Fans', path: { usual: '/components/component/fan/state/speed', 'nokia-srlinux': '/platform/fan-tray/fan/speed' }, every: 30 },
            { ...HIGHEST, title: 'Power used', path: { usual: '/components/component/state/used-power', 'nokia-srlinux': '/platform/power-supply/input/power' }, every: 30 },
            { type: 'list', title: 'Power supply output', path: { usual: '/components/component/power-supply/state/output-power', 'nokia-srlinux': null }, every: 30 },
        ],
    },
    {
        id: 'optics', name: 'Optics', hint: 'Light received and sent by each transceiver', icon: 'fas fa-lightbulb', ...GNMI,
        tiles: [
            { type: 'list', pick: 'highest', title: 'Received power by lane', path: { usual: `${LANE}/input-power/instant`, 'nokia-srlinux': `${LANE_SRL}/input-power/latest-value` }, every: 30, h: 3 },
            { type: 'list', pick: 'highest', title: 'Sent power by lane', path: { usual: `${LANE}/output-power/instant`, 'nokia-srlinux': `${LANE_SRL}/output-power/latest-value` }, every: 30, h: 3 },
            { ...HIGHEST, title: 'Strongest received power', path: { usual: `${LANE}/input-power/instant`, 'nokia-srlinux': `${LANE_SRL}/input-power/latest-value` }, every: 30 },
            { ...HIGHEST, title: 'Strongest sent power', path: { usual: `${LANE}/output-power/instant`, 'nokia-srlinux': `${LANE_SRL}/output-power/latest-value` }, every: 30 },
            { ...HIGHEST, title: 'Laser bias current', path: { usual: `${LANE}/laser-bias-current/instant`, 'nokia-srlinux': `${LANE_SRL}/laser-bias-current/latest-value` }, every: 30 },
        ],
    },
    {
        id: 'bgp', name: 'BGP', hint: 'Sessions, prefixes and flaps of each neighbor', icon: 'fas fa-project-diagram', ...GNMI,
        tiles: [
            { type: 'list', title: 'Sessions', path: { usual: `${BGP}/state/session-state`, 'nokia-srlinux': `${BGP_SRL}/session-state` }, h: 2 },
            { ...HIGHEST, title: 'Prefixes received', path: { usual: `${BGP}/afi-safis/afi-safi/state/prefixes/received`, 'nokia-srlinux': `${BGP_SRL}/afi-safi/received-routes` }, w: 2 },
            { ...HIGHEST, title: 'Prefixes sent', path: { usual: `${BGP}/afi-safis/afi-safi/state/prefixes/sent`, 'nokia-srlinux': `${BGP_SRL}/afi-safi/sent-routes` } },
            { type: 'list', pick: 'highest', title: 'Times established', path: { usual: `${BGP}/state/established-transitions`, 'nokia-srlinux': `${BGP_SRL}/established-transitions` }, display: 'value' },
        ],
    },
    {
        id: 'snmp', name: 'SNMP switch', hint: 'Busiest ports, errors and link state over SNMP', icon: 'fas fa-network-wired', kind: 'collector', source: 'snmp', templates: ['collector:snmp-template'],
        tiles: [
            { ...HIGHEST, title: 'Busiest ports: traffic in', path: '/snmp/ifHCInOctets', w: 2 },
            { type: 'list', title: 'Link state', path: '/snmp/ifOperStatus', h: 2 },
            { ...HIGHEST, title: 'Busiest ports: traffic out', path: '/snmp/ifHCOutOctets', w: 2 },
            { ...ERRORS, title: 'Input errors', path: '/snmp/ifInErrors' },
            { ...ERRORS, title: 'Output errors', path: '/snmp/ifOutErrors' },
            { type: 'value', title: 'Uptime', path: '/snmp/sysUpTime' },
        ],
    },
    {
        id: 'linux', name: 'Linux server', hint: 'Load, memory, disk and network from node_exporter', icon: 'fas fa-server', kind: 'collector', source: 'prometheus', templates: ['collector:node-exporter-template', 'collector:prometheus-template'],
        tiles: [
            { type: 'sparkline', title: 'Load (1 minute)', path: '/prometheus/node_load1' },
            { type: 'sparkline', title: 'Load (15 minutes)', path: '/prometheus/node_load15' },
            { type: 'sparkline', title: 'Memory available', path: '/prometheus/node_memory_MemAvailable_bytes' },
            { ...HIGHEST, title: 'Network in', path: '/prometheus/node_network_receive_bytes_total' },
            { ...HIGHEST, title: 'Network out', path: '/prometheus/node_network_transmit_bytes_total' },
            { type: 'list', pick: 'lowest', title: 'Free disk space', path: '/prometheus/node_filesystem_avail_bytes' },
            { ...HIGHEST, title: 'Disk reads', path: '/prometheus/node_disk_read_bytes_total' },
            { ...HIGHEST, title: 'Disk writes', path: '/prometheus/node_disk_written_bytes_total' },
        ],
    },
    {
        id: 'sample', name: 'Sample data', hint: 'Made-up values, to see how it looks without a device', icon: 'fas fa-flask', kind: 'collector', source: 'mock', templates: ['collector:mock-template'],
        tiles: [
            { type: 'chart', title: 'CPU of all hosts', path: '/mock/host/cpu_percent', w: 2 },
            { type: 'sparkline', pick: 'highest', title: 'Busiest host', path: '/mock/host/cpu_percent', alert: { op: '>', value: 80, severity: 'warning' } },
            { type: 'list', pick: 'highest', title: 'Memory', path: '/mock/host/memory_bytes' },
            { type: 'chart', title: 'Requests', path: '/mock/host/requests_total' },
            { type: 'chart', title: 'Errors', path: '/mock/host/errors_total' },
        ],
    },
]

export function fits (ready: ReadyDashboard, device: ReadyDevice): boolean {
    // Without a source it is made-up data, as in the profile form.
    return device.type === ready.kind && !!device.id && (!ready.source || (device.options?.source ?? 'mock') === ready.source)
}

/** Whether a new device for this dashboard can start from the profile with this id. */
export function isTemplateFor (ready: ReadyDashboard, id: string): boolean {
    return ready.templates.some(t => t === id || t.endsWith('-') && id.startsWith(t))
}

/** The device that a new dashboard is most likely for: the only one, or that of the newest dashboard. */
export function likelyDevice<T extends ReadyDevice> (devices: T[], dashboards: Pick<Dashboard, 'tiles'>[]): T | null {
    const used = [...dashboards].reverse().flatMap(d => d.tiles.map(t => t.source.profileId))
    return devices.length === 1 ? devices[0] : devices.find(d => d.id === used.find(id => devices.some(x => x.id === id))) ?? null
}

/** The path of a tile for a device of this vendor; null when it has none. */
function pathFor (path: ReadyPath, vendor: string | undefined): string | null {
    if (typeof path === 'string') { return path }
    return vendor === 'nokia-srlinux' ? path[vendor] : vendor === 'juniper-junos' && path[vendor] === null ? null : path.usual
}

/** An ordinary dashboard for this device. The tiles get their places when it is shown, in this order. */
export function dashboardFrom (ready: ReadyDashboard, device: ReadyDevice, as: { id: string, name: string, title: (text: string) => string }): Dashboard {
    const tiles = ready.tiles.flatMap(({ title, path, every, alert, ...tile }, i): DashboardTile[] => {
        const p = pathFor(path, device.options?.vendor)
        return p === null ? [] : [{
            id: `${as.id}-${i + 1}`,
            title: as.title(title),
            path: p,
            source: { kind: ready.kind, profileId: device.id!, ...ready.kind === 'gnmi' && every ? { sampleIntervalSec: every } : {} },
            ...tile,
            // It colors the tile. A message on the screen is for those who ask for it.
            ...alert ? { threshold: { ...alert, notify: false } } : {},
        }]
    })
    return { id: as.id, name: as.name, tiles }
}
