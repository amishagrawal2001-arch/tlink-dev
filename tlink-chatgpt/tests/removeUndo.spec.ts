import { removeItems, restoreItems } from '../src/utils/removeUndo'

const msg = (id: string) => ({ id })

describe('removeItems', () => {
    it('keeps the rest in order and records where each removed item was', () => {
        const [a, b, c, d] = ['a', 'b', 'c', 'd'].map(msg)
        const { kept, removed } = removeItems([a, b, c, d], [d, b])
        expect(kept).toEqual([a, c])
        expect(removed).toEqual([{ item: b, index: 1 }, { item: d, index: 3 }])
    })

    it('ignores items that are not in the list', () => {
        const [a, b] = ['a', 'b'].map(msg)
        expect(removeItems([a], [b])).toEqual({ kept: [a], removed: [] })
    })
})

describe('restoreItems', () => {
    it('puts one deleted message back where it was', () => {
        const [a, b, c] = ['a', 'b', 'c'].map(msg)
        const { kept, removed } = removeItems([a, b, c], [b])
        expect(restoreItems(kept, removed)).toEqual([a, b, c])
    })

    it('puts a whole cleared conversation back', () => {
        const all = ['a', 'b', 'c', 'd'].map(msg)
        const { kept, removed } = removeItems(all, all)
        expect(kept).toEqual([])
        expect(restoreItems(kept, removed)).toEqual(all)
    })

    it('keeps messages sent since after the restored ones', () => {
        const [a, b, c, q, r] = ['a', 'b', 'c', 'q', 'r'].map(msg)
        const { kept, removed } = removeItems([a, b, c], [c])
        expect(restoreItems([...kept, q, r], removed)).toEqual([a, b, c, q, r])
        const cleared = removeItems([a, b, c], [a, b, c])
        expect(restoreItems([q, r], cleared.removed)).toEqual([a, b, c, q, r])
    })

    it('restores several removed items in their old order', () => {
        const items = ['a', 'b', 'c', 'd', 'e'].map(msg)
        const { kept, removed } = removeItems(items, [items[4], items[0], items[2]])
        expect(restoreItems(kept, [...removed].reverse())).toEqual(items)
    })

    it('does not add a message twice when the list already has it by key', () => {
        const [a, b, c] = ['a', 'b', 'c'].map(msg)
        const { removed } = removeItems([a, b, c], [b])
        const savedBack = [a, msg('b'), c]
        expect(restoreItems(savedBack, removed, item => item.id)).toEqual(savedBack)
    })

    it('clamps a position past the end of a shorter list', () => {
        const [a, b, c] = ['a', 'b', 'c'].map(msg)
        const { removed } = removeItems([a, b, c], [c])
        expect(restoreItems([a], removed)).toEqual([a, c])
    })
})
