import { matchTerminalTarget, TerminalCandidate } from '../src/utils/terminalTargetMatch'

const tab = (id: string, title: string, host = ''): TerminalCandidate => ({ id, fields: [title, title, host, `profile-${id}`] })

describe('matchTerminalTarget', () => {
    const targets = [
        tab('t1', 'core-r10', '10.0.0.10'),
        tab('t2', 'core-r1', '10.0.0.1'),
        tab('t3', 'la-q5230-03 (ssh)', 'la-q5230-03.lab'),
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
        expect(matchTerminalTarget('la-q5230-03', targets)).toEqual({ kind: 'match', id: 't3' })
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
