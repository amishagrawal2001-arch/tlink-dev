import { adaptCommandForPrompt, adaptCommandWithFilters, currentPromptLine, isShellPrompt, junosQuotes, splitShellFilters } from '../src/utils/terminalMode'
import { checkCommandSafety } from '../src/utils/commandSafety'

describe('isShellPrompt', () => {
    it.each([
        '[vrf:none] root@qfx-01:~#',
        'root@qfx-01:~# ',
        'root@host:/var/log$',
        'admin@sw1:~$',
        'root@host:~ %',
        'bash-5.1#',
        'sh-4.4$',
        // Junos OS (FreeBSD) shell, on a box with two routing engines and with one.
        'root@sw1:RE:0%',
        'root@sw1:RE:1% ',
        'root@sw1%',
        '{master:0} root@sw1:RE:0%',
    ])('shell: %p', (line) => {
        expect(isShellPrompt(line)).toBe(true)
    })

    it.each([
        'root@qfx-01>',
        'root@qfx-01#',
        'admin@r1> ',
        'router1#',
        '{master:0}',
        '-sh: show: command not found',
        'Ethernet1 is up, 10% utilisation',
        'sw1%',
        '',
    ])('not a shell: %p', (line) => {
        expect(isShellPrompt(line)).toBe(false)
    })
})

describe('adaptCommandForPrompt at the Junos OS shell', () => {
    it('sends Junos commands through cli -c there', () => {
        expect(adaptCommandForPrompt('show version | no-more', 'root@sw1:RE:0%', 'junos')).toEqual({ command: 'cli -c \'show version | no-more\'', wrapped: true })
        expect(adaptCommandForPrompt('show version', 'root@sw1%', 'junos').wrapped).toBe(true)
        expect(adaptCommandForPrompt('show version', 'root@sw1>', 'junos').wrapped).toBe(false)
    })
})

describe('currentPromptLine', () => {
    it('returns the last non-empty line', () => {
        const output = 'show license | no-more\r\n-sh: no-more: command not found\r\n-sh: show: command not found\r\n[vrf:none] root@qfx-01:~# '
        expect(currentPromptLine(output)).toBe('[vrf:none] root@qfx-01:~#')
    })

    it('handles empty output', () => {
        expect(currentPromptLine('')).toBe('')
    })
})

describe('adaptCommandForPrompt', () => {
    const SHELL = '[vrf:none] root@qfx-01:~#'
    const CLI = 'root@qfx-01>'

    it('wraps a Junos CLI command in cli -c at the shell (the reported case)', () => {
        expect(adaptCommandForPrompt('show license | no-more', SHELL, 'evo'))
            .toEqual({ command: 'cli -c \'show license | no-more\'', wrapped: true })
    })

    it.each(['show bgp summary', 'monitor interface traffic', 'request support information'])('wraps %p on junos', (command) => {
        expect(adaptCommandForPrompt(command, 'root@r1:~ %', 'junos').wrapped).toBe(true)
    })

    it('uses double quotes when the command contains single quotes', () => {
        expect(adaptCommandForPrompt('show log messages | match \'down\'', SHELL, 'evo').command)
            .toBe('cli -c "show log messages | match \'down\'"')
    })

    it.each([
        ['already at the Junos CLI', 'show license', CLI, 'evo'],
        ['configuration mode prompt', 'show | compare', 'root@r1#', 'junos'],
        ['a shell command', 'ip link show', SHELL, 'evo'],
        ['ping exists in the shell too', 'ping 10.0.0.1 count 5', SHELL, 'evo'],
        ['already wrapped', 'cli -c \'show version\'', SHELL, 'evo'],
        ['non-Junos variant', 'show version', 'admin@host:~$', 'ios'],
        ['multi-line block', 'show version\nshow chassis alarms', SHELL, 'evo'],
        ['both quote kinds', 'show log | match "a\'b"', SHELL, 'evo'],
    ])('leaves it alone: %s', (_label, command, prompt, variant) => {
        expect(adaptCommandForPrompt(command, prompt, variant)).toEqual({ command, wrapped: false })
    })

    it('the wrapped command still passes the safety check as low risk', () => {
        const { command } = adaptCommandForPrompt('show license | no-more', SHELL, 'evo')
        expect(checkCommandSafety(command, ['show', 'monitor', 'request support information', 'ping', 'traceroute'])).toEqual(expect.objectContaining({ safe: true, risk: 'low' }))
    })
})

describe('splitShellFilters — read-only shell filters stay outside cli -c', () => {
    it.each([
        ['show lldp neighbors | grep ae1', 'show lldp neighbors', '| grep ae1'],
        ['show interfaces terse | match ae | grep -E "^(et|xe)" | wc -l', 'show interfaces terse | match ae', '| grep -E "^(et|xe)" | wc -l'],
        ['show log messages | grep -F LACP | tail -n 20', 'show log messages', '| grep -F LACP | tail -n 20'],
        ["show log messages | grep -i 'link down' | head -5", 'show log messages', "| grep -i 'link down' | head -5"],
    ])('%s', (command, junos, shell) => {
        expect(splitShellFilters(command)).toEqual({ junos, shell })
    })

    it.each([
        'show log messages | match "a|b"',
        'show version | grep Junos | sh',
        'show version | grep Junos > /tmp/x',
        'show log messages | tail -f',
        'show log messages | tail -Fn 20',
        'show version | grep "$(id)"',
        'show version | grep `id`',
        'show interfaces | sort -o /tmp/x',
        'show version || grep Junos',
        'show version | grep Junos; reboot',
        'show version | awk \'{print $1}\'',
        'show version | grep "unterminated',
    ])('leaves %p whole', (command) => {
        expect(splitShellFilters(command)).toEqual({ junos: command, shell: '' })
    })
})

