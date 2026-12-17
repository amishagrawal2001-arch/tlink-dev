import {
    checkCliConfigLines,
    cliErrors,
    cliPromptKind,
    cliWarnings,
    configDiff,
    configPlatformFor,
    eosSessionName,
    eosStageCommands,
    eosTimer,
    extractUnifiedDiff,
    inConfigModeCommand,
    indentCliLines,
    iosArchiveReady,
    iosLastChange,
    iosRevertCommand,
    iosTimerPending,
    iosxrDiff,
    nxosDualStagePrompt,
    platformConfirmMinutes,
    runningConfigLines,
    savedToStartup,
    selfUndoName,
    trialCommitCommand,
    trialCommitPlatform,
    trialCommitProblem,
    trialConfirmed,
} from '../src/utils/cliConfig'

describe('configPlatformFor', () => {
    it('maps device types to how their configuration is changed', () => {
        expect(configPlatformFor('junos')).toBe('junos')
        expect(configPlatformFor('evo')).toBe('junos')
        expect(configPlatformFor('eos')).toBe('eos')
        expect(configPlatformFor('ios')).toBe('ios')
        expect(configPlatformFor('ios-xe')).toBe('ios')
        expect(configPlatformFor('nx-os')).toBe('nxos')
        expect(configPlatformFor('ios-xr')).toBe('iosxr')
        expect(configPlatformFor('onie')).toBeUndefined()
        expect(trialCommitPlatform('nxos')).toBe(true)
        expect(trialCommitPlatform('iosxr')).toBe(true)
        expect(trialCommitPlatform('eos')).toBe(false)
    })

    it('names what undoes the change by itself', () => {
        expect(selfUndoName('junos', 5)).toBe('commit confirmed 5')
        expect(selfUndoName('eos', 5)).toBe('commit timer 00:05:00')
        expect(selfUndoName('ios', 10)).toBe('configure terminal revert timer 10')
        expect(selfUndoName('nxos', 10)).toBe('commit confirmed 600')
        expect(selfUndoName('iosxr', 5)).toBe('commit confirmed 300')
    })

    it('keeps IOS XR within the 300 seconds commit confirmed takes there', () => {
        expect(platformConfirmMinutes('iosxr', 10)).toBe(5)
        expect(platformConfirmMinutes('iosxr', 2)).toBe(2)
        expect(platformConfirmMinutes('nxos', 10)).toBe(10)
        expect(platformConfirmMinutes('junos', 10)).toBe(10)
        expect(trialCommitCommand(1)).toBe('commit confirmed 60')
    })
})

