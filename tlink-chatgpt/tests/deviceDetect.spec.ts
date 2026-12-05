import { BAD_DEVICE_LABEL, detectDeviceInfo } from '../src/utils/deviceDetect'

describe('detectDeviceInfo — hostname', () => {
    it('ignores the login noise the old detector picked up', () => {
        const output = [
            'Warning: Permanently added \'la-q5130-05\' (ED25519) to the list of known hosts.',
            'Password:',
            'Last login: Thu Dec  3 21:30:02 2026 from 10.1.1.9',
            '--- JUNOS 25.2X100-D20.6-EVO Linux (none) built 2025-08-14 18:02:11 UTC',
            '[vrf:none] root@la-q5130-05:~# ',
        ].join('\n')
        expect(detectDeviceInfo(output).hostname).toBe('la-q5130-05')
    })

    it.each([
        ['root@la-q5130-05:~#', 'la-q5130-05'],
        ['admin@spine-01>', 'spine-01'],
        ['root@r1#', 'r1'],
        ['netops@sw1.lab.example:/var/log$', 'sw1.lab.example'],
        ['router1#', 'router1'],
        ['core-sw2>', 'core-sw2'],
    ])('%p → %p', (line, host) => {
        expect(detectDeviceInfo(`some output\n${line}`).hostname).toBe(host)
    })

    it('uses the most recent prompt (after an ssh hop)', () => {
        const output = 'root@jumphost:~# ssh admin@r2\nadmin@r2> show version\n...\nadmin@r2> '
        expect(detectDeviceInfo(output).hostname).toBe('r2')
    })

    it('finds nothing in output without a prompt', () => {
        expect(detectDeviceInfo('Password:\nLast login: today\nWarning: something').hostname).toBeUndefined()
    })
})

describe('detectDeviceInfo — Junos version', () => {
    it('reads the login banner and show version', () => {
        expect(detectDeviceInfo('--- JUNOS 25.2X100-D20.6-EVO Linux (none) built 2025').junosVersion).toBe('25.2X100-D20.6-EVO')
        expect(detectDeviceInfo('Hostname: r1\nModel: qfx5120-48y\nJunos: 23.4R2.13\n').junosVersion).toBe('23.4R2.13')
    })

    it('ignores a neighbour\'s JUNOS string in LLDP output (the forced-vendor bug)', () => {
        const ciscoLldp = 'System Name: leaf-7\nSystem Description: Juniper Networks, Inc. qfx5240 Ethernet Switch, kernel JUNOS 21.4R3, Build date: 2024\nrouter1#'
        expect(detectDeviceInfo(ciscoLldp).junosVersion).toBeUndefined()
    })
})

describe('BAD_DEVICE_LABEL', () => {
    it.each(['login', 'Password', 'Warning', 'Last'])('%p was a bad saved label', (label) => {
        expect(BAD_DEVICE_LABEL.test(label)).toBe(true)
    })

    it('real hostnames are fine', () => {
        expect(BAD_DEVICE_LABEL.test('la-q5130-05')).toBe(false)
    })
})
