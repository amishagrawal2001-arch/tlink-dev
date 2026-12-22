import { keptPlansFor, parseKeptPlans, withKeptPlanEntry } from '../src/utils/keptPlanStore'

const spine = { deviceKey: 'host:10.0.0.1', terminal: 'lab-spine-1', lines: ['delete protocols bgp group UNDERLAY', 'delete policy-options policy-statement UNDERLAY-EXPORT'], keptAt: 1 }
const leaf = { deviceKey: 'general', terminal: 'lab-leaf-1', lines: ['delete protocols bgp group UNDERLAY'], keptAt: 2 }

describe('parseKeptPlans', () => {
    it('keeps whole entries with delete lines only', () => {
        expect(parseKeptPlans([spine, leaf])).toEqual([spine, leaf])
        expect(parseKeptPlans([
            { ...spine, lines: ['set protocols bgp group X type external', ' delete protocols bgp group X '] },
            { ...spine, deviceKey: '' },
            { ...spine, lines: 'delete protocols bgp' },
            { ...spine, keptAt: 'now' },
            { ...spine, lines: ['set system host-name x'] },
            null,
            'delete protocols bgp',
        ])).toEqual([{ ...spine, lines: ['delete protocols bgp group X'] }])
        expect(parseKeptPlans({ entries: [spine] })).toEqual([])
    })
})

describe('withKeptPlanEntry', () => {
    it('puts an entry in place of what was saved for its device', () => {
        const left = { ...spine, terminal: 'renamed', lines: ['delete policy-options policy-statement UNDERLAY-EXPORT'], keptAt: 3 }
        expect(withKeptPlanEntry([spine, leaf], left)).toEqual([leaf, left])
    })

    it('removes the device once nothing is left on it', () => {
        expect(withKeptPlanEntry([spine, leaf], { ...spine, lines: [], keptAt: 3 })).toEqual([leaf])
        expect(withKeptPlanEntry([spine, leaf], { ...leaf, lines: [], keptAt: 3 })).toEqual([spine])
    })

    it('tells terminals without a host or profile apart by title', () => {
        const other = { ...leaf, terminal: 'lab-leaf-2' }
        expect(withKeptPlanEntry([leaf], other)).toEqual([leaf, other])
    })

    it('starts a file that held something else afresh', () => {
        expect(withKeptPlanEntry('not a list', leaf)).toEqual([leaf])
    })
})

describe('keptPlansFor', () => {
    it('finds each device by host, a terminal without one by title', () => {
        const kept = keptPlansFor([spine, leaf], [
            { title: 'spine (ssh)', deviceKey: 'host:10.0.0.1' },
            { title: 'lab-leaf-1', deviceKey: 'general' },
        ])
        expect([...kept]).toEqual([['spine (ssh)', spine.lines], ['lab-leaf-1', leaf.lines]])
    })

    it('leaves out devices with no terminal open', () => {
        expect([...keptPlansFor([spine, leaf], [{ title: 'lab-leaf-1', deviceKey: 'host:10.0.0.9' }])]).toEqual([])
        expect([...keptPlansFor([], [{ title: 'lab-leaf-1', deviceKey: 'general' }])]).toEqual([])
    })
})
