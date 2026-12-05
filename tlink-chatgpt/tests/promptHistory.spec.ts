import { stepPromptHistory } from '../src/utils/promptHistory'

/** Replays ↑/↓ presses over history [a, b, c] with draft "x"; returns the text shown after each. */
function walk (keys: ('up' | 'down')[]): string[] {
    const history = ['a', 'b', 'c']
    const draft = 'x'
    let cursor = -1
    let shown = draft
    return keys.map(key => {
        const step = stepPromptHistory(history.length, cursor, key === 'up' ? -1 : 1)
        cursor = step.cursor
        shown = cursor === -1 ? (step.restoreDraft ? draft : shown) : history[cursor]
        return shown
    })
}

describe('stepPromptHistory', () => {
    it('walks older with ↑ and stays on the oldest entry', () => {
        expect(walk(['up', 'up', 'up', 'up'])).toEqual(['c', 'b', 'a', 'a'])
    })

    it('↓ from the newest entry returns to the draft (was stuck on the newest)', () => {
        expect(walk(['up', 'down'])).toEqual(['c', 'x'])
    })

    it('↑ past the oldest no longer jumps back to the draft', () => {
        expect(walk(['up', 'up', 'up', 'up', 'down'])).toEqual(['c', 'b', 'a', 'a', 'b'])
    })

    it('↓ while editing the draft does nothing', () => {
        expect(walk(['down'])).toEqual(['x'])
    })

    it('handles an empty history', () => {
        expect(stepPromptHistory(0, -1, -1)).toEqual({ cursor: -1, restoreDraft: false })
    })
})
