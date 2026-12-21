import {
    checkConfigLines,
    clampConfirmMinutes,
    cliCommand,
    commitCheckResult,
    commitComment,
    commitConfirmedResult,
    commitResult,
    configStepCommands,
    diffStats,
    extractCompare,
    junosPromptKind,
    loadErrors,
    loadSection,
    sessionError,
    stageCommands,
    stagePath,
} from '../src/utils/junosConfig'

const DIFF = [
    '[edit interfaces et-0/0/24:0 unit 0]',
    '-    family ethernet-switching {',
    '-        vlan {',
    '-            members v100;',
    '-        }',
    '-    }',
    '+    family inet {',
    '+        address 192.0.2.1/31;',
    '+    }',
].join('\n')

describe('checkConfigLines', () => {
    it('takes an array or one string, dropping blanks and comments', () => {
        expect(checkConfigLines(['set system host-name qfx-01', '', '# why'])).toEqual({ ok: true, lines: ['set system host-name qfx-01'] })
        expect(checkConfigLines('delete vlans v100\n  set vlans v200 vlan-id 200  \n')).toEqual({ ok: true, lines: ['delete vlans v100', 'set vlans v200 vlan-id 200'] })
    })

    it('keeps one of each line: the same delete sent twice is listed once', () => {
        expect(checkConfigLines("['delete protocols bgp group UNDERLAY', 'delete protocols bgp group UNDERLAY', 'delete policy-options policy-statement UNDERLAY-EXPORT']")).toEqual({
            ok: true,
            lines: ['delete protocols bgp group UNDERLAY', 'delete policy-options policy-statement UNDERLAY-EXPORT'],
        })
    })

    it('takes a list written as text, and leaves other text alone', () => {
        const want = { ok: true, lines: ['delete vlans v100', 'set vlans v200 vlan-id 200'] }
        expect(checkConfigLines('["delete vlans v100", "set vlans v200 vlan-id 200"]')).toEqual(want)
        expect(checkConfigLines(["['delete vlans v100', 'set vlans v200 vlan-id 200']"])).toEqual(want)
        // Not a list: checked as a line, and refused.
        expect(checkConfigLines(['["delete vlans v100", "set vlans']).ok).toBe(false)
        expect(checkConfigLines([42, 'set vlans v200 vlan-id 200'])).toEqual({ ok: true, lines: ['set vlans v200 vlan-id 200'] })
    })

    it('refuses anything that is not a configuration statement', () => {
        for (const line of ['commit', 'configure private', 'run show version', 'load override /var/tmp/x', 'rollback 1', 'request system reboot', 'show | compare']) {
            const result = checkConfigLines([line])
            expect(result.ok).toBe(false)
        }
    })

    it('refuses deleting a whole top-level section', () => {
        const result = checkConfigLines(['delete interfaces'])
        expect(result).toEqual({ ok: false, error: expect.stringMatching(/Too broad/) })
        expect(checkConfigLines(['delete interfaces et-0/0/24:0 unit 0 family ethernet-switching']).ok).toBe(true)
    })

    it('refuses control characters, "!", interactive passwords and empty input', () => {
        expect(checkConfigLines(['set system host-name a\u0003b']).ok).toBe(false)
        expect(checkConfigLines(['set interfaces et-0/0/1 description "up!"']).ok).toBe(false)
        expect(checkConfigLines(['set system root-authentication plain-text-password']).ok).toBe(false)
        expect(checkConfigLines([]).ok).toBe(false)
        expect(checkConfigLines(undefined).ok).toBe(false)
    })

    it('caps the number of lines', () => {
        const many = Array.from({ length: 201 }, (_, i) => `set vlans v${i} vlan-id ${i + 1}`)
        expect(checkConfigLines(many).ok).toBe(false)
        expect(checkConfigLines(many.slice(0, 200)).ok).toBe(true)
    })
})

