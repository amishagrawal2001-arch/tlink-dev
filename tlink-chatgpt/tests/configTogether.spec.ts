import { cardSummary, joinTitles, partlyCommittedStep, sortTogether, togetherTitles, TogetherOutcome } from '../src/utils/configTogether'

const COMMITTED = 'Check it now with read-only commands, then call confirm_config_change to keep it, or rollback_config_change.'

describe('joinTitles', () => {
    it('joins one, two and three names', () => {
        expect(joinTitles([])).toBe('')
        expect(joinTitles(['lab-spine-1'])).toBe('lab-spine-1')
        expect(joinTitles(['lab-spine-1', 'lab-leaf-1'])).toBe('lab-spine-1 and lab-leaf-1')
        expect(joinTitles(['lab-spine-1', 'lab-leaf-1', 'lab-leaf-2'])).toBe('lab-spine-1, lab-leaf-1 and lab-leaf-2')
    })
})

describe('togetherTitles', () => {
    it('puts the called device first, then the others left', () => {
        expect(togetherTitles('lab-leaf-1', ['lab-spine-1', 'lab-leaf-1', 'lab-leaf-2'], () => true))
            .toEqual(['lab-leaf-1', 'lab-spine-1', 'lab-leaf-2'])
    })

    it('is empty when no other device is left (the usual one-device call)', () => {
        expect(togetherTitles('lab-leaf-2', ['lab-leaf-2'], () => true)).toEqual([])
        expect(togetherTitles('lab-leaf-2', [], () => true)).toEqual([])
    })

    it('leaves out devices that cannot take a change now, and repeats', () => {
        const usable = (title: string) => title !== 'lab-leaf-1'
        expect(togetherTitles('lab-spine-1', ['lab-leaf-1', 'lab-leaf-2', 'lab-leaf-2'], usable)).toEqual(['lab-spine-1', 'lab-leaf-2'])
        expect(togetherTitles('lab-spine-1', ['lab-leaf-1'], usable)).toEqual([])
    })
})

describe('sortTogether', () => {
    const titles = ['lab-spine-1', 'lab-leaf-1', 'lab-leaf-2', 'lab-leaf-3', 'lab-leaf-4']
    const outcomes = new Map<string, TogetherOutcome>([
        ['lab-spine-1', { ok: true, message: `Committed on lab-spine-1 with commit confirmed 10: it rolls back by itself at 21:26 unless confirmed. ${COMMITTED}` }],
        ['lab-leaf-1', { ok: true, message: 'No change needed: lab-leaf-1 already has this configuration. Nothing was committed.' }],
        ['lab-leaf-2', { ok: false, message: 'The user declined the change on lab-leaf-2; nothing was committed.', data: { mode: 'declined' } }],
        ['lab-leaf-3', { ok: false, message: 'commit check failed on lab-leaf-3; nothing was committed.' }],
    ])

    it('sorts committed, unchanged, declined and failed (never tried counts as failed)', () => {
        expect(sortTogether(titles, outcomes, COMMITTED)).toEqual({
            committed: ['lab-spine-1'],
            unchanged: ['lab-leaf-1'],
            declined: ['lab-leaf-2'],
            failed: ['lab-leaf-3', 'lab-leaf-4'],
        })
    })
})

describe('partlyCommittedStep', () => {
    it('says nothing when all or none were committed', () => {
        expect(partlyCommittedStep({ committed: ['a', 'b'], unchanged: [], declined: [], failed: [] }, 'plan')).toBe('')
        expect(partlyCommittedStep({ committed: [], unchanged: [], declined: ['a'], failed: ['b'] }, 'plan')).toBe('')
    })

    it('checks and keeps the committed ones, and leaves the cancelled ones alone', () => {
        const step = partlyCommittedStep({ committed: ['lab-spine-1', 'lab-leaf-1'], unchanged: [], declined: ['lab-leaf-2'], failed: [] }, 'plan')
        expect(step).toContain('Committed together on lab-spine-1 and lab-leaf-1; not on lab-leaf-2.')
        expect(step).toContain('The user cancelled lab-leaf-2: don\'t propose it again unless they ask.')
        expect(step).toContain('check_network_health with checks ["bgp", "links"] and targets ["lab-spine-1","lab-leaf-1"]')
    })

    it('checks only BGP after a removal, and names failures without the cancel advice', () => {
        const step = partlyCommittedStep({ committed: ['lab-spine-1'], unchanged: [], declined: [], failed: ['lab-leaf-1'] }, 'removal')
        expect(step).toContain('not on lab-leaf-1.')
        expect(step).not.toContain('cancelled')
        expect(step).toContain('checks ["bgp"] and targets ["lab-spine-1"]')
    })
})

describe('cardSummary', () => {
    const titles = ['switch-1', 'switch-2', 'switch-10', 'switch-3.example.net'], fallback = 'Underlay links and BGP (from the plan)'
    const card = (summary: unknown, title: string) => cardSummary(summary, { title, titles }, fallback)

    it('keeps what the model wrote about this device, or about no device', () => {
        expect(card('Configure BGP for switch-1 (AS 65101).', 'switch-1')).toBe('Configure BGP for switch-1 (AS 65101).')
        expect(card(' eBGP underlay ', 'switch-2')).toBe('eBGP underlay')
        expect(card('Links between switch-1 and switch-2', 'switch-2')).toBe('Links between switch-1 and switch-2')
        expect(card('Configure switch-3', 'switch-3.example.net')).toBe('Configure switch-3')
    })

    it('does not put a summary about another device on the card', () => {
        expect(card('Configure BGP for switch-1 (AS 65101).', 'switch-2')).toBe(fallback)
        expect(card('Configure BGP for switch-10', 'switch-1')).toBe(fallback)
        expect(card('Configure BGP for SWITCH-3.', 'switch-1')).toBe(fallback)
    })

    it('has a text of its own without a summary', () => {
        expect(card(undefined, 'switch-1')).toBe(fallback)
        expect(card('  ', 'switch-1')).toBe(fallback)
    })
})
