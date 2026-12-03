import { buildBatchAnalysisPrompt, cleanCapturedOutput, commandFinished } from '../src/utils/runAll'

const WAIT = { idleMs: 2500, promptSettleMs: 400, maxMs: 30_000 }

describe('commandFinished', () => {
    it('waits while nothing has arrived', () => {
        expect(commandFinished({ output: '', msSinceLastData: 5000, msSinceStart: 5000 }, WAIT)).toBe(false)
    })

    it('finishes soon after the output ends at a prompt', () => {
        const output = 'cli -c "show chassis hardware | match Xcvr"\nXcvr 32  REV 01  740-085351\n[vrf:none] root@la-q5130-05:~# '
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

    it('gives up at the max wait', () => {
        expect(commandFinished({ output: '', msSinceLastData: 30_000, msSinceStart: 30_000 }, WAIT)).toBe(true)
    })
})

describe('cleanCapturedOutput', () => {
    it('drops the echoed command and the trailing prompt', () => {
        const raw = '\r\n[vrf:none] root@la-q5130-05:~# cli -c "show chassis hardware | match Xcvr"\r\nXcvr 32  REV 01  740-085351  QSFP-DD-400G\r\nXcvr 33  REV 01  740-085351  QSFP-DD-400G\r\n\r\n[vrf:none] root@la-q5130-05:~# '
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
        const prompt = buildBatchAnalysisPrompt(results, { maxCharsPerCommand: 8000, maxTotalChars: 16_000, device: 'la-q5130-05' })
        expect(prompt).toMatch(/^I ran these 3 commands on la-q5130-05\./)
        expect(prompt).toContain('### 1. `cli -c "show interfaces descriptions | no-more"`')
        expect(prompt).toContain('Laser rx power : -40.00 dBm')
        expect(prompt).toContain('(still running when captured — output may be incomplete)')
        expect(prompt).toContain('(no output captured)')
        expect(prompt).not.toContain('show chassis alarms')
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
