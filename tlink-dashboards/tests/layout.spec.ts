import { DashboardTile } from '../src/api'
import { MAX_TILE_ROWS, findFreeCell, moveTile, normalizeDashboard, resizeTile, spotAt } from '../src/util/layout'

function tile (id: string, col: number, row: number, w = 1, h = 1): DashboardTile {
    return { id, type: 'value', path: `/p/${id}`, source: { kind: 'gnmi', profileId: 'r1' }, col, row, w, h }
}

/** "id@col,row wxh" for each tile, sorted by id. */
function layout (tiles: DashboardTile[]): string[] {
    return [...tiles].sort((a, b) => a.id.localeCompare(b.id)).map(t => `${t.id}@${t.col},${t.row} ${t.w}x${t.h}`)
}

/** True when no grid cell is covered by two tiles and every tile fits the 3 columns. */
function valid (tiles: DashboardTile[]): boolean {
    const seen = new Set<string>()
    for (const t of tiles) {
        if ((t.col ?? 0) + (t.w ?? 1) > 3) {
            return false
        }
        for (let r = t.row ?? 0; r < (t.row ?? 0) + (t.h ?? 1); r++) {
            for (let c = t.col ?? 0; c < (t.col ?? 0) + (t.w ?? 1); c++) {
                if (seen.has(`${c},${r}`)) {
                    return false
                }
                seen.add(`${c},${r}`)
            }
        }
    }
    return true
}

describe('normalizeDashboard', () => {
    it('gives tiles without a position the next cells in a 3-column flow', () => {
        const d = normalizeDashboard({ id: 'd', name: 'D', tiles: [0, 1, 2, 3].map(i => ({ id: `t${i}`, type: 'value', path: '/x', source: { kind: 'gnmi', profileId: 'r1' } })) } as any)
        expect(layout(d.tiles)).toEqual(['t0@0,0 1x1', 't1@1,0 1x1', 't2@2,0 1x1', 't3@0,1 1x1'])
    })
})

describe('a dashboard from a file', () => {
    it('has all its tiles in the grid', () => {
        const d = normalizeDashboard({ id: 'd', name: 'D', tiles: [tile('a', 7, 0), tile('b', 2, 1, 2, 1), tile('c', 0, 1e9, 9, 99), tile('d', 0, 0, 2, 1), tile('e', 1, 0)] } as any)
        expect(layout(d.tiles)).toEqual(['a@2,0 1x1', 'b@0,1 2x1', `c@0,2 3x${MAX_TILE_ROWS}`, 'd@0,0 2x1', 'e@2,1 1x1'])
        expect(valid(d.tiles)).toBe(true)
        expect(normalizeDashboard({ id: 'd', name: 'D' } as any).tiles).toEqual([])
    })

    it('without places: a wide tile doesn\'t cover its neighbour', () => {
        const d = normalizeDashboard({ id: 'd', name: 'D', tiles: ['a', 'b', 'c'].map(id => ({ ...tile(id, 0, 0, id === 'a' ? 2 : 1), col: undefined, row: undefined })) })
        expect(layout(d.tiles)).toEqual(['a@0,0 2x1', 'b@2,0 1x1', 'c@0,1 1x1'])
    })
})

describe('findFreeCell', () => {
    it('counts every cell a wide or tall tile covers', () => {
        const tiles = [tile('a', 0, 0, 2, 1), tile('b', 2, 0, 1, 2)]
        expect(findFreeCell(tiles)).toEqual({ col: 0, row: 1 })
        expect(findFreeCell(tiles, { w: 2 })).toEqual({ col: 0, row: 1 })
        expect(findFreeCell(tiles, { w: 3 })).toEqual({ col: 0, row: 2 })
    })
})

describe('moveTile', () => {
    it('two tiles of one size change places', () => {
        const tiles = [tile('a', 0, 0), tile('b', 1, 0), tile('c', 2, 0)]
        expect(moveTile(tiles, 'a', { col: 1, row: 0 })).toBe(true)
        expect(layout(tiles)).toEqual(['a@1,0 1x1', 'b@0,0 1x1', 'c@2,0 1x1'])
        expect(moveTile(tiles, 'a', { col: 1, row: 0 })).toBe(false)
    })

    it('stays in the grid, and rows without a tile close', () => {
        const tiles = [tile('wide', 0, 0, 2, 1), tile('a', 0, 1)]
        moveTile(tiles, 'wide', { col: 2, row: 5 })
        expect(layout(tiles)).toEqual(['a@0,0 1x1', 'wide@1,1 2x1'])
        expect(valid(tiles)).toBe(true)
    })
})