describe('checkCliConfigLines', () => {
    it('takes a list written as text (small local models send arrays that way)', () => {
        // (The trailing exit is dropped, as always.)
        const want = { ok: true, lines: ['interface Ethernet24', 'no switchport', 'ip address 192.0.2.1/31'] }
        expect(checkCliConfigLines('["interface Ethernet24", "no switchport", "ip address 192.0.2.1/31", "exit"]')).toEqual(want)
        expect(checkCliConfigLines(['["interface Ethernet24", "no switchport", "ip address 192.0.2.1/31", "exit"]'])).toEqual(want)
        expect(checkCliConfigLines("['interface Ethernet24', 'no switchport', 'ip address 192.0.2.1/31', 'exit']")).toEqual(want)
        expect(checkCliConfigLines(["['interface Ethernet24', 'description it\\'s ours']"])).toEqual({ ok: true, lines: ['interface Ethernet24', "description it's ours"] })
    })

    it('refuses lines that start with a bracket or a quote', () => {
        for (const line of ['["interface Ethernet24", "no switchport"', '"description uplink"', '{ interface Ethernet24 }']) {
            const result = checkCliConfigLines([line])
            expect(result.ok).toBe(false)
            expect('error' in result ? result.error : '').toContain('Not a configuration line')
        }
        // ACL entries start with their sequence number.
        expect(checkCliConfigLines(['ip access-list standard MGMT', '10 permit 192.0.2.0 0.0.0.255', 'exit']).ok).toBe(true)
    })

    it('keeps configuration-mode lines in order, trimmed, without comments, blanks or a trailing exit', () => {
        expect(checkCliConfigLines(['interface Ethernet24', '   no switchport', '', '! routed now', '   ip address 192.0.2.1/31', 'exit']))
            .toEqual({ ok: true, lines: ['interface Ethernet24', 'no switchport', 'ip address 192.0.2.1/31'] })
        expect(checkCliConfigLines('interface Ethernet1\n description uplink\nexit\ninterface Ethernet2\n description core\nexit'))
            .toEqual({ ok: true, lines: ['interface Ethernet1', 'description uplink', 'exit', 'interface Ethernet2', 'description core'] })
    })

    it('drops the configure terminal / end / write memory a copied snippet has', () => {
        expect(checkCliConfigLines(['enable', 'configure terminal', 'interface Gi1/0/1', 'description x', 'end', 'write memory']))
            .toEqual({ ok: true, lines: ['interface Gi1/0/1', 'description x'] })
        expect(checkCliConfigLines(['conf t', 'vlan 200', 'name lab', 'exit', 'end', 'copy running-config startup-config']))
            .toEqual({ ok: true, lines: ['vlan 200', 'name lab'] })
        expect(checkCliConfigLines(['configure session x', 'vlan 200', 'commit'])).toEqual({ ok: true, lines: ['vlan 200'] })
    })

    it('refuses exec commands and session commands in the middle', () => {
        for (const line of ['show running-config', 'do show ip interface brief', 'write memory', 'end', 'commit', 'reload in 5', 'copy run start', 'configure replace flash:x', 'terminal length 0', 'clear counters']) {
            const result = checkCliConfigLines(['interface Ethernet1', line, 'description x'])
            expect(result.ok).toBe(false)
            expect('error' in result ? result.error : '').toMatch(/Not a configuration line/)
        }
    })

    it('refuses what would break the session or leak a secret', () => {
        const error = (lines: string[]): string => {
            const result = checkCliConfigLines(lines)
            return 'error' in result ? result.error : ''
        }
        expect(error(['interface Ethernet1', 'description what?'])).toMatch(/"\?"/)
        expect(error(['archive', 'path flash:x'])).toMatch(/archive/)
        expect(error(['no archive'])).toMatch(/archive/)
        expect(error(['banner motd ^hello^'])).toMatch(/Banners/)
        expect(error(['crypto key generate rsa modulus 2048'])).toMatch(/crypto key/)
        expect(error(['username ops secret hunter2'])).toMatch(/Passwords and secrets/)
        expect(error(['enable secret 0 x'])).toMatch(/Not a configuration line|Passwords/)
        expect(error(['line vty 0 4', 'password x'])).toMatch(/Passwords and secrets/)
        expect(error(['key chain k', 'key 1', 'key-string x'])).toMatch(/Passwords and secrets/)
        expect(error(['interface Ethernet1', 'description a\u0007b'])).toMatch(/control character/)
        expect(error([`description ${'x'.repeat(600)}`])).toMatch(/too long/)
        expect(error(Array.from({ length: 201 }, (_, i) => `vlan ${i + 2}`))).toMatch(/Too many lines/)
    })

    it('needs something to apply', () => {
        expect(checkCliConfigLines([]).ok).toBe(false)
        expect(checkCliConfigLines(['configure terminal', 'end']).ok).toBe(false)
        expect(checkCliConfigLines(['exit', 'exit']).ok).toBe(false)
        expect(checkCliConfigLines(undefined).ok).toBe(false)
    })
})

