import { batchHasOutput, batchRejectedByShell, buildBatchAnalysisPrompt, cleanCapturedOutput, commandFinished, describeRunTarget, NO_RESPONSE_MS, noResponse, outputAfterEcho, shellRejectedCommand } from '../src/utils/runAll'

const WAIT = { idleMs: 2500, promptSettleMs: 400, maxMs: 30_000 }

describe('commandFinished', () => {
    it('waits while nothing has arrived', () => {
        expect(commandFinished({ output: '', msSinceLastData: 5000, msSinceStart: 5000 }, WAIT)).toBe(false)
    })

    it('finishes soon after the output ends at a prompt', () => {
        const output = 'cli -c "show chassis hardware | match Xcvr"\nXcvr 32  REV 01  740-085351\n[vrf:none] root@qfx-01:~# '
        expect(commandFinished({ output, msSinceLastData: 200, msSinceStart: 1500 }, WAIT)).toBe(false)
        expect(commandFinished({ output, msSinceLastData: 450, msSinceStart: 1700 }, WAIT)).toBe(true)
    })

    it('does not treat a mid-output line as the prompt', () => {
        const output = 'show interfaces terse\nInterface   Admin Link\net-0/0/0    up    up\n'
        expect(commandFinished({ output, msSinceLastData: 450, msSinceStart: 1000 }, WAIT)).toBe(false)
    })

    it('finishes when output goes idle, prompt or not', () => {
        expect(commandFinished({ output: 'partial line', msSinceLastData: 2500, msSinceStart: 4000 }, WAIT)).toBe(true)
    })

    // zsh: its line-start mark, spaces, then `\r` and the prompt on the same line (seen 2026-12-16).
    it('finds a zsh prompt after the carriage returns', () => {
        const command = 'echo ok'
        for (const prompt of ['my-mac% ', 'user@host ~ % ']) {
            const output = `${command}\r\r\nok\r\n%${' '.repeat(80)}\r \r\r${prompt}`
            expect(commandFinished({ output, command, promptBefore: true, msSinceLastData: 450, msSinceStart: 600 }, WAIT)).toBe(true)
            expect(cleanCapturedOutput(output, command)).toBe('ok')
        }
    })

    it('gives up at the max wait', () => {
        expect(commandFinished({ output: '', msSinceLastData: 30_000, msSinceStart: 30_000 }, WAIT)).toBe(true)
    })
})

// A capture on a QFX printed two NOTE lines, then waited for frames that never
// came; 2.5 s of quiet was taken as done and the next command typed into it.
describe('commandFinished — a terminal that was at a prompt', () => {
    const command = "cli -c 'monitor traffic interface et-0/0/0 matching \"ether proto 0x8809\" count 5 no-resolve'"
    const capture = `${command}\r\nNOTE: only packets originating from and destined to the RE will be captured\r\nNOTE: use -T to see the VRF of the packet\r\n`

    it('is not finished by quiet alone', () => {
        expect(commandFinished({ output: capture, command, promptBefore: true, msSinceLastData: 20_000, msSinceStart: 22_000 }, WAIT)).toBe(false)
        expect(commandFinished({ output: capture, command, msSinceLastData: 2500, msSinceStart: 4000 }, WAIT)).toBe(true)
    })

    it('finishes once the prompt is back, or at the max wait', () => {
        const ended = `${capture}5 packets received by filter\r\n[vrf:none] root@qfx-01:~# `
        expect(commandFinished({ output: ended, command, promptBefore: true, msSinceLastData: 450, msSinceStart: 9000 }, WAIT)).toBe(true)
        expect(commandFinished({ output: capture, command, promptBefore: true, msSinceLastData: 28_000, msSinceStart: 30_000 }, WAIT)).toBe(true)
    })
})

describe('commandFinished — the echoed command line', () => {
    const command = 'show route table inet.0 | no-more'

    it('keeps waiting while only the echo has arrived, however long the device is quiet', () => {
        const output = `${command}\r\n`
        expect(commandFinished({ output, command, msSinceLastData: 8000, msSinceStart: 8000 }, WAIT)).toBe(false)
    })

    it('then finishes on idle once the command prints', () => {
        const output = `${command}\r\ninet.0: 812 destinations, 812 routes (812 active)\r\n`
        expect(commandFinished({ output, command, msSinceLastData: 2500, msSinceStart: 9000 }, WAIT)).toBe(true)
    })

    it('finishes at the next prompt for a command that prints nothing', () => {
        const output = 'set cli screen-width 0\r\n\r\nadmin@r1> '
        expect(commandFinished({ output, command: 'set cli screen-width 0', msSinceLastData: 450, msSinceStart: 600 }, WAIT)).toBe(true)
    })

    it('counts everything when the device did not echo the command', () => {
        expect(commandFinished({ output: 'Password:', command, msSinceLastData: 2500, msSinceStart: 3000 }, WAIT)).toBe(true)
    })

    it('still gives up at the max wait', () => {
        expect(commandFinished({ output: `${command}\r\n`, command, msSinceLastData: 30_000, msSinceStart: 30_000 }, WAIT)).toBe(true)
    })
})

