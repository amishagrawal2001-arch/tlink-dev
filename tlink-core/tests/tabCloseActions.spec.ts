import { readFileSync } from 'fs'
import * as path from 'path'
import { tabCloseActions } from '../src/tabCloseActions'

describe('tabCloseActions', () => {
    it('offers only the items that would close something', () => {
        expect(tabCloseActions(0, 1)).toEqual([])
        expect(tabCloseActions(0, 3)).toEqual(['others', 'right'])
        expect(tabCloseActions(1, 3)).toEqual(['others', 'right', 'left'])
        expect(tabCloseActions(2, 3)).toEqual(['others', 'left'])
    })

    it('offers nothing for a tab that is not in the tab bar', () => {
        // indexOf -1 used to make "Close tabs to the right" close every tab.
        expect(tabCloseActions(-1, 3)).toEqual([])
        expect(tabCloseActions(3, 3)).toEqual([])
    })
})

describe('tab context menu', () => {
    it('defines each close item once', () => {
        // Two providers both added Close / Close other tabs / Close tabs to the
        // right, and the header's merge only drops exact-label repeats.
        const source = readFileSync(path.join(__dirname, '../src/tabContextMenu.ts'), 'utf8').toLowerCase()
        for (const label of ['\'close\'', '\'close other tabs\'', '\'close tabs to the right\'', '\'close tabs to the left\'']) {
            expect(source.split(`instant(${label})`).length - 1).toBe(1)
        }
    })
})
