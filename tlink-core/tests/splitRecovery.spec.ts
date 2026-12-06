import { splitTokenHasTabs } from '../src/splitRecovery'

const split = (...children: unknown[]) => ({ type: 'app:split-tab', ratios: children.map(() => 1), orientation: 'h', children })
const ssh = { type: 'app:ssh-tab', profile: { id: 'p1', type: 'ssh' } }

describe('splitTokenHasTabs', () => {
    it('is false for a split with no tabs, at any depth', () => {
        // What a split holding only an AI Chat tab used to save.
        expect(splitTokenHasTabs(split())).toBe(false)
        expect(splitTokenHasTabs(split(split(), split(split())))).toBe(false)
        expect(splitTokenHasTabs({ type: 'app:split-tab' })).toBe(false)
        expect(splitTokenHasTabs(split(null, undefined))).toBe(false)
    })

    it('is true when a tab sits anywhere inside', () => {
        expect(splitTokenHasTabs(split(ssh))).toBe(true)
        expect(splitTokenHasTabs(split(split(), split(split(ssh))))).toBe(true)
    })

    it('treats any other token as a tab, and nothing as no tab', () => {
        expect(splitTokenHasTabs(ssh)).toBe(true)
        expect(splitTokenHasTabs(null)).toBe(false)
        expect(splitTokenHasTabs(undefined)).toBe(false)
    })
})
