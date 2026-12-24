import { BAD_DEVICE_LABEL, detectDeviceInfo, detectDeviceOs, isBareCliPrompt, isDeviceCliPrompt, isPromptLine, terminalDeviceOs } from '../src/utils/deviceDetect'

describe('detectDeviceInfo — hostname', () => {
    it('ignores the login noise the old detector picked up', () => {
        const output = [
            'Warning: Permanently added \'qfx-01\' (ED25519) to the list of known hosts.',
            'Password:',
            'Last login: Thu Dec  3 21:30:02 2026 from 10.1.1.9',
            '--- JUNOS 25.2X100-D20.6-EVO Linux (none) built 2025-08-14 18:02:11 UTC',
            '[vrf:none] root@qfx-01:~# ',
        ].join('\n')
        expect(detectDeviceInfo(output).hostname).toBe('qfx-01')
    })

    it.each([
        ['root@qfx-01:~#', 'qfx-01'],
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
        expect(BAD_DEVICE_LABEL.test('qfx-01')).toBe(false)
    })
})

describe('detectDeviceOs', () => {
    it.each([
        ['Junos login banner', '--- JUNOS 23.4R2.13 Kernel 64-bit  JNPR-12.1-20231011\nadmin@r1> ', 'junos'],
        ['EVO login banner', '--- JUNOS 25.2X100-D20.6-EVO Linux (none) built 2025-08-14\n[vrf:none] root@qfx-01:~# ', 'evo'],
        ['Junos show version', 'Hostname: r1\nModel: mx204\nJunos: 23.4R2.13\n', 'junos'],
        ['ONIE prompt', 'Info: Fetching http://10.0.0.1/onie-installer ...\nONIE:/ # ', 'onie'],
        ['IOS show version', 'Cisco IOS Software, C2960X Software (C2960X-UNIVERSALK9-M), Version 15.2(7)E8\nrouter1#', 'ios'],
        ['IOS XE show version', 'Cisco IOS XE Software, Version 17.03.04a\nCisco IOS Software [Amsterdam], Catalyst L3 Switch Software (CAT9K_IOSXE), Version 17.3.4a\nsw1#', 'ios-xe'],
        ['IOS XE image line alone', 'Cisco IOS Software [Bengaluru], ASR1000 Software (X86_64_LINUX_IOSD-UNIVERSALK9-M), Version 17.6.1\n', 'ios-xe'],
        ['IOS XR show version', 'Cisco IOS XR Software, Version 7.3.2\nRP/0/RP0/CPU0:xr1#', 'ios-xr'],
        ['NX-OS show version', 'Cisco Nexus Operating System (NX-OS) Software\nSoftware\n  NXOS: version 9.3(8)\nnx1#', 'nx-os'],
        ['EOS show version', 'Arista DCS-7050SX3-48YC8\nHardware version: 11.02\nSoftware image version: 4.28.3M\neos1#', 'eos'],
    ])('%s', (_name, output, expected) => {
        expect(detectDeviceOs(output)).toBe(expected)
    })

    it('returns null when nothing identifies the device', () => {
        expect(detectDeviceOs('Last login: Thu Dec  3 21:30:02 2026\nadmin@r1> show interfaces terse\n')).toBeNull()
    })

    it('ignores neighbours in indented LLDP/CDP details', () => {
        const output = [
            'admin@r1> show lldp neighbors interface et-0/0/1',
            '  System Description : Cisco IOS XR Software, Version 7.3.2',
            '    Arista DCS-7280SR-48C6 running EOS',
            'admin@r1> ',
        ].join('\n')
        expect(detectDeviceOs(output)).toBeNull()
    })

    it('goes by the most recent line: a later login to another device wins', () => {
        const output = 'Cisco IOS XE Software, Version 17.03.04a\nsw1#exit\n--- JUNOS 23.4R2.13 Kernel 64-bit\nadmin@r1> '
        expect(detectDeviceOs(output)).toBe('junos')
    })
})

describe('isPromptLine', () => {
    it('knows shell, CLI and IOS / EOS configuration-mode prompts', () => {
        for (const line of ['root@qfx-01:~#', '[vrf:none] root@qfx-01:~# ', 'admin@r1>', 'router1#', 'sw1>', 'sw1(config)#', 'ios-fake-01(config-if)#', 'eos-fake-01(config-s-tlink-)#', 'sw1(config-if-Et24)#', 'sw1(config-router)# ']) {
            expect(isPromptLine(line)).toBe(true)
        }
    })

    it('knows NX-OS two-stage and IOS XR prompts', () => {
        for (const line of ['nx-01(config-dual-stage)#', 'nx-01(config-dual-stage-if)#', 'RP/0/RP0/CPU0:xr-01#', 'RP/0/RSP0/CPU0:pe-1>', 'RP/0/RP0/CPU0:xr-01(config)#', 'RP/0/RP0/CPU0:xr-01(config-if)# ']) {
            expect(isPromptLine(line)).toBe(true)
            expect(isDeviceCliPrompt(line)).toBe(true)
        }
        expect(isBareCliPrompt('RP/0/RP0/CPU0:xr-01#')).toBe(true)
        expect(isPromptLine('RP/0/RP0/CPU0:xr-01#show ver')).toBe(false)
    })

    it('ignores output lines', () => {
        for (const line of ['Last login: Tue Dec 15 07:12:01 2026', 'Password:', 'Warning: something', '% Invalid input', 'interface Ethernet24', 'Enter configuration commands, one per line.  End with CNTL/Z.', '(config)#', 'x(config)#', 'Ethernet1 is up, line protocol is up (connected)', 'user@host disconnected from 192.0.2.1 port 22 >', 'user@host disk usage 95%', 'admin@sw1 logged in 2 days ago >', '100%', 'complete: 42%']) {
            expect(isPromptLine(line)).toBe(false)
        }
    })

    it('knows the Junos OS shell and local shells\' default prompts, also after a failed command', () => {
        for (const line of ['root@sw1:RE:0%', 'root@sw1%', 'user@host ~>', 'user@host ~/dev> ', 'user@host /p/t/c/scratchpad>', 'user@host ~ [127]>', 'user@host ~/dev (main) [1]> ', 'user@host ~ [1|0]>', 'root@host /etc#',
            'user@host ~ %', 'user@host tlink-dev % ', 'user@host ~ #', 'bash-3.2$', 'bash-5.1#', 'my-mac%']) {
            expect(isPromptLine(line)).toBe(true)
        }
    })
})

