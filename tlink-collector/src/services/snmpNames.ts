/**
 * Names for the OIDs people poll most (MIB-2 system and interfaces,
 * IF-MIB's 64-bit counters, HOST-RESOURCES, UCD-SNMP), so samples read
 * `/snmp/ifHCInOctets[ifIndex=3]` instead of a string of numbers. There
 * is no MIB parser: anything not listed keeps its numeric OID.
 */

interface ObjectGroup {
    /** OID of the scalar group or table entry the columns hang off. */
    base: string
    /** Column / scalar number → name. */
    columns: Record<number, string>
    /** Table index name; absent for scalars (instance `.0`). */
    index?: string
}

const GROUPS: ObjectGroup[] = [
    {
        base: '1.3.6.1.2.1.1',
        columns: { '1': 'sysDescr', '2': 'sysObjectID', '3': 'sysUpTime', '4': 'sysContact', '5': 'sysName', '6': 'sysLocation', '7': 'sysServices' },
    },
    { base: '1.3.6.1.2.1.2', columns: { '1': 'ifNumber' } },
    {
        base: '1.3.6.1.2.1.2.2.1',
        index: 'ifIndex',
        columns: {
            '1': 'ifIndex', '2': 'ifDescr', '3': 'ifType', '4': 'ifMtu', '5': 'ifSpeed', '6': 'ifPhysAddress',
            '7': 'ifAdminStatus', '8': 'ifOperStatus', '9': 'ifLastChange', '10': 'ifInOctets', '11': 'ifInUcastPkts',
            '12': 'ifInNUcastPkts', '13': 'ifInDiscards', '14': 'ifInErrors', '15': 'ifInUnknownProtos', '16': 'ifOutOctets',
            '17': 'ifOutUcastPkts', '18': 'ifOutNUcastPkts', '19': 'ifOutDiscards', '20': 'ifOutErrors', '21': 'ifOutQLen',
            '22': 'ifSpecific',
        },
    },
    {
        base: '1.3.6.1.2.1.31.1.1.1',
        index: 'ifIndex',
        columns: {
            '1': 'ifName', '2': 'ifInMulticastPkts', '3': 'ifInBroadcastPkts', '4': 'ifOutMulticastPkts',
            '5': 'ifOutBroadcastPkts', '6': 'ifHCInOctets', '7': 'ifHCInUcastPkts', '8': 'ifHCInMulticastPkts',
            '9': 'ifHCInBroadcastPkts', '10': 'ifHCOutOctets', '11': 'ifHCOutUcastPkts', '12': 'ifHCOutMulticastPkts',
            '13': 'ifHCOutBroadcastPkts', '14': 'ifLinkUpDownTrapEnable', '15': 'ifHighSpeed', '16': 'ifPromiscuousMode',
            '17': 'ifConnectorPresent', '18': 'ifAlias', '19': 'ifCounterDiscontinuityTime',
        },
    },
    { base: '1.3.6.1.2.1.25.1', columns: { '1': 'hrSystemUptime', '5': 'hrSystemNumUsers', '6': 'hrSystemProcesses' } },
    {
        base: '1.3.6.1.2.1.25.2.3.1',
        index: 'hrStorageIndex',
        columns: {
            '1': 'hrStorageIndex', '2': 'hrStorageType', '3': 'hrStorageDescr', '4': 'hrStorageAllocationUnits',
            '5': 'hrStorageSize', '6': 'hrStorageUsed', '7': 'hrStorageAllocationFailures',
        },
    },
    { base: '1.3.6.1.2.1.25.3.3.1', index: 'hrDeviceIndex', columns: { '1': 'hrProcessorFrwID', '2': 'hrProcessorLoad' } },
    { base: '1.3.6.1.4.1.2021.4', columns: { '3': 'memTotalSwap', '4': 'memAvailSwap', '5': 'memTotalReal', '6': 'memAvailReal', '11': 'memTotalFree', '13': 'memShared', '14': 'memBuffer', '15': 'memCached' } },
    { base: '1.3.6.1.4.1.2021.10.1', index: 'laIndex', columns: { '2': 'laNames', '3': 'laLoad', '5': 'laLoadInt' } },
    { base: '1.3.6.1.4.1.2021.11', columns: { '9': 'ssCpuUser', '10': 'ssCpuSystem', '11': 'ssCpuIdle' } },
]

/**
 * Subtrees a profile can name instead of typing the OID. Each is a
 * starting point for a walk.
 */
export const SNMP_SUBTREES: Record<string, string> = {
    system: '1.3.6.1.2.1.1',
    interfaces: '1.3.6.1.2.1.2',
    ifTable: '1.3.6.1.2.1.2.2',
    ifXTable: '1.3.6.1.2.1.31.1.1',
    hrStorageTable: '1.3.6.1.2.1.25.2.3',
    hrProcessorLoad: '1.3.6.1.2.1.25.3.3.1.2',
    ucdMemory: '1.3.6.1.4.1.2021.4',
    laLoad: '1.3.6.1.4.1.2021.10.1.3',
    ucdCpu: '1.3.6.1.4.1.2021.11',
}

/** What a profile walks when it names nothing. */
export const DEFAULT_SNMP_SUBTREES = ['system', 'ifTable', 'ifXTable']

/**
 * The OIDs to walk from a profile's list: names from SNMP_SUBTREES or
 * numeric OIDs, one per line or comma-separated. Throws on anything else.
 */
export function resolveSubtrees (entries: string[] | string | null | undefined): string[] {
    const list = (Array.isArray(entries) ? entries : (entries ?? '').split(/[\n,]/))
        .map(entry => entry.trim())
        .filter(Boolean)
    const wanted = list.length ? list : DEFAULT_SNMP_SUBTREES
    return wanted.map(entry => {
        const named = SNMP_SUBTREES[entry]
        if (named) { return named }
        const numeric = entry.replace(/^\./, '')
        if (/^\d+(\.\d+)+$/.test(numeric)) { return numeric }
        throw new Error(`Unknown SNMP subtree "${entry}". Use an OID (1.3.6.1.2.1.2.2) or one of: ${Object.keys(SNMP_SUBTREES).join(', ')}`)
    })
}

/**
 * The sample path for an OID. Known tables give `/snmp/<column>[<index>=<instance>]`,
 * known scalars `/snmp/<name>`; anything else `/snmp/<oid without its last arc>[index=<last arc>]`,
 * or `/snmp/<oid>` for a `.0` scalar instance.
 */
export function snmpSamplePath (oid: string): string {
    // A group can sit inside another's subtree (ifTable under interfaces),
    // so a group that doesn't name this column just passes it on.
    for (const group of GROUPS) {
        if (!oid.startsWith(`${group.base}.`)) { continue }
        const [column, ...instance] = oid.slice(group.base.length + 1).split('.')
        const name = group.columns[Number(column)] as string | undefined
        if (!name || !instance.length) { continue }
        if (!group.index) {
            return instance.join('.') === '0' ? `/snmp/${name}` : `/snmp/${name}[index=${instance.join('.')}]`
        }
        return `/snmp/${name}[${group.index}=${instance.join('.')}]`
    }
    const arcs = oid.split('.')
    const last = arcs.pop()
    return last === '0' ? `/snmp/${arcs.join('.')}` : `/snmp/${arcs.join('.')}[index=${last}]`
}
