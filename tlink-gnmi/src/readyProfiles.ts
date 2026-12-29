import { PartialProfile } from 'tlink-core'
import { GnmiProfile, GnmiProfileOptions, GnmiSavedSubscription } from './api'

interface ReadyTarget {
    id: string
    name: string
    vendor: NonNullable<GnmiProfileOptions['vendor']>
    port: number
    /** What it streams as soon as it is opened: a name, a path and how often in seconds. */
    watch: [string, string, number][]
}

/** What switches with the OpenConfig models have in common. */
const OPENCONFIG: ReadyTarget['watch'] = [
    ['Interface counters', '/interfaces/interface/state/counters', 10],
    ['Link state', '/interfaces/interface/state/oper-status', 30],
    ['CPU load', '/components/component/cpu/utilization/state/instant', 10],
    ['Memory', '/system/memory/state', 30],
    ['Temperature', '/components/component/state/temperature/instant', 30],
]

const TARGETS: ReadyTarget[] = [
    { id: 'junos', name: 'Juniper Junos switch or router', vendor: 'juniper-junos', port: 32767, watch: OPENCONFIG },
    { id: 'arista', name: 'Arista EOS switch', vendor: 'arista', port: 6030, watch: OPENCONFIG },
    { id: 'iosxr', name: 'Cisco IOS XR router', vendor: 'cisco-iosxr', port: 57400, watch: OPENCONFIG },
    { id: 'nxos', name: 'Cisco NX-OS switch', vendor: 'cisco-nxos', port: 50051, watch: OPENCONFIG },
    {
        id: 'srlinux', name: 'Nokia SR Linux switch', vendor: 'nokia-srlinux', port: 57400,
        watch: [
            ['Interface counters', '/interface/statistics', 10],
            ['Link state', '/interface/oper-state', 30],
            ['CPU load', '/platform/control/cpu[index=all]/total/instant', 10],
            ['Memory', '/platform/control/memory', 30],
            ['Temperature', '/platform/control/temperature/instant', 30],
        ],
    },
]

/**
 * Targets by vendor that only need a host: the port, the login of the SSH
 * profile with that host, and the values most people look at first. A new
 * profile is a copy of one, so everything in it can be changed.
 */
export function readyTargets (translate: (text: string) => string): PartialProfile<GnmiProfile>[] {
    return TARGETS.map(({ id, name, vendor, port, watch }) => ({
        id: `gnmi:ready-${id}`,
        type: 'gnmi',
        name: translate(name),
        icon: 'fas fa-satellite-dish',
        options: {
            host: '',
            port,
            vendor,
            useSshLogin: true,
            security: 'tls',
            encoding: 'JSON_IETF',
            savedSubscriptions: watch.map(([label, path, sampleIntervalSec], i): GnmiSavedSubscription => ({
                id: `ready-${i + 1}`, label: translate(label), path, mode: 'STREAM', streamMode: 'SAMPLE', sampleIntervalSec, autoStart: true,
            })),
        },
        isBuiltin: true,
        isTemplate: true,
        weight: -1,
    }))
}
