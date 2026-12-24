import { Dashboard, DashboardTile, DASHBOARD_GRID_COLS } from '../api'

function normalizeTile (tile: DashboardTile, index: number): DashboardTile {
    const col = tile.col ?? index % DASHBOARD_GRID_COLS
    const row = tile.row ?? Math.floor(index / DASHBOARD_GRID_COLS)
    const w = tile.w ?? 1
    const h = tile.h ?? 1
    return { ...tile, col, row, w, h }
}

/**
 * Return a shallow-cloned dashboard where every tile has an explicit
 * `col`/`row`/`w`/`h`. Tiles without a position get sequential cells
 * in a 3-column flow (col = i % COLS, row = floor(i / COLS)). Tiles
 * with a partial layout keep their explicit fields and gain defaults
 * for the missing ones.
 *
 * Non-destructive by contract — callers get a normalized copy for
 * rendering. Config on disk is only rewritten when the user explicitly
 * saves (editor Save or drag-drop commit), so a load-only legacy
 * dashboard never auto-migrates the YAML.
 */
export function normalizeDashboard (d: Dashboard): Dashboard {
    const tiles = d.tiles.map((tile, i) => normalizeTile(tile, i))
    return { ...d, tiles }
}

/** A normalized copy that shares nothing with the original, so it can be edited. */
export function cloneDashboard (d: Dashboard): Dashboard {
    return JSON.parse(JSON.stringify(normalizeDashboard(d))) as Dashboard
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

/** Tallest a tile can be, in grid rows. */
export const MAX_TILE_ROWS = 4

interface Spot { col: number; row: number }
/** A tile's width in columns and height in rows. */
export interface TileSize { w: number; h: number }

function sizeOf (tile: DashboardTile): TileSize {
    const w = Math.min(Math.max(tile.w ?? 1, 1), DASHBOARD_GRID_COLS)
    return { w, h: Math.min(Math.max(tile.h ?? 1, 1), MAX_TILE_ROWS) }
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

/**
 * Lay the tiles out in the given order, each at the first spot its size
 * fits (after a drag reorder). Mutates positions; sizes are kept.
 */
export function packTiles (tiles: DashboardTile[]): DashboardTile[] {
    const occupied = new Set<string>()
    for (const tile of tiles) {
        const spot = firstFreeSpot(occupied, sizeOf(tile))
        tile.col = spot.col
        tile.row = spot.row
        occupy(occupied, tile)
    }
    return tiles
}

/**
 * Resize one tile (width 1..3 columns, height 1..MAX_TILE_ROWS rows).
 * It keeps its place, moving left if it would overflow the grid; tiles it
 * now covers move to the first free spots, the rest stay where they are.
 * Mutates the tiles; false when nothing changed.
 */
export function resizeTile (tiles: DashboardTile[], id: string, size: Partial<TileSize>): boolean {
    const tile = tiles.find(t => t.id === id)
    if (!tile) {
        return false
    }
    const before = { w: tile.w ?? 1, h: tile.h ?? 1, col: tile.col ?? 0 }
    const next = sizeOf({ ...tile, w: size.w ?? tile.w, h: size.h ?? tile.h })
    tile.w = next.w
    tile.h = next.h
    tile.col = Math.min(tile.col ?? 0, DASHBOARD_GRID_COLS - next.w)
    tile.row = tile.row ?? 0
    if (before.w === tile.w && before.h === tile.h && before.col === tile.col) {
        return false
    }

    const occupied = new Set<string>()
    occupy(occupied, tile)
    const displaced: DashboardTile[] = []
    // Tiles clear of it keep their spots; the others move afterwards.
    for (const other of orderTiles(tiles)) {
        if (other === tile) {
            continue
        }
        const spot = { col: other.col ?? 0, row: other.row ?? 0 }
        if (fits(occupied, spot, sizeOf(other))) {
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
    return true
}

/**
 * Swap the (col, row) of two tiles. Mutates the array in place.
 * Used on drag-drop when the target cell is occupied — simpler than
 * cascading shifts, which can produce surprising moves for the user.
 */
export function swapTilePositions (tiles: DashboardTile[], aId: string, bId: string): void {
    const a = tiles.find(t => t.id === aId)
    const b = tiles.find(t => t.id === bId)
    if (!a || !b) { return }
    const ac = a.col, ar = a.row
    a.col = b.col
    a.row = b.row
    b.col = ac
    b.row = ar
}