describe('outputAfterEcho', () => {
    it.each([
        ['echo line not finished yet', 'show version', 'show vers', 'show vers'],
        ['echo line not ended yet', 'show version', 'show version', ''],
        ['output after the echo', 'show version', 'show version\r\nHostname: r1\n', 'Hostname: r1\n'],
        ['echo after a prompt', 'show version', 'admin@r1> show version\nJunos: 23.4R2\n', 'Junos: 23.4R2\n'],
        ['no echo', 'show version', 'Hostname: r1\n', 'Hostname: r1\n'],
    ])('%s', (_name, command, output, expected) => {
        expect(outputAfterEcho(output, command)).toBe(expected)
    })
})

describe('cleanCapturedOutput', () => {
    it('drops the echoed command and the trailing prompt', () => {
        const raw = '\r\n[vrf:none] root@qfx-01:~# cli -c "show chassis hardware | match Xcvr"\r\nXcvr 32  REV 01  740-085351  QSFP-DD-400G\r\nXcvr 33  REV 01  740-085351  QSFP-DD-400G\r\n\r\n[vrf:none] root@qfx-01:~# '
        expect(cleanCapturedOutput(raw, 'cli -c "show chassis hardware | match Xcvr"'))
            .toBe('Xcvr 32  REV 01  740-085351  QSFP-DD-400G\nXcvr 33  REV 01  740-085351  QSFP-DD-400G')
    })

    it('keeps output when the echo is missing', () => {
        expect(cleanCapturedOutput('Peer: 10.0.0.1 Established\nadmin@r1> ', 'show bgp summary')).toBe('Peer: 10.0.0.1 Established')
    })

    it('returns empty for an echo-and-prompt-only capture', () => {
        expect(cleanCapturedOutput('admin@r1> show version | match foo\nadmin@r1> ', 'show version | match foo')).toBe('')
    })
})

describe('buildBatchAnalysisPrompt', () => {
    const results = [
        { command: 'cli -c "show interfaces descriptions | no-more"', output: 'et-0/0/32 up down uplink-1', status: 'done' as const },
        { command: 'cli -c "show interfaces diagnostics optics et-0/0/32"', output: 'Laser rx power : -40.00 dBm', status: 'done' as const },
        { command: 'cli -c "show log messages | match et-0/0/3[23] | last 30"', output: '', status: 'timeout' as const },
        { command: 'cli -c "show chassis alarms"', output: '', status: 'skipped' as const },
    ]

    it('puts every command that ran into one prompt, skipping skipped ones', () => {
        const prompt = buildBatchAnalysisPrompt(results, { maxCharsPerCommand: 8000, maxTotalChars: 16_000, where: describeRunTarget('qfx-02') })
        expect(prompt).toMatch(/^I ran these 3 commands on qfx-02\./)
        expect(prompt).toContain('### 1. `cli -c "show interfaces descriptions | no-more"`')
        expect(prompt).toContain('Laser rx power : -40.00 dBm')
        expect(prompt).toContain('(still running when captured — output may be incomplete)')
        expect(prompt).toContain('(no output captured)')
        expect(prompt).not.toContain('show chassis alarms')
    })

    it('lists commands not sent to a busy terminal, with the reason', () => {
        const busy = [
            { command: "cli -c 'monitor traffic interface et-0/0/0 count 5'", output: 'NOTE: use -T to see the VRF of the packet', status: 'timeout' as const },
            { command: "cli -c 'show lacp interfaces ae1 | no-more'", output: "Not sent: the terminal is still running cli -c 'monitor traffic interface et-0/0/0 count 5'", status: 'skipped' as const },
        ]
        const prompt = buildBatchAnalysisPrompt(busy, { maxCharsPerCommand: 8000, maxTotalChars: 16_000, where: 'on qfx-01' })
        expect(prompt).toMatch(/^I ran this command on qfx-01\./)
        expect(prompt).toContain("Not run:\n- `cli -c 'show lacp interfaces ae1 | no-more'`: Not sent: the terminal is still running cli -c 'monitor traffic")
    })

    it('trims each command\'s output to share the total budget, keeping the tail', () => {
        const big = [
            { command: 'a', output: `HEAD${'x'.repeat(10_000)}TAIL`, status: 'done' as const },
            { command: 'b', output: `HEAD${'y'.repeat(10_000)}TAIL`, status: 'done' as const },
        ]
        const prompt = buildBatchAnalysisPrompt(big, { maxCharsPerCommand: 8000, maxTotalChars: 6000 })
        expect(prompt.length).toBeLessThan(6000 + 600)
        expect(prompt).not.toContain('HEAD')
        expect(prompt.match(/TAIL/g)).toHaveLength(2)
    })
})