describe('indentCliLines', () => {
    it('indents lines under the section they are typed in', () => {
        expect(indentCliLines(['interface Ethernet24', 'no switchport', 'ip address 192.0.2.1/31', 'exit', 'ip route 0.0.0.0/0 192.0.2.254'])).toEqual([
            'interface Ethernet24', '  no switchport', '  ip address 192.0.2.1/31', 'exit', 'ip route 0.0.0.0/0 192.0.2.254',
        ])
        expect(indentCliLines(['router bgp 65001', 'address-family ipv4', 'network 198.51.100.0 mask 255.255.255.0', 'exit-address-family', 'exit'])).toEqual([
            'router bgp 65001', '  address-family ipv4', '    network 198.51.100.0 mask 255.255.255.0', '  exit-address-family', 'exit',
        ])
        // A new section without exit, and a removed one, start at the left again.
        expect(indentCliLines(['interface Gi1/0/1', 'description a', 'interface Gi1/0/2', 'description b', 'no interface Vlan20', 'hostname x'])).toEqual([
            'interface Gi1/0/1', '  description a', 'interface Gi1/0/2', '  description b', 'no interface Vlan20', 'hostname x',
        ])
    })
})

describe('cliPromptKind', () => {
    it('tells privileged EXEC from user EXEC and configuration mode', () => {
        expect(cliPromptKind('eos-01#')).toBe('exec')
        expect(cliPromptKind('  Router1#  ')).toBe('exec')
        expect(cliPromptKind('eos-01>')).toBe('user')
        expect(cliPromptKind('eos-01(config)#')).toBe('config')
        expect(cliPromptKind('eos-01(config-s-tlink-)#')).toBe('config')
        expect(cliPromptKind('Router1(config-if)#')).toBe('config')
        expect(cliPromptKind('nx-01(config-dual-stage)#')).toBe('config')
        expect(cliPromptKind('RP/0/RP0/CPU0:xr-01#')).toBe('exec')
        expect(cliPromptKind('RP/0/RSP0/CPU0:pe-1>')).toBe('user')
        expect(cliPromptKind('RP/0/RP0/CPU0:xr-01(config-if)#')).toBe('config')
        expect(cliPromptKind('[admin@eos-01 ~]$')).toBe('unknown')
        expect(cliPromptKind('root@qfx-01>')).toBe('unknown')
        expect(cliPromptKind('')).toBe('unknown')
    })
})

describe('cliErrors / cliWarnings', () => {
    it('finds IOS and EOS errors, not syslog messages', () => {
        const output = [
            'ip address 192.0.2.1 255.255.255.254',
            '                ^',
            '% Invalid input detected at \'^\' marker.',
            '*Dec 15 03:10:11.123: %SYS-5-CONFIG_I: Configured from console by admin on vty0',
            '%LINK-3-UPDOWN: Interface GigabitEthernet1/0/24, changed state to up',
        ].join('\n')
        expect(cliErrors(output)).toEqual(['% Invalid input detected at \'^\' marker.'])
        expect(cliErrors('%No Rollback Confirmed Change pending')).toEqual(['%No Rollback Confirmed Change pending'])
        expect(cliErrors('% Incomplete command')).toEqual(['% Incomplete command'])
        expect(cliErrors('Copy completed successfully.')).toEqual([])
    })

    it('finds EOS warnings', () => {
        expect(cliWarnings('! IP configuration will be ignored while interface Ethernet24 is not a routed port.\n!\n')).toEqual(['! IP configuration will be ignored while interface Ethernet24 is not a routed port.'])
    })
})