describe('commitComment', () => {
    it('keeps plain characters, prefixes and caps it', () => {
        expect(commitComment('IP on et-0/0/24:0; drop "v100"')).toBe('nexterm-ai: IP on et-0/0/24:0 drop v100')
        expect(commitComment('', 'confirmed')).toBe('nexterm-ai: change (confirmed)')
        expect(commitComment('x'.repeat(100)).length).toBeLessThanOrEqual(70)
        expect(commitComment('it\'s $(reboot) `x`')).not.toMatch(/['$`]/)
    })
})

describe('clampConfirmMinutes', () => {
    it('defaults to 10 and stays within 1 to 60', () => {
        expect(clampConfirmMinutes(undefined)).toBe(10)
        expect(clampConfirmMinutes('abc')).toBe(10)
        expect(clampConfirmMinutes(0)).toBe(10)
        expect(clampConfirmMinutes(3)).toBe(3)
        expect(clampConfirmMinutes(600)).toBe(60)
    })
})

describe('stageCommands', () => {
    it('writes the lines with printf, single-quoting each one', () => {
        const path = stagePath('abc123')
        expect(path).toBe('/var/tmp/nexterm-ai-abc123.set')
        expect(stageCommands(path, ['set interfaces et-0/0/1 description "it\'s up"', 'delete vlans v100'])).toEqual([
            `printf '%s\\n' 'set interfaces et-0/0/1 description "it'\\''s up"' 'delete vlans v100' > ${path}`,
        ])
    })

    it('splits a long change into appends', () => {
        const lines = Array.from({ length: 120 }, (_, i) => `set interfaces et-0/0/${i} description "port ${i} to the access layer"`)
        const commands = stageCommands('/var/tmp/x.set', lines)
        expect(commands.length).toBeGreaterThan(1)
        expect(commands[0]).toMatch(/ > \/var\/tmp\/x\.set$/)
        expect(commands.slice(1).every(command => command.endsWith(' >> /var/tmp/x.set'))).toBe(true)
        expect(commands.every(command => command.length < 2700)).toBe(true)
        const written = commands.join(' ').match(/'set [^']*'/g)
        expect(written).toHaveLength(120)
    })
})

describe('configStepCommands and cliCommand', () => {
    it('opens an exclusive session that loads the lines once and stays open for the approval', () => {
        expect(configStepCommands('open', { path: '/var/tmp/x.set' })).toEqual(['configure exclusive', 'load set /var/tmp/x.set', 'show | compare | no-more', 'commit check'])
        expect(configStepCommands('open', { lines: ['set a b', 'delete c d'] })).toEqual(['configure exclusive', 'set a b', 'delete c d', 'show | compare | no-more', 'commit check'])
    })

    it('never uses a private session: Junos refuses commit confirmed there', () => {
        for (const step of ['open', 'commit', 'discard', 'confirm', 'rollback'] as const) {
            expect(configStepCommands(step, { path: '/var/tmp/x.set', minutes: 5 }).some(command => /private/.test(command))).toBe(false)
        }
    })

    it('commits the open session with commit confirmed, or throws it away', () => {
        expect(configStepCommands('commit', { path: '/var/tmp/x.set', minutes: 5, comment: 'tlink-ai: x' })).toEqual(['commit confirmed 5 comment "tlink-ai: x"', 'exit'])
        expect(configStepCommands('discard', {})).toEqual(['rollback 0', 'exit'])
    })

    it('confirms or rolls back in a new exclusive session', () => {
        expect(configStepCommands('confirm', { comment: 'c' })).toEqual(['configure exclusive', 'commit comment "c"', 'exit'])
        expect(configStepCommands('rollback', { comment: 'r' })).toEqual(['configure exclusive', 'rollback 1', 'show | compare | no-more', 'commit comment "r"', 'exit'])
    })

    it('joins a step into one cli -c for a shell prompt', () => {
        expect(cliCommand(['configure exclusive', 'commit comment "c"', 'exit'])).toBe('cli -c \'configure exclusive; commit comment "c"; exit\'')
    })
})

describe('reading Junos output', () => {
    it('notices when the session could not open', () => {
        const out = 'error: shared configuration database modified\nUsers currently editing the configuration:\n  admin terminal pts/1 (pid 4242) on since 2026-12-15 02:00:00 PST\n      [edit]\n'
        expect(sessionError(out)).toMatch(/^error: shared configuration database modified/)
        const locked = 'error: configuration database locked by:\n  admin terminal pts/1 (pid 4242) on since 2026-12-15 02:00:00 PST\n      exclusive [edit]\n'
        expect(sessionError(locked)).toBe('error: configuration database locked by: admin terminal pts/1 (pid 4242) on since 2026-12-15 02:00:00 PST')
        expect(sessionError('error: configuration database modified\n')).toBe('error: configuration database modified')
        // A failed commit is not a session that didn't open.
        expect(sessionError('error: commit confirmed not supported for private configuration\n')).toBeUndefined()
        expect(sessionError('warning: uncommitted changes will be discarded on exit\nEntering configuration mode\n')).toBeUndefined()
    })

    it('finds load errors with the statement they came from', () => {
        const out = [
            'load complete (1 errors)',
            '/var/tmp/x.set:2:(37) syntax error: famly',
            '  [edit interfaces et-0/0/24:0 unit 0]',
            '    \'famly inet\'',
            '      syntax error',
        ].join('\n')
        const errors = loadErrors(out)
        expect(errors[0]).toMatch(/syntax error: famly/)
        expect(errors.length).toBeGreaterThan(0)
        expect(loadErrors('Entering configuration mode\nload complete\n')).toEqual([])
        expect(loadErrors('warning: statement not found\n')).toEqual([])
    })

    it('takes load errors only from what load set printed, not from commit check', () => {
        const out = ['Entering configuration mode', 'load complete', '[edit interfaces et-0/0/1 unit 0]', '  \'family\'', '    family ethernet-switching and family inet can not be configured on the same unit', 'error: configuration check-out failed'].join('\n')
        expect(loadErrors(loadSection(out))).toEqual([])
        expect(loadSection('a\nb')).toBe('a\nb')
    })

    it('pulls the diff out of a cli -c session', () => {
        const out = ['warning: uncommitted changes will be discarded on exit', 'Entering configuration mode', 'load complete', DIFF, 'configuration check succeeds', 'load complete', 'Exiting configuration mode'].join('\n')
        expect(extractCompare(out)).toBe(DIFF)
        expect(diffStats(DIFF)).toEqual({ added: 3, removed: 5 })
    })

    it('pulls the diff out of typed CLI output, without the prompt context', () => {
        const out = [DIFF, '', '[edit]', 'root@qfx-01# '].join('\n')
        expect(extractCompare(out)).toBe(DIFF)
        const withContext = ['[edit]', DIFF, '', '[edit]'].join('\n')
        expect(extractCompare(withContext)).toBe(DIFF)
        expect(extractCompare('load complete\nconfiguration check succeeds\n')).toBe('')
    })

    it('reads commit check results', () => {
        expect(commitCheckResult('configuration check succeeds\n')).toEqual({ ok: true, messages: '' })
        const failed = [
            DIFF,
            '[edit interfaces et-0/0/24:0 unit 0]',
            '  \'family\'',
            '    family ethernet-switching and family inet can not be configured on the same unit',
            'error: configuration check-out failed',
        ].join('\n')
        const result = commitCheckResult(failed)
        expect(result.ok).toBe(false)
        expect(result.messages).toMatch(/^\[edit interfaces et-0\/0\/24:0 unit 0\]\n {2}'family'/)
        expect(result.messages).toMatch(/error: configuration check-out failed$/)
    })

    it('reads commit confirmed and commit results', () => {
        const confirmed = 'configuration check succeeds\ncommit confirmed will be automatically rolled back in 5 minutes unless confirmed\ncommit complete\n\n# commit confirmed will be rolled back in 5 minutes\nExiting configuration mode\n'
        expect(commitConfirmedResult(confirmed)).toEqual({ ok: true, minutes: 5 })
        expect(commitConfirmedResult('error: configuration check-out failed\n').ok).toBe(false)
        expect(commitResult('commit complete\nExiting configuration mode\n')).toEqual({ ok: true })
        expect(commitResult('error: commit failed: (statements constraint check failed)\n')).toEqual({ ok: false, messages: 'error: commit failed: (statements constraint check failed)' })
    })

    it('reads commits on a device with two Routing Engines (commit synchronize)', () => {
        const confirmed = [
            '{master:0}[edit]', 'admin@qfx-01# commit confirmed 5 comment "tlink-ai: test"',
            're0: ', 'configuration check succeeds',
            're1: ', 'commit confirmed will be automatically rolled back in 5 minutes unless confirmed', 'commit complete',
            're0: ', 'commit confirmed will be automatically rolled back in 5 minutes unless confirmed', 'commit complete',
            '', '# commit confirmed will be rolled back in 5 minutes', '{master:0}[edit]', 'admin@qfx-01# ',
        ].join('\n')
        expect(commitConfirmedResult(confirmed)).toEqual({ ok: true, minutes: 5 })
        const failed = ['re0: ', 'configuration check succeeds', 're1: ', 'error: remote lock-configuration failed on re1', 'error: commit failed'].join('\n')
        expect(commitConfirmedResult(failed).ok).toBe(false)
        expect(commitResult(failed).ok).toBe(false)
        const diff = ['{master:0}[edit]', 'admin@qfx-01# show | compare | no-more', '[edit interfaces et-0/0/1 unit 0]', '+    family inet address 192.0.2.5/31;', '', '{master:0}[edit]', 'admin@qfx-01# '].join('\n')
        expect(extractCompare(diff)).toBe('[edit interfaces et-0/0/1 unit 0]\n+    family inet address 192.0.2.5/31;')
    })

    it('tells shell, CLI and configuration-mode prompts apart', () => {
        expect(junosPromptKind('[vrf:none] root@qfx-01:~#', true)).toBe('shell')
        expect(junosPromptKind('admin@qfx-01>', false)).toBe('cli')
        expect(junosPromptKind('{master:0}admin@qfx-01>', false)).toBe('cli')
        expect(junosPromptKind('admin@qfx-01#', false)).toBe('config')
        expect(junosPromptKind('Password:', false)).toBe('unknown')
    })
})
