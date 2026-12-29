import { componentLabels, leafName, metricLabels, metricOf, naturalCompare, parentPath, pathKeys, pathSegments, pathUnder } from '../src/telemetry/paths'
import { formatTelemetryValue, isCounterPath, rateScale, rateSeries, telemetryNumber, valueScale } from '../src/telemetry/values'

const COUNTER = '/interfaces/interface[name=et-0/0/1:0]/state/counters/in-octets'
const text = (value: unknown, path: string, now?: number) => {
    const f = formatTelemetryValue(value, path, now)
    return f.unit ? `${f.value} ${f.unit}` : f.value
}

describe('paths', () => {
    test('a slash in a key does not split the path', () => {
        expect(pathSegments(COUNTER)).toEqual(['interfaces', 'interface[name=et-0/0/1:0]', 'state', 'counters', 'in-octets'])
        const prometheus = '/prometheus/if_octets_total[interface=et-0/0/1]'
        expect(leafName(prometheus)).toBe('if_octets_total')
        expect(parentPath(prometheus)).toBe('/prometheus')
        expect(metricOf(COUNTER)).toBe('/interfaces/interface/state/counters/in-octets')
        expect(pathKeys(prometheus)).toEqual([{ name: 'interface', value: 'et-0/0/1' }])
    })

    test('what belongs to a subscription', () => {
        expect(pathUnder('/interfaces/interface/state/counters', COUNTER)).toBe(true)
        expect(pathUnder('/interfaces/interface[name=et-0/0/1:0]', COUNTER)).toBe(true)
        expect(pathUnder('/interfaces/interface[name=*]/state', COUNTER)).toBe(true)
        expect(pathUnder('/openconfig-interfaces:interfaces/interface', COUNTER)).toBe(true)
        expect(pathUnder('/interfaces/interface[name=et-0/0/1:1]', COUNTER)).toBe(false)
        // A name that only starts the same is another one.
        expect(pathUnder('/interfaces/interface/state/count', COUNTER)).toBe(false)
        expect(pathUnder(COUNTER + '/more', COUNTER)).toBe(false)
    })

    test('metrics get the shortest name that tells them apart', () => {
        const cpu = '/components/component/cpu/utilization/state/instant'
        const heat = '/components/component/state/temperature/instant'
        const pkts = '/interfaces/interface/state/counters/in-pkts'
        const labels = metricLabels([cpu, heat, pkts])
        expect([labels.get(cpu), labels.get(heat), labels.get(pkts)]).toEqual(['utilization/instant', 'temperature/instant', 'in-pkts'])
        expect(metricLabels(['/a/config/mtu', '/a/state/mtu']).get('/a/state/mtu')).toBe('/a/state/mtu')
    })

    test('components are named by the keys that differ', () => {
        expect([...componentLabels(['/x/cpu[host=a][cpu=0][mode=idle]', '/x/cpu[host=a][cpu=1][mode=idle]']).values()]).toEqual(['a · 0', 'a · 1'])
        // The lanes of the only transceiver that has sent something.
        expect([...componentLabels(['Xcvr0][index=0]', 'Xcvr0][index=1]'].map(x => `/components/component[name=PORT0:${x}/input-power`)).values()]).toEqual(['PORT0:Xcvr0 · 0', 'PORT0:Xcvr0 · 1'])
        expect([...componentLabels(['/x/cpu[cpu=0]', '/x/cpu[cpu=1]']).values()]).toEqual(['0', '1'])
        expect([...componentLabels([COUNTER]).values()]).toEqual(['et-0/0/1:0'])
        expect([...componentLabels(['/system/memory/state/used']).values()]).toEqual(['state/used'])
    })

    test('et-0/0/2 comes before et-0/0/10', () => {
        expect(['et-0/0/10', 'et-0/0/2'].sort(naturalCompare)).toEqual(['et-0/0/2', 'et-0/0/10'])
    })
})

