import { fixDoubleBoundSplitKeys } from '../src/splitHotkeys'

describe('fixDoubleBoundSplitKeys', () => {
    it('splits right with ⌘-D and down with ⌘-Shift-D after the old macOS defaults', () => {
        // As a saved config held them (2026-12-16).
        const hotkeys = { 'split-right': ['⌘-D', '⌘-Shift-D'], 'split-bottom': ['⌘-D'], 'split-left': [] }
        expect(fixDoubleBoundSplitKeys(hotkeys)).toBe(true)
        expect(hotkeys).toEqual({ 'split-right': ['⌘-D'], 'split-bottom': ['⌘-Shift-D'], 'split-left': [] })
    })

    it('does the same for Linux and Windows, in any order and case', () => {
        const hotkeys = { 'split-right': ['ctrl-shift-s', 'Ctrl-Shift-D'], 'split-bottom': ['Ctrl-Shift-D'] }
        expect(fixDoubleBoundSplitKeys(hotkeys)).toBe(true)
        expect(hotkeys).toEqual({ 'split-right': ['Ctrl-Shift-D'], 'split-bottom': ['Ctrl-Shift-S'] })
    })

    it('leaves keys the user changed alone', () => {
        for (const hotkeys of [
            { 'split-right': ['⌘-D'], 'split-bottom': ['⌘-Shift-D'] },
            { 'split-right': ['⌘-D', '⌘-Shift-D'], 'split-bottom': ['⌘-⌥-D'] },
            { 'split-right': ['⌘-D', '⌘-Shift-D', '⌘-\\'], 'split-bottom': ['⌘-D'] },
            { 'split-right': ['⌘-D', '⌘-Shift-D'] },
            { 'split-bottom': ['⌘-D'] },
        ]) {
            const before = JSON.stringify(hotkeys)
            expect(fixDoubleBoundSplitKeys(hotkeys)).toBe(false)
            expect(JSON.stringify(hotkeys)).toBe(before)
        }
    })

    it('copes with a config without hotkeys', () => {
        expect(fixDoubleBoundSplitKeys(undefined)).toBe(false)
        expect(fixDoubleBoundSplitKeys(null)).toBe(false)
        expect(fixDoubleBoundSplitKeys({ 'split-right': 'oops', 'split-bottom': ['⌘-D'] })).toBe(false)
    })
})