describe('EOS steps', () => {
    it('names sessions per step', () => {
        expect(eosSessionName('ab12CD34ef56gh')).toBe('tlink-ai-ab12CD34ef56')
        expect(eosSessionName('--')).toBe('tlink-ai-change')
    })

    it('writes the commit timer as hh:mm:ss', () => {
        expect(eosTimer(5)).toBe('00:05:00')
        expect(eosTimer(60)).toBe('01:00:00')
        expect(eosTimer(0)).toBe('00:05:00')
        expect(eosTimer(500)).toBe('01:00:00')
    })

    it('comes back to the session top level before the diff, whatever sub-mode the lines end in', () => {
        expect(eosStageCommands('tlink-ai-x', ['interface Ethernet24', 'no switchport'])).toEqual([
            'configure session tlink-ai-x', 'interface Ethernet24', 'no switchport', 'end', 'configure session tlink-ai-x', 'show session-config diffs',
        ])
    })

    it('reads the unified diff, without its file lines or the prompt after it', () => {
        const output = [
            '--- system:/running-config',
            '+++ session:/tlink-ai-x-session-config',
            '@@ -12,7 +12,8 @@',
            ' !',
            ' interface Ethernet24',
            '-   switchport access vlan 100',
            '+   no switchport',
            '+   ip address 192.0.2.1/31',
            ' !',
            'eos-01(config-s-tlink-)#',
        ].join('\n')
        expect(extractUnifiedDiff(output)).toBe([
            '@@ -12,7 +12,8 @@',
            ' !',
            ' interface Ethernet24',
            '-   switchport access vlan 100',
            '+   no switchport',
            '+   ip address 192.0.2.1/31',
            ' !',
        ].join('\n'))
        expect(extractUnifiedDiff('')).toBe('')
        expect(extractUnifiedDiff('eos-01(config-s-tlink-)#')).toBe('')
    })
})

describe('IOS steps', () => {
    it('sees whether the archive can hold the configuration to revert to', () => {
        expect(iosArchiveReady([
            'There are currently 2 archive configurations saved.',
            'The next archive file will be named flash:router-backup-2',
            ' Archive #  Name',
            '   1       flash:router-backup-1 <- Most Recent',
        ].join('\n'))).toBe(true)
        expect(iosArchiveReady('Archive feature not enabled')).toBe(false)
        expect(iosArchiveReady('% Invalid input detected at \'^\' marker.')).toBe(false)
    })

    it('reads the last configuration change', () => {
        expect(iosLastChange('! Last configuration change at 03:10:11 UTC Tue Dec 15 2026 by admin\n')).toBe('! Last configuration change at 03:10:11 UTC Tue Dec 15 2026 by admin')
        expect(iosLastChange('Building configuration...')).toBe('')
    })

    it('starts the revert timer within the allowed minutes', () => {
        expect(iosRevertCommand(5)).toBe('configure terminal revert timer 5')
        expect(iosRevertCommand(999)).toBe('configure terminal revert timer 60')
    })

    it('sees whether the revert timer runs', () => {
        expect(iosTimerPending('Time configured(or reset): 03:10:11 UTC Tue Dec 15 2026\nTimer type: revert timer\nTimer value: 5 min')).toBe(true)
        expect(iosTimerPending('%No Rollback Confirmed Change pending')).toBe(false)
    })

    it('sees whether write memory worked', () => {
        expect(savedToStartup('Building configuration...\n[OK]')).toBe(true)
        expect(savedToStartup('Copy completed successfully.')).toBe(true)
        expect(savedToStartup('% Error opening nvram:startup-config (No space left on device)')).toBe(false)
    })
})

const IOS_RUNNING = [
    'Building configuration...',
    '',
    'Current configuration : 1234 bytes',
    '!',
    '! Last configuration change at 03:10:11 UTC Tue Dec 15 2026 by admin',
    '!',
    'version 17.9',
    'hostname ios-01',
    'ntp clock-period 36028797',
    '!',
    'vlan 100',
    ' name users',
    '!',
    'interface GigabitEthernet1/0/24',
    ' switchport access vlan 100',
    ' switchport mode access',
    '!',
    'router bgp 65001',
    ' neighbor 192.0.2.9 remote-as 65002',
    ' address-family ipv4',
    '  neighbor 192.0.2.9 activate',
    ' exit-address-family',
    '!',
    'end',
    '',
    'ios-01#',
].join('\n')

