import { readyTargets } from '../src/readyProfiles'

test('ready-made targets only need a host', () => {
    const targets = readyTargets(text => text)
    expect(targets.map(t => [t.name, t.options?.port, t.options?.vendor])).toEqual([
        ['Juniper Junos switch or router', 32767, 'juniper-junos'], ['Arista EOS switch', 6030, 'arista'], ['Cisco IOS XR router', 57400, 'cisco-iosxr'],
        ['Cisco NX-OS switch', 50051, 'cisco-nxos'], ['Nokia SR Linux switch', 57400, 'nokia-srlinux'],
    ])
    for (const t of targets) {
        expect(t).toMatchObject({ type: 'gnmi', isBuiltin: true, isTemplate: true, options: { host: '', useSshLogin: true, security: 'tls' } })
        expect(t.options?.savedSubscriptions).toHaveLength(5)
        expect(new Set(t.options?.savedSubscriptions?.map(s => s.id)).size).toBe(5)
        expect(t.options?.savedSubscriptions?.every(s => s.autoStart && s.mode === 'STREAM' && s.streamMode === 'SAMPLE')).toBe(true)
    }
})