describe('adaptCommandWithFilters', () => {
    const paginate = (command: string) => `${command} | no-more`

    it('wraps only the Junos part at a shell prompt', () => {
        expect(adaptCommandWithFilters('show lldp neighbors | grep ae1', 'root@r1:~#', { variant: 'evo', paginate }))
            .toEqual({ command: "cli -c 'show lldp neighbors | no-more' | grep ae1", wrapped: true })
    })

    it('keeps a time limit outside cli -c, where the shell runs it', () => {
        expect(adaptCommandWithFilters('timeout 20 monitor traffic interface et-0/0/0 count 5', 'root@r1:~#', { variant: 'evo' }))
            .toEqual({ command: "timeout 20 cli -c 'monitor traffic interface et-0/0/0 count 5'", wrapped: true })
        expect(adaptCommandWithFilters("timeout 20 cli -c 'monitor traffic interface et-0/0/0 count 5'", 'root@r1:~#', { variant: 'evo' }).command)
            .toBe("timeout 20 cli -c 'monitor traffic interface et-0/0/0 count 5'")
    })

    it('keeps everything inside when the tail is not a safe filter', () => {
        expect(adaptCommandWithFilters('show version | grep Junos | sh', 'root@r1:~#', { variant: 'evo', paginate }))
            .toEqual({ command: "cli -c 'show version | grep Junos | sh | no-more'", wrapped: true })
    })

    it('changes nothing at the Junos CLI prompt but the pagination bypass', () => {
        expect(adaptCommandWithFilters('show lldp neighbors | grep ae1', 'root@r1>', { variant: 'evo', paginate }))
            .toEqual({ command: 'show lldp neighbors | grep ae1 | no-more', wrapped: false })
    })
})

// The Junos CLI doesn't take ' as a quote (QFX5230, 25.2X100-D20.6-EVO):
// `match 'Junos: 25'` → "syntax error: 25'", `match 'Junos'` → no lines.
describe('junosQuotes', () => {
    it('puts single-quoted Junos text in double quotes', () => {
        expect(junosQuotes("show interface et-0/0/14 statistics | match 'input errors'")).toBe('show interface et-0/0/14 statistics | match "input errors"')
        expect(junosQuotes("show log messages | match 'error' | except 'debug'")).toBe('show log messages | match "error" | except "debug"')
        expect(junosQuotes('show version | match "Junos: 25"')).toBe('show version | match "Junos: 25"')
    })

    it('requotes inside a cli -c the model wrote, and wraps it in single quotes', () => {
        expect(junosQuotes("cli -c \"show version | match 'Junos: 25'\" | grep -c 'x'")).toBe("cli -c 'show version | match \"Junos: 25\"' | grep -c 'x'")
        expect(junosQuotes("cli -c 'show version'")).toBe("cli -c 'show version'")
    })

    it('leaves shell commands and text it cannot requote safely', () => {
        expect(junosQuotes("ls -l '/var/log'")).toBe("ls -l '/var/log'")
        expect(junosQuotes("show log messages | match 'say \"hi\"'")).toBe("show log messages | match 'say \"hi\"'")
        expect(junosQuotes("show log messages | match '$HOME'")).toBe("show log messages | match '$HOME'")
        expect(junosQuotes("show log messages | match \"it's\"")).toBe("show log messages | match \"it's\"")
        expect(junosQuotes("show log messages | match 'open")).toBe("show log messages | match 'open")
    })

    it('is applied when sending to Junos and EVO only, never to the shell filters', () => {
        const paginate = (junos: string): string => `${junos} | no-more`
        expect(adaptCommandWithFilters("show interfaces et-0/0/14 extensive | match 'input errors'", 'root@r1:~#', { variant: 'evo', paginate }).command)
            .toBe('cli -c \'show interfaces et-0/0/14 extensive | match "input errors" | no-more\'')
        expect(adaptCommandWithFilters("show log messages | match 'lacp' | grep 'et-0'", 'root@r1:~#', { variant: 'evo', paginate }).command)
            .toBe('cli -c \'show log messages | match "lacp" | no-more\' | grep \'et-0\'')
        expect(adaptCommandWithFilters("show version | match 'Junos'", 'root@r1>', { variant: 'junos' }).command).toBe('show version | match "Junos"')
        expect(adaptCommandWithFilters("show version | include 'IOS'", 'r1#', { variant: 'ios' }).command).toBe("show version | include 'IOS'")
    })

    it('reads the same to the safety check after requoting', () => {
        const allow = ['show']
        for (const command of ["show log messages | match 'error'", "show chassis hardware | match 'not present'", "show log messages | match 'a|b'"]) {
            expect(checkCommandSafety(junosQuotes(command), allow)).toEqual(checkCommandSafety(command, allow))
        }
    })
})