describe('runningConfigLines', () => {
    it('keeps the configuration and its indentation, not the header, comments, volatile lines or prompt', () => {
        expect(runningConfigLines(IOS_RUNNING)).toEqual([
            'version 17.9',
            'hostname ios-01',
            'vlan 100',
            ' name users',
            'interface GigabitEthernet1/0/24',
            ' switchport access vlan 100',
            ' switchport mode access',
            'router bgp 65001',
            ' neighbor 192.0.2.9 remote-as 65002',
            ' address-family ipv4',
            '  neighbor 192.0.2.9 activate',
            ' exit-address-family',
        ])
    })
})

describe('configDiff', () => {
    const before = runningConfigLines(IOS_RUNNING)

    it('is empty when nothing changed (a new clock-period or timestamp is not a change)', () => {
        const after = runningConfigLines(IOS_RUNNING.replace('36028797', '36028800').replace('03:10:11', '04:00:00'))
        expect(configDiff(before, after)).toBe('')
    })

    it('shows changed lines under their section', () => {
        const after = before.flatMap(line => line === ' switchport access vlan 100' ? [] : line === ' switchport mode access' ? [' no switchport', ' ip address 192.0.2.1 255.255.255.254'] : [line])
        expect(configDiff(before, after)).toBe([
            'interface GigabitEthernet1/0/24',
            '-  switchport access vlan 100',
            '-  switchport mode access',
            '+  no switchport',
            '+  ip address 192.0.2.1 255.255.255.254',
        ].join('\n'))
    })

    it('shows new and removed sections whole, where they were', () => {
        const after = [...before.filter(line => line !== 'vlan 100' && line !== ' name users'), 'vlan 200', ' name lab']
        expect(configDiff(before, after)).toBe([
            '- vlan 100',
            '-  name users',
            '+ vlan 200',
            '+  name lab',
        ].join('\n'))
        const middle = before.flatMap(line => line === 'vlan 100' ? ['ip route 0.0.0.0 0.0.0.0 192.0.2.254', line] : [line])
        expect(configDiff(before, middle)).toBe('+ ip route 0.0.0.0 0.0.0.0 192.0.2.254')
    })

    it('shows the sub-section a nested change sits in', () => {
        const after = before.flatMap(line => line === '  neighbor 192.0.2.9 activate' ? [line, '  network 198.51.100.0 mask 255.255.255.0'] : [line])
        expect(configDiff(before, after)).toBe([
            'router bgp 65001',
            '   address-family ipv4',
            '+   network 198.51.100.0 mask 255.255.255.0',
        ].join('\n'))
    })

    it('works with EOS indentation and tells repeated top-level lines apart', () => {
        const eos = ['hostname eos-01', 'interface Ethernet1', '   description a', 'interface Ethernet2', '   description b', 'ip route 0.0.0.0/0 192.0.2.254', 'ip route 0.0.0.0/0 192.0.2.254']
        const after = ['hostname eos-01', 'interface Ethernet1', '   description a', 'interface Ethernet2', '   description core-01', 'ip route 0.0.0.0/0 192.0.2.254']
        expect(configDiff(eos, after)).toBe([
            'interface Ethernet2',
            '-    description b',
            '+    description core-01',
            '- ip route 0.0.0.0/0 192.0.2.254',
        ].join('\n'))
    })
})

