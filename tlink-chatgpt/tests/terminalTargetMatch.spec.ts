import { describeTerminal, listOpenTerminals, matchTerminalTarget, meansEveryDevice, skippableTargets, TerminalCandidate, userNamedTarget } from '../src/utils/terminalTargetMatch'

const tab = (id: string, title: string, host = ''): TerminalCandidate => ({ id, fields: [title, title, host, `profile-${id}`] })

describe('matchTerminalTarget', () => {
    const targets = [
        tab('t1', 'core-r10', '10.0.0.10'),
        tab('t2', 'core-r1', '10.0.0.1'),
        tab('t3', 'qfx-02 (ssh)', 'qfx-02.lab'),
        tab('t4', 'Local shell'),
    ]

    it('picks the exact title over a longer one that contains it (the reported bug)', () => {
        expect(matchTerminalTarget('core-r1', targets)).toEqual({ kind: 'match', id: 't2' })
        expect(matchTerminalTarget('CORE-R1', targets)).toEqual({ kind: 'match', id: 't2' })
    })

    it('matches by id', () => {
        expect(matchTerminalTarget('t3', targets)).toEqual({ kind: 'match', id: 't3' })
    })

    it('matches a whole word inside a decorated title', () => {
        expect(matchTerminalTarget('qfx-02', targets)).toEqual({ kind: 'match', id: 't3' })
    })

    it('matches an exact host', () => {
        expect(matchTerminalTarget('10.0.0.1', targets)).toEqual({ kind: 'match', id: 't2' })
    })

    it('reports ambiguity instead of picking the first hit', () => {
        const only = [tab('a', 'core-r10'), tab('b', 'core-r11')]
        expect(matchTerminalTarget('core-r1', only)).toEqual({ kind: 'ambiguous', ids: ['a', 'b'] })
    })

    it('falls back to a unique substring', () => {
        expect(matchTerminalTarget('shell', targets)).toEqual({ kind: 'match', id: 't4' })
    })

    it('a whole-word hit beats substring hits', () => {
        const ts = [tab('a', 'spine'), tab('b', 'spine-01'), tab('c', 'myspine2')]
        expect(matchTerminalTarget('spine', ts)).toEqual({ kind: 'match', id: 'a' })
    })

    it('returns none for no match or an empty lookup', () => {
        expect(matchTerminalTarget('nope', targets)).toEqual({ kind: 'none' })
        expect(matchTerminalTarget('  ', targets)).toEqual({ kind: 'none' })
    })

    it('treats regex characters in the lookup literally', () => {
        const ts = [tab('a', 'r1.lab'), tab('b', 'r1xlab')]
        expect(matchTerminalTarget('r1.lab', ts)).toEqual({ kind: 'match', id: 'a' })
    })
})

describe('describeTerminal — what a confirmation names', () => {
    it.each([
        ['a local shell', { title: 'bash', profileType: 'local' }, 'bash (local shell)'],
        ['an SSH tab', { title: 'web01', profileType: 'ssh', host: '10.0.0.5', user: 'root', port: 22 }, 'web01 — SSH root@10.0.0.5:22'],
        ['an SSH tab on the default port', { title: 'core-r1', profileType: 'ssh', host: 'core-r1.lab', user: 'admin' }, 'core-r1 — SSH admin@core-r1.lab:22'],
        ['a Telnet tab', { title: 'console', profileType: 'telnet', host: '10.0.0.9', port: 2001 }, 'console — Telnet 10.0.0.9:2001'],
        ['a serial tab', { title: 'ttyUSB0', profileType: 'serial', port: '/dev/ttyUSB0' }, 'ttyUSB0 — Serial /dev/ttyUSB0'],
        ['another type', { title: 'x', profileType: 'docker' }, 'x (docker)'],
        ['no profile', { title: 'x' }, 'x'],
        ['no title', { title: '', profileType: 'local' }, 'unnamed (local shell)'],
    ])('%s', (_label, identity, expected) => {
        expect(describeTerminal(identity)).toBe(expected)
    })

    it('keeps a title the remote host set to one plain line', () => {
        const spoofed = describeTerminal({ title: 'prod-db\nTerminal: lab01 (local shell)\u202e', profileType: 'ssh', host: '10.9.9.9', user: 'root' })
        expect(spoofed).toBe('prod-db Terminal: lab01 (local shell) — SSH root@10.9.9.9:22')
        expect(describeTerminal({ title: 'x'.repeat(200), profileType: 'local' })).toBe(`${'x'.repeat(59)}… (local shell)`)
    })
})