describe('values', () => {
    test('64-bit numbers sent as text count, labels do not', () => {
        expect(telemetryNumber('4000000036862000')).toBe(4000000036862000)
        expect(telemetryNumber('-1.5')).toBe(-1.5)
        for (const label of ['UP', '', '007', '1.2.3', '0x1f', 'Infinity', true, null, {}]) { expect(telemetryNumber(label)).toBeNull() }
    })

    test('counters of gNMI, SNMP and Prometheus', () => {
        for (const p of [COUNTER, '/snmp/ifHCInOctets[ifIndex=5]', '/snmp/ifInErrors[ifIndex=5]', '/prometheus/http_requests_total[path=/a/b]', '/x/state/in-pkts']) { expect(isCounterPath(p)).toBe(true) }
        for (const p of ['/system/memory/state/used', '/snmp/ifHighSpeed[ifIndex=5]', '/snmp/ifIndex[ifIndex=5]', '/interfaces/interface[name=/counters/]/state/mtu', '/prometheus/node_load1']) { expect(isCounterPath(p)).toBe(false) }
    })

    test('a reset counter leaves a gap, not a negative rate', () => {
        expect(rateSeries([100, 300, 10, 30], [0, 2000, 4000, 6000])).toEqual([[100, 10], [2000, 6000]])
    })

    test('an average evens out a device that refreshes its counters every 2.05 s', () => {
        const times = Array.from({ length: 60 }, (_, i) => i * 10_000 + (i % 3) * 5)
        // 395 Gbps, as a switch with such counters gave it.
        const values = times.map(t => Math.floor(t / 2047) * 2.047 * 395e9 / 8)
        const spread = (sec: number) => {
            const gbps = rateSeries(values, times, sec)[0].map(r => r * 8 / 1e9).slice(sec / 10)
            return [Math.min(...gbps), Math.max(...gbps)].map(Math.round)
        }
        expect(spread(0)).toEqual([323, 405])
        expect(spread(30)[0]).toBeGreaterThan(375)
        expect(spread(60)[0]).toBeGreaterThan(383)
        expect(spread(300)).toEqual([394, 396])
    })

    test('an average takes only the intervals of its time, and none with a reset', () => {
        const times = [0, 10, 20, 30, 40, 50].map(s => s * 1000)
        expect(rateSeries([0, 100, 200, 300, 600, 900], times, 20)).toEqual([[10, 10, 10, 20, 30], times.slice(1)])
        expect(rateSeries([0, 100, 5, 105, 205, 305], times, 20)).toEqual([[10, 10, 10, 10], [10_000, 30_000, 40_000, 50_000]])
    })

    test('interface traffic is in bits per second, as the switch shows it', () => {
        const scale = rateScale(COUNTER, 5_000_000)
        expect([scale.text(5_000_000), scale.unit]).toEqual(['40.0', 'Mbps'])
        // One unit for the whole axis.
        expect(scale.text(500)).toBe('0.004')
        expect(rateScale('/snmp/ifHCInOctets[ifIndex=5]', 125_000_000_000).unit).toBe('Tbps')
        for (const leaf of ['in-frames-64-octets', 'in-frames-1024-1518-octets', 'in-8021q-frames', 'in-mac-pause-frames']) {
            expect(rateScale(`/interfaces/interface[name=a]/ethernet/state/counters/${leaf}`, 5000).unit).toBe('fps')
        }
        expect(rateScale('/prometheus/node_network_receive_bytes_total[device=eth0]', 1_250_000).unit).toBe('MB/s')
        expect(rateScale('/x/in-pkts', 5).unit).toBe('pps')
        expect(rateScale(COUNTER, 0).text(0)).toBe('0')
    })

    test('units come from what a leaf is, not from its last word alone', () => {
        expect(text(14_200_000_000, '/system/memory/state/used')).toBe('13.2 GiB')
        expect(text(1800, '/telegraf/processes/total')).toBe('1800')
        expect(text(41, '/components/component[name=FPC0]/state/temperature/instant')).toBe('41 °C')
        expect(text(23, '/components/component[name=RE0:CPU0]/cpu/utilization/state/instant')).toBe('23 %')
        expect(text(12, '/components/component[name=PSM0]/power-supply/state/output-current/instant')).toBe('12')
        expect(text('9192', '/interfaces/interface[name=et-0/0/1]/state/mtu')).toBe('9192')
        expect(text(1e-9, '/x/state/pre-fec-ber/instant')).toBe('1e-9')
        expect(valueScale('/system/memory/state/used', 2 ** 34).text(2 ** 30)).toBe('1.00')
    })

    test('hardware has units of its own', () => {
        const lane = '/components/component[name=et-0/0/1]/transceiver/physical-channels/channel[index=0]/state'
        expect(text(-3.2, `${lane}/input-power/instant`)).toBe('-3.2 dBm')
        expect(text(7.1, `${lane}/laser-bias-current/instant`)).toBe('7.1 mA')
        expect(text(6480, '/components/component[name=Fan Tray 0 Fan 1]/fan/state/speed')).toBe('6480 RPM')
        expect(text(545, '/components/component[name=CHASSIS0]/state/used-power')).toBe('545 W')
        expect(text(236, '/components/component[name=PSM0]/power-supply/state/output-power')).toBe('236 W')
        expect(text(12.1, '/components/component[name=PSM0]/power-supply/state/output-voltage')).toBe('12.1 V')
        // Nokia SR Linux
        expect(text(45, '/platform/fan-tray[id=1]/fan/speed')).toBe('45 %')
        expect(text(12, '/platform/control[slot=A]/cpu[index=all]/total/instant')).toBe('12 %')
        expect(text(180.5, '/platform/power-supply[id=1]/input/power')).toBe('180.5 W')
        expect(text(-2.1, '/interface[name=ethernet-1/1]/transceiver/channel[index=1]/input-power/latest-value')).toBe('-2.1 dBm')
    })

    test('times and durations', () => {
        const now = 1_800_000_000_000
        expect(text((now - 34_000) * 1e6, '/interfaces/interface[name=a]/state/last-change', now)).toBe('34s ago')
        expect(text(60_000_000_000, '/x/state/interval')).toBe('1m')
        expect(text(10_000_000, '/telegraf/system/uptime')).toBe('116d')
        expect(text(8_640_000, '/snmp/sysUpTime')).toBe('1d')
    })

    test('odd values', () => {
        expect(text(NaN, '/x')).toBe('NaN')
        expect(text(null, '/x')).toBe('—')
        expect(text({ a: 1 }, '/x')).toBe('{"a":1}')
        expect(text(false, '/x')).toBe('false')
    })
})