describe('NX-OS and IOS XR steps', () => {
    it('drops a copied snippet\'s configure dual-stage / configure exclusive and commit', () => {
        expect(checkCliConfigLines(['configure dual-stage', 'interface Ethernet1/24', 'exit', 'commit']))
            .toEqual({ ok: true, lines: ['interface Ethernet1/24'] })
        expect(checkCliConfigLines(['configure exclusive', 'interface Gi0/0/0/1', 'description uplink', 'exit', 'commit confirmed 300', 'end']))
            .toEqual({ ok: true, lines: ['interface Gi0/0/0/1', 'description uplink'] })
    })

    it('takes IOS XR route policies, which end in end-policy', () => {
        expect(checkCliConfigLines(['route-policy PASS', 'pass', 'end-policy'])).toEqual({ ok: true, lines: ['route-policy PASS', 'pass', 'end-policy'] })
        expect(checkCliConfigLines(['interface Gi0/0/0/1', 'commit', 'description uplink']).ok).toBe(false)
    })

    it('knows NX-OS\'s two-stage session from plain configuration mode', () => {
        expect(nxosDualStagePrompt('nx-01(config-dual-stage)#')).toBe(true)
        expect(nxosDualStagePrompt('nx-01(config-dual-stage-if)# ')).toBe(true)
        expect(nxosDualStagePrompt('nx-01(config)#')).toBe(false)
        expect(nxosDualStagePrompt('nx-01(config-if)#')).toBe(false)
        expect(nxosDualStagePrompt('nx-01#')).toBe(false)
    })

    it('sees the confirming commit, with or without IOS XR\'s %', () => {
        expect(trialConfirmed('Confirming commit for trial session.')).toBe(true)
        expect(trialConfirmed('% Confirming commit for trial session.\nRP/0/RP0/CPU0:xr-01(config)#')).toBe(true)
        expect(trialConfirmed('Configuration committed by user \'admin\' using Commit ID : 1000000012')).toBe(false)
        expect(cliErrors('% Confirming commit for trial session.')).toEqual([])
    })

    it('finds why a commit failed', () => {
        expect(trialCommitProblem('Configuration committed by user \'admin\' using Commit ID : 1000000012')).toBe('')
        expect(trialCommitProblem('% Failed to commit one or more configuration items during a pseudo-atomic operation. All changes made have been reverted.'))
            .toMatch(/^% Failed to commit/)
        expect(trialCommitProblem('ERROR: Failed to commit configuration, rolled back')).toMatch(/^ERROR/)
        expect(trialCommitProblem('Verification failed for: interface Ethernet1/24: Cannot configure an IP address on a Layer 2 port\nERROR: Failed to commit configuration, rolled back\nnx-01(config-dual-stage)#'))
            .toBe('Verification failed for: interface Ethernet1/24: Cannot configure an IP address on a Layer 2 port ERROR: Failed to commit configuration, rolled back')
        expect(trialCommitProblem('Verification failed for interface Ethernet1/24')).toBe('')
    })

    it('reads IOS XR\'s show commit changes diff as diff lines', () => {
        const output = [
            'Wed Dec 16 10:00:00.000 UTC',
            'Building configuration...',
            '!! IOS XR Configuration 7.9.2',
            '+  interface GigabitEthernet0/0/0/1',
            '+   description uplink to core-01',
            '+   ipv4 address 192.0.2.1 255.255.255.254',
            '   !',
            '   interface GigabitEthernet0/0/0/2',
            '<-  description old',
            '+>  description new',
            '   !',
            'end',
            '',
            'RP/0/RP0/CPU0:xr-01(config)#',
        ].join('\n')
        expect(iosxrDiff(output)).toBe([
            '+ interface GigabitEthernet0/0/0/1',
            '+  description uplink to core-01',
            '+  ipv4 address 192.0.2.1 255.255.255.254',
            '  interface GigabitEthernet0/0/0/2',
            '- description old',
            '+ description new',
        ].join('\n'))
        expect(iosxrDiff('Building configuration...\n!! IOS XR Configuration 7.9.2\nend\n')).toBe('')
    })

    it('puts do in front of show in IOS XR configuration mode only', () => {
        expect(inConfigModeCommand('iosxr', 'show ipv4 interface brief')).toBe('do show ipv4 interface brief')
        expect(inConfigModeCommand('iosxr', 'do show clock')).toBe('do show clock')
        expect(inConfigModeCommand('nxos', 'show ip interface brief')).toBe('show ip interface brief')
    })

    it('sees NX-OS\'s copy running-config startup-config finish', () => {
        expect(savedToStartup('[########################################] 100%\nCopy complete.')).toBe(true)
        expect(savedToStartup('% Permission denied')).toBe(false)
    })
})
