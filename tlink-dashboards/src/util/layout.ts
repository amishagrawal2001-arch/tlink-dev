import { Dashboard, DashboardTile, DASHBOARD_GRID_COLS } from '../api'

/** Tallest a tile can be, in grid rows. */
export const MAX_TILE_ROWS = 4

export interface Spot { col: number; row: number }
/** A tile's width in columns and height in rows. */
export interface TileSize { w: number; h: number }

function sizeOf (tile: DashboardTile): TileSize {
    const w = Math.min(Math.max(tile.w ?? 1, 1), DASHBOARD_GRID_COLS)
    return { w, h: Math.min(Math.max(tile.h ?? 1, 1), MAX_TILE_ROWS) }
}

/**
 * Order tiles for render. Rows then columns — matches reading order
 * so change-detection track-by stays stable as layouts shift.
 */
export function orderTiles (tiles: DashboardTile[]): DashboardTile[] {
    return [...tiles].sort((a, b) => {
        const ra = a.row ?? 0
        const rb = b.row ?? 0
        if (ra !== rb) { return ra - rb }
        return (a.col ?? 0) - (b.col ?? 0)
    })
}

/** The "col,row" cells a tile covers. */
function cellsOf (spot: Spot, size: TileSize): string[] {
    const cells: string[] = []
    for (let r = spot.row; r < spot.row + size.h; r++) {
        for (let c = spot.col; c < spot.col + size.w; c++) {
            cells.push(`${c},${r}`)
        }
    }
    return cells
}

function fits (occupied: Set<string>, spot: Spot, size: TileSize): boolean {
    return spot.col >= 0 && spot.col + size.w <= DASHBOARD_GRID_COLS
        && cellsOf(spot, size).every(cell => !occupied.has(cell))
}

/** First spot, row by row left to right, where a tile of `size` fits. */
function firstFreeSpot (occupied: Set<string>, size: TileSize): Spot {
    for (let row = 0; row < 1000; row++) {
        for (let col = 0; col + size.w <= DASHBOARD_GRID_COLS; col++) {
            if (fits(occupied, { col, row }, size)) {
                return { col, row }
            }
        }
    }
    return { col: 0, row: 0 }
}

function occupy (occupied: Set<string>, tile: DashboardTile): void {
    for (const cell of cellsOf({ col: tile.col ?? 0, row: tile.row ?? 0 }, sizeOf(tile))) {
        occupied.add(cell)
    }
}

/**
 * The first free spot, row by row left to right, for a tile of the given
 * size (1×1 by default), counting every cell each existing tile spans.
 * Used by the editor when appending a tile.
 */
export function findFreeCell (tiles: DashboardTile[], size: Partial<TileSize> = {}): { col: number; row: number } {
    const occupied = new Set<string>()
    tiles.forEach(tile => occupy(occupied, tile))
    return firstFreeSpot(occupied, { w: size.w ?? 1, h: size.h ?? 1 })
}

/** Moves the tiles up over rows that no tile covers. */
export function closeEmptyRows (tiles: DashboardTile[]): void {
    const used = new Set(tiles.flatMap(t => Array.from({ length: sizeOf(t).h }, (_, i) => (t.row ?? 0) + i)))
    const rows = [...used].sort((a, b) => a - b)
    const closed = new Map(rows.map((row, i) => [row, i]))
    for (const tile of tiles) { tile.row = closed.get(tile.row ?? 0) }
}

/** Tiles that `tile` now covers move to the first free spots, the rest stay where they are. Empty rows close. */
function makeRoom (tiles: DashboardTile[], tile: DashboardTile): void {
    const occupied = new Set<string>()
    occupy(occupied, tile)
    const displaced: DashboardTile[] = []
    // Tiles clear of it keep their spots; the others move afterwards.
    for (const other of orderTiles(tiles)) {
        if (other === tile) { continue }
        if (fits(occupied, { col: other.col ?? 0, row: other.row ?? 0 }, sizeOf(other))) {
            occupy(occupied, other)
        } else {
            displaced.push(other)
        }
    }
    for (const other of displaced) {
        const spot = firstFreeSpot(occupied, sizeOf(other))
        other.col = spot.col
        other.row = spot.row
        occupy(occupied, other)
    }
    closeEmptyRows(tiles)
}

/**
 * Resize one tile (width 1..3 columns, height 1..MAX_TILE_ROWS rows).
 * It keeps its place, moving left if it would overflow the grid.
 * Mutates the tiles; false when nothing changed.
 */
export function resizeTile (tiles: DashboardTile[], id: string, size: Partial<TileSize>): boolean {
    const tile = tiles.find(t => t.id === id)
    if (!tile) { return false }
    const before = { w: tile.w ?? 1, h: tile.h ?? 1, col: tile.col ?? 0 }
    const next = sizeOf({ ...tile, w: size.w ?? tile.w, h: size.h ?? tile.h })
    tile.w = next.w
    tile.h = next.h
    tile.col = Math.min(tile.col ?? 0, DASHBOARD_GRID_COLS - next.w)
    tile.row = tile.row ?? 0
    if (before.w === tile.w && before.h === tile.h && before.col === tile.col) { return false }
    makeRoom(tiles, tile)
    return true
}

/** Put one tile at a spot in the grid. Two tiles of the same size change places. False when it is there already. */
export function moveTile (tiles: DashboardTile[], id: string, spot: Spot): boolean {
    const tile = tiles.find(t => t.id === id)
    if (!tile) { return false }
    const col = Math.max(0, Math.min(spot.col, DASHBOARD_GRID_COLS - sizeOf(tile).w))
    const row = Math.max(0, spot.row)
    if (tile.col === col && tile.row === row) { return false }
    tile.col = col
    tile.row = row
    makeRoom(tiles, tile)
    return true
}

/** The place a pointer is at, in a grid with these column and row sizes and gaps between them. Below the last row is a new one. */
export function spotAt (x: number, y: number, grid: { columns: number[], rows: number[], gap: number }): Spot {
    const index = (at: number, sizes: number[]): number => {
        let edge = 0
        for (let i = 0; i < sizes.length; i++) {
            edge += sizes[i] + grid.gap
            if (at < edge) { return i }
        }
        return sizes.length
    }
    return { col: Math.min(index(x, grid.columns), grid.columns.length - 1), row: index(y, grid.rows) }
}

/**
 * The dashboard with a place in the grid for every tile. Tiles without one,
 * outside the grid or on top of another (an older, imported or hand-written
 * dashboard) get the first free spots. The config isn't touched: it only
 * changes when the user saves or moves something.
 */
export function normalizeDashboard (d: Dashboard): Dashboard {
    const occupied = new Set<string>()
    const tiles = ((d as Partial<Dashboard>).tiles ?? []).map(tile => ({ ...tile, ...sizeOf(tile) }))
    const homeless = tiles.filter(tile => {
        const { col, row } = tile
        if (col === undefined || row === undefined || row < 0 || !fits(occupied, { col, row }, sizeOf(tile))) { return true }
        occupy(occupied, tile)
        return false
    })
    for (const tile of homeless) {
        Object.assign(tile, firstFreeSpot(occupied, sizeOf(tile)))
        occupy(occupied, tile)
    }
    closeEmptyRows(tiles)
    return { ...d, tiles }
}

/** A normalized copy that shares nothing with the original, so it can be edited. */
export function cloneDashboard (d: Dashboard): Dashboard {
    return JSON.parse(JSON.stringify(normalizeDashboard(d))) as Dashboard
}