describe('very long lines', () => {
    const long = 'a'.repeat(300_000)

    it('don\'t hold up the app', () => {
        const start = performance.now()
        expect(isPromptLine(long)).toBe(false)
        expect(isPromptLine(`${long}>`)).toBe(true) // shaped like `router1>`
        expect(detectDeviceInfo(`admin@r1>\n${long}`).hostname).toBe('r1')
        expect(performance.now() - start).toBeLessThan(1000)
    })

    it('can end with the prompt', () => {
        expect(isPromptLine(`{"a":"${long}"}root@leaf1:~#`)).toBe(true)
        expect(detectDeviceInfo(`{"a":"${long}"}root@leaf1:~#`).hostname).toBe('leaf1')
    })
})

describe('isPromptLine — other systems\' default shells', () => {
    it('knows RHEL/Fedora and macOS bash, PowerShell, cmd.exe and oh-my-zsh prompts', () => {
        for (const line of ['[user@host ~]$', '[root@rhel-9 network-scripts]#', '[user@host ~]$ ', 'Users-Mac:~ user$', 'mac-mini:tlink-dev user$',
            'PS C:\\Users\\a>', 'PS C:\\Users\\a\\My Projects> ', 'PS C:\\repo [main]>', 'PS /home/a>', 'PS ~>', 'C:\\Users\\a>', 'C:\\>', 'D:\\work\\tlink>',
            '➜  ~', '➜  tlink-dev git:(main) ✗', '➜  tlink-dev git:(main)']) {
            expect(isPromptLine(line)).toBe(true)
            expect(isDeviceCliPrompt(line)).toBe(false)
        }
    })

    it('still ignores output lines shaped like them', () => {
        for (const line of ['Status: up 3 days, load 0.1$', 'C:\\x <DIR> y', 'PS output > file', '[ OK ] Started thing.', 'Directory of C:\\Users\\a', '-> next hop 10.0.0.1']) {
            expect(isPromptLine(line)).toBe(false)
        }
    })
})

describe('isDeviceCliPrompt', () => {
    it('is true at a network device\'s own prompt', () => {
        for (const line of ['sw1#', 'sw1>', 'eos-fake-01(config-if-Et24)#', 'admin@r1>', 'root@qfx-01#', '{master:0} admin@r1>', 'router1# ']) {
            expect(isDeviceCliPrompt(line)).toBe(true)
        }
    })

    it('is false at any shell, and for anything it can\'t place', () => {
        for (const line of ['root@qfx-01:~#', '[vrf:none] root@qfx-01:~# ', 'root@sw1:RE:0%', 'root@sw1%', 'bash-5.1#', 'sh-4.4$', 'bash-3.2$', 'my-mac%', 'user@host ~>', 'user@host ~ [127]>', 'user@host ~ %', 'user@host:~$', 'sw1#show ver', 'Password:', '']) {
            expect(isDeviceCliPrompt(line)).toBe(false)
        }
    })
})

describe('isBareCliPrompt', () => {
    it('tells IOS / EOS / NX-OS exec prompts from Junos and shell prompts', () => {
        for (const line of ['eos-fake-01#', 'ios-fake-01>', 'router1# ']) {
            expect(isBareCliPrompt(line)).toBe(true)
        }
        for (const line of ['admin@qfx-01>', 'root@qfx-01:~#', '[vrf:none] root@qfx-01:~# ', 'sw1(config)#', 'Password:', '']) {
            expect(isBareCliPrompt(line)).toBe(false)
        }
    })
})

describe('terminalDeviceOs', () => {
    it.each([
        ['nothing detected keeps the setting', null, 'junos', 'junos'],
        ['another vendor wins over the setting', 'ios-xe', 'junos', 'ios-xe'],
        ['Juniper: EVO detected on a Junos setting', 'evo', 'junos', 'evo'],
        ['Juniper: Junos detected on an EVO setting', 'junos', 'evo', 'junos'],
        ['Cisco: the setting wins (CDP neighbour lines look alike)', 'ios', 'ios-xe', 'ios-xe'],
        ['Arista detected on a Cisco setting', 'eos', 'nx-os', 'eos'],
    ] as const)('%s', (_name, detected, chosen, expected) => {
        expect(terminalDeviceOs(detected, chosen)).toBe(expected)
    })
})