describe('spotAt', () => {
    it('finds the cell under the pointer', () => {
        const grid = { columns: [100, 100, 100], rows: [50, 50], gap: 10 }
        expect(spotAt(5, 5, grid)).toEqual({ col: 0, row: 0 })
        expect(spotAt(115, 65, grid)).toEqual({ col: 1, row: 1 })
        expect(spotAt(900, 900, grid)).toEqual({ col: 2, row: 2 })
        expect(spotAt(-20, -20, grid)).toEqual({ col: 0, row: 0 })
    })
})

describe('resizeTile', () => {
    it('widens a tile; a tile it now covers moves to the first free spot', () => {
        const tiles = [tile('a', 0, 0), tile('b', 1, 0), tile('c', 2, 0)]
        expect(resizeTile(tiles, 'a', { w: 2 })).toBe(true)
        expect(layout(tiles)).toEqual(['a@0,0 2x1', 'b@0,1 1x1', 'c@2,0 1x1'])
        expect(valid(tiles)).toBe(true)
    })

    it('moves left when growing past the right edge', () => {
        const tiles = [tile('a', 2, 0), tile('b', 0, 0)]
        resizeTile(tiles, 'a', { w: 2 })
        expect(layout(tiles)).toEqual(['a@1,0 2x1', 'b@0,0 1x1'])
    })

    it('a taller tile pushes the tile below it out of the way, others stay put', () => {
        const tiles = [tile('a', 0, 0), tile('b', 1, 0), tile('under', 0, 1), tile('side', 1, 1)]
        resizeTile(tiles, 'a', { h: 2 })
        expect(layout(tiles)).toEqual(['a@0,0 1x2', 'b@1,0 1x1', 'side@1,1 1x1', 'under@2,0 1x1'])
        expect(valid(tiles)).toBe(true)
    })

    it('shrinking frees cells, and the rows left empty close', () => {
        const tiles = [tile('a', 0, 0, 3, 2), tile('b', 0, 2)]
        resizeTile(tiles, 'a', { w: 1, h: 1 })
        expect(layout(tiles)).toEqual(['a@0,0 1x1', 'b@0,1 1x1'])
    })

    it('keeps sizes within 1..3 columns and 1..MAX_TILE_ROWS rows', () => {
        const tiles = [tile('a', 0, 0)]
        resizeTile(tiles, 'a', { w: 9, h: 99 })
        expect(layout(tiles)).toEqual([`a@0,0 3x${MAX_TILE_ROWS}`])
        expect(resizeTile(tiles, 'a', { w: 3, h: MAX_TILE_ROWS })).toBe(false)
        resizeTile(tiles, 'a', { w: 0, h: 0 })
        expect(layout(tiles)).toEqual(['a@0,0 1x1'])
    })

    it('an unknown tile changes nothing', () => {
        const tiles = [tile('a', 0, 0)]
        expect(resizeTile(tiles, 'nope', { w: 2 })).toBe(false)
    })

    it('random resizes and moves never leave overlapping tiles', () => {
        let seed = 7
        const rand = (n: number) => {
            seed = (seed * 1103515245 + 12345) % 2147483648
            return seed % n
        }
        const tiles = Array.from({ length: 9 }, (_, i) => tile(`t${i}`, i % 3, Math.floor(i / 3)))
        for (let step = 0; step < 200; step++) {
            const t = tiles[rand(tiles.length)]
            resizeTile(tiles, t.id, { w: 1 + rand(3), h: 1 + rand(MAX_TILE_ROWS) })
            expect(valid(tiles)).toBe(true)
            moveTile(tiles, tiles[rand(tiles.length)].id, { col: rand(3), row: rand(12) })
            expect(valid(tiles)).toBe(true)
        }
    })
})