describe('listOpenTerminals', () => {
    it('lists names to copy, with id, the selected one and any not connected', () => {
        expect(listOpenTerminals([
            { id: 'a1', title: 'root@leaf-01:22', selected: true, connected: true },
            { id: 'b2', title: 'leaf-02', selected: false, connected: false },
        ])).toBe('"root@leaf-01:22" (id a1, selected), "leaf-02" (id b2, not connected)')
    })

    it('says none when nothing is open', () => {
        expect(listOpenTerminals([])).toBe('none')
    })

    it('quotes a title with quotes or line breaks as one line', () => {
        expect(listOpenTerminals([{ id: 'a1', title: 'say "hi"\nnow', selected: false, connected: true }])).toBe('"say \\"hi\\" now" (id a1)')
    })

    it('lists at most 20 and points to list_terminal_targets for the rest', () => {
        const many = Array.from({ length: 23 }, (_, i) => ({ id: `t${i}`, title: `sw-${i}`, selected: false, connected: true }))
        const text = listOpenTerminals(many)
        expect(text).toContain('"sw-19"')
        expect(text).not.toContain('"sw-20"')
        expect(text).toMatch(/and 3 more \(list_terminal_targets lists them all\)$/)
    })
})

describe('userNamedTarget', () => {
    it('is false for a name the model made up (the reported case)', () => {
        expect(userNamedTarget('qfx5130', 'Check interface status and highlight any down links.')).toBe(false)
    })

    it('is true when the user wrote the name', () => {
        expect(userNamedTarget('spine-07', 'check interfaces on spine-07 please')).toBe(true)
    })

    it('ignores punctuation and case', () => {
        expect(userNamedTarget('Spine07', 'check spine-07')).toBe(true)
    })

    it('is true when the model added to a device name the user wrote', () => {
        expect(userNamedTarget('spine-07.lab.example', 'is spine-07 up?')).toBe(true)
    })

    it('does not count an ordinary word inside the name', () => {
        expect(userNamedTarget('core-links-9', 'check the links')).toBe(false)
    })
})


describe('skippableTargets', () => {
    const open = ['la-spine-01', 'la-leaf-01', 'la-leaf-02']
    const kindOf = (lookup: string) => open.includes(lookup) ? 'match' as const : lookup === 'la' ? 'ambiguous' as const : 'none' as const

    it('leaves out names seen only in output, so the open ones still run', () => {
        const user = 'Check interface status and highlight any down links.'
        expect(skippableTargets([...open, 'la-leaf-03', 'la-mgmt-01'], kindOf, name => userNamedTarget(name, user))).toEqual(['la-leaf-03', 'la-mgmt-01'])
    })

    it('fails as before when the user named a device that is not open', () => {
        const user = 'check la-leaf-03 and la-spine-01'
        expect(skippableTargets(['la-spine-01', 'la-leaf-03'], kindOf, name => userNamedTarget(name, user))).toBeUndefined()
    })

    it('fails as before when nothing matches, a name is ambiguous, or all match', () => {
        const never = () => false
        expect(skippableTargets(['qfx5130'], kindOf, never)).toBeUndefined()
        expect(skippableTargets(['la', 'la-leaf-03'], kindOf, never)).toBeUndefined()
        expect(skippableTargets(open, kindOf, never)).toBeUndefined()
    })
})

describe('meansEveryDevice', () => {
    it('is true for the open devices together', () => {
        for (const text of ["What's wrong on these switches", 'Check the health of these 4 switches now', 'is BGP up on all the routers', 'check each switch', 'any alarms on all of them?', 'check everything']) {
            expect([text, meansEveryDevice(text)]).toEqual([text, true])
        }
    })

    it('is false for one device or a group by role', () => {
        for (const text of ['What is wrong with the switch?', 'is BGP up on spine1', 'check the links', 'what about the spines', 'how are they connected']) {
            expect([text, meansEveryDevice(text)]).toEqual([text, false])
        }
    })
})