describe('names of other sources', () => {
    test('Telegraf\'s network counters are rates; an SNMP speed has a unit', () => {
        expect(['bytes_recv', 'packets_sent', 'err_in', 'read_bytes'].map(f => isCounterPath(`/influx/net[interface=eth0]/${f}`))).toEqual([true, true, true, true])
        expect(isCounterPath('/influx/cpu[cpu=cpu0]/usage_idle')).toBe(false)
        expect(rateScale('/influx/net[interface=eth0]/bytes_recv', 2_500_000)).toMatchObject({ unit: 'MB/s' })
        expect(text(100_000, '/snmp/ifHighSpeed[ifIndex=501]')).toBe('100 Gbps')
        expect(text(1_000_000_000, '/snmp/ifSpeed[ifIndex=501]')).toBe('1.00 Gbps')
        expect(text(2, '/snmp/ifOperStatus[ifIndex=501]')).toBe('down (2)')
        expect(text(99, '/snmp/ifOperStatus[ifIndex=501]')).toBe('99')
    })
})

describe('pathKeys', () => {
    test('reads the keys of a path, also when a value has slashes or brackets', () => {
        expect(pathKeys('/interfaces/interface[name=et-0/0/1]/subinterfaces/subinterface[index=0]')).toEqual([{ name: 'name', value: 'et-0/0/1' }, { name: 'index', value: '0' }])
        expect(pathKeys('/prometheus/http_requests_total[code=200][route=/users/[id]]')).toEqual([{ name: 'code', value: '200' }, { name: 'route', value: '/users/[id]' }])
        expect(pathKeys('/a[k=x[y]')).toEqual([{ name: 'k', value: 'x[y' }])
        expect(pathKeys('/a[k=]/b[c]/d')).toEqual([{ name: 'k', value: '' }])
    })

    test('a path made to be slow isn\'t', () => {
        const started = Date.now()
        for (const part of ['[k=', '[k', '[k]', ']']) { expect(pathKeys('/a' + part.repeat(100_000))).toEqual([]) }
        expect(Date.now() - started).toBeLessThan(200)
    })
})