describe('a terminal that does not answer', () => {
    const command = "cli -c 'show log | match \"messages\" | no-more'"

    it('is no response only when nothing at all came back, not even the echo, for 8 s', () => {
        expect(noResponse({ output: '', msSinceLastData: NO_RESPONSE_MS, msSinceStart: NO_RESPONSE_MS, command })).toBe(true)
        expect(noResponse({ output: '  \r\n', msSinceLastData: 9000, msSinceStart: 9000, command })).toBe(true)
        expect(noResponse({ output: '', msSinceLastData: NO_RESPONSE_MS - 1, msSinceStart: NO_RESPONSE_MS - 1, command })).toBe(false)
        // The echo arrived: a slow command, still running, not a dead session.
        expect(noResponse({ output: `${command}\r\n`, msSinceLastData: 20_000, msSinceStart: 20_000, command })).toBe(false)
    })

    it('has nothing to analyse when no command that was sent printed anything', () => {
        expect(batchHasOutput([
            { command, output: '', status: 'no-response' },
            { command: 'cli -c \'show version\'', output: "Not sent: la-fake-01 didn't answer the previous command", status: 'skipped' },
        ])).toBe(false)
        expect(batchHasOutput([
            { command, output: 'Not sent: the terminal is still running x', status: 'skipped' },
        ])).toBe(false)
        expect(batchHasOutput([
            { command, output: 'messages  messages.0.gz', status: 'done' },
            { command: 'x', output: '', status: 'no-response' },
        ])).toBe(true)
    })

    it('marks an unanswered command in the analysis prompt', () => {
        const prompt = buildBatchAnalysisPrompt([
            { command: 'show version', output: 'Junos: 25.2', status: 'done' },
            { command, output: '', status: 'no-response' },
        ], { maxCharsPerCommand: 4000, maxTotalChars: 16_000 })
        expect(prompt).toContain(`\`${command}\` (no response: nothing came back, not even the echo)`)
    })
})

describe('shellRejectedCommand', () => {
    it('recognises the "unknown command" messages of common shells', () => {
        expect(shellRejectedCommand('show arp no-resolve | no-more', 'fish: Unknown command: show')).toBe(true)
        expect(shellRejectedCommand('show arp', "fish: Unknown command: 'show'")).toBe(true)
        expect(shellRejectedCommand('show arp', 'zsh: command not found: show')).toBe(true)
        expect(shellRejectedCommand('show arp', '-bash: show: command not found')).toBe(true)
        expect(shellRejectedCommand('show arp', 'bash: line 1: show: command not found')).toBe(true)
        expect(shellRejectedCommand('show arp', 'sh: 1: show: not found')).toBe(true)
        expect(shellRejectedCommand('show arp', "'show' is not recognized as an internal or external command,")).toBe(true)
        expect(shellRejectedCommand('show arp', "show : The term 'show' is not recognized as the name of a cmdlet, function")).toBe(true)
    })

    it('needs the message to name the command that was sent', () => {
        expect(shellRejectedCommand('show arp', 'zsh: command not found: ping6')).toBe(false)
        expect(shellRejectedCommand('ping 192.0.2.1 count 5', 'fish: Unknown command: show')).toBe(false)
    })

    it('ignores device output that only mentions "not found"', () => {
        expect(shellRejectedCommand('show route 192.0.2.1', 'error: route not found')).toBe(false)
        expect(shellRejectedCommand('show interfaces et-0/0/9', 'error: device et-0/0/9 not found')).toBe(false)
        expect(shellRejectedCommand('show arp', '')).toBe(false)
    })
})

describe('batchRejectedByShell', () => {
    const rejected = (command: string) => ({ command, output: 'fish: Unknown command: show', status: 'done' as const })

    it('is true when every command that was sent was rejected by the shell', () => {
        expect(batchRejectedByShell([rejected('show arp'), rejected('show vlans M3')])).toBe(true)
        expect(batchRejectedByShell([rejected('show arp'), { command: 'show lldp neighbors', output: 'Not sent: busy', status: 'skipped' }])).toBe(true)
    })

    it('is false when any command reached something that answered it', () => {
        expect(batchRejectedByShell([rejected('show arp'), { command: 'show version', output: 'Junos: 23.4R2', status: 'done' }])).toBe(false)
        expect(batchRejectedByShell([{ command: 'show arp', output: 'fish: Unknown command: show', status: 'skipped' }])).toBe(false)
        expect(batchRejectedByShell([])).toBe(false)
    })

    it('marks a rejected command in the analysis prompt', () => {
        const prompt = buildBatchAnalysisPrompt([rejected('show arp'), { command: 'show version', output: 'Junos: 23.4R2', status: 'done' }], { maxCharsPerCommand: 8000, maxTotalChars: 16_000 })
        expect(prompt).toContain('### 1. `show arp` (the shell did not recognise this command: it did not run on a device)')
        expect(prompt).toContain('### 2. `show version`\n')
    })
})

describe('describeRunTarget', () => {
    it('names the terminal the commands were typed into', () => {
        expect(describeRunTarget('root@qfx-01:22')).toBe('on root@qfx-01:22')
        expect(describeRunTarget('  ')).toBe('on the terminal')
    })
})
