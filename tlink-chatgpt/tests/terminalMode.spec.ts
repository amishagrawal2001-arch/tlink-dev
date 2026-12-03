import { adaptCommandForPrompt, currentPromptLine, isShellPrompt } from '../src/utils/terminalMode'
import { checkCommandSafety } from '../src/utils/commandSafety'

describe('isShellPrompt', () => {
    it.each([
        '[vrf:none] root@la-q5130-05:~#',
        'root@la-q5130-05:~# ',
        'root@host:/var/log$',
        'admin@sw1:~$',
        'root@host:~ %',
        'bash-5.1#',
        'sh-4.4$',
    ])('shell: %p', (line) => {
        expect(isShellPrompt(line)).toBe(true)
    })

    it.each([
        'root@la-q5130-05>',
        'root@la-q5130-05#',
        'admin@r1> ',
        'router1#',
        '{master:0}',
        '-sh: show: command not found',
        '',
    ])('not a shell: %p', (line) => {
        expect(isShellPrompt(line)).toBe(false)
    })
})

describe('currentPromptLine', () => {
    it('returns the last non-empty line', () => {
        const output = 'show license | no-more\r\n-sh: no-more: command not found\r\n-sh: show: command not found\r\n[vrf:none] root@la-q5130-05:~# '
        expect(currentPromptLine(output)).toBe('[vrf:none] root@la-q5130-05:~#')
    })

    it('handles empty output', () => {
        expect(currentPromptLine('')).toBe('')
    })
})

describe('adaptCommandForPrompt', () => {
    const SHELL = '[vrf:none] root@la-q5130-05:~#'
    const CLI = 'root@la-q5130-05>'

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
