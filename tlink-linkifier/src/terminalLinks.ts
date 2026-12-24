/** The parts of xterm's buffer that are read here. */
export interface TerminalCell {
    getChars: () => string
    getWidth: () => number
}

export interface TerminalLine {
    isWrapped: boolean
    length: number
    getCell: (x: number) => TerminalCell | undefined
}

export interface TerminalBuffer {
    getLine: (y: number) => TerminalLine | undefined
}

export interface TerminalPosition {
    x: number
    y: number
}

/** A line as the program printed it, joined from the rows it was wrapped over. */
export interface PrintedLine {
    text: string
    /** The cell that each character of `text` is in, counted from 0. */
    cells: (TerminalPosition & { width: number })[]
}

export interface FoundLink<H> {
    handler: H
    text: string
    /** As xterm wants it: counted from 1, both ends included. */
    range: { start: TerminalPosition, end: TerminalPosition }
}

/** A line can be megabytes long, and it is read every time the mouse moves to another row. */
const MAX_ROWS_EACH_WAY = 20

function appendRow (line: PrintedLine, buffer: TerminalBuffer, y: number): void {
    const row = buffer.getLine(y)!
    const next = buffer.getLine(y + 1)
    for (let x = 0; x < row.length; x++) {
        const cell = row.getCell(x)
        // The right half of a wide character
        if (!cell || cell.getWidth() === 0) {
            continue
        }
        const chars = cell.getChars()
        // A wide character that didn't fit leaves the last cell empty and starts the next row
        if (!chars && x === row.length - 1 && next?.isWrapped && next.getCell(0)?.getWidth() === 2) {
            continue
        }
        const text = chars || ' '
        line.text += text
        // For every UTF-16 unit: that's what a match is counted in
        line.cells.push(...Array.from({ length: text.length }, () => ({ x, y, width: cell.getWidth() })))
    }
}

/** The printed line that row `y` (from 0) is a part of. */
export function printedLineAt (buffer: TerminalBuffer, y: number): PrintedLine {
    let top = y
    while (top > 0 && y - top < MAX_ROWS_EACH_WAY && buffer.getLine(top)?.isWrapped) {
        top--
    }
    const line: PrintedLine = { text: '', cells: [] }
    for (let row = top; row <= y + MAX_ROWS_EACH_WAY; row++) {
        const current = buffer.getLine(row)
        if (!current || row > y && !current.isWrapped) {
            break
        }
        appendRow(line, buffer, row)
    }
    return line
}

/**
 * The links in a printed line. Handlers come in order of preference: text
 * that one of them took isn't offered to the next, so the address in
 * `http://192.0.2.1/` is part of that link and not one of its own.
 */
export function findLinks<H extends { regex: RegExp, accepts: (text: string) => boolean }> (line: PrintedLine, handlers: H[]): FoundLink<H>[] {
    const found: (FoundLink<H> & { from: number, to: number })[] = []
    for (const handler of handlers) {
        const flags = handler.regex.flags.includes('g') ? handler.regex.flags : `${handler.regex.flags}g`
        for (const match of line.text.matchAll(new RegExp(handler.regex.source, flags))) {
            const [text] = match
            const from = match.index!
            const to = from + text.length
            if (!text || found.some(x => from < x.to && x.from < to) || !handler.accepts(text)) {
                continue
            }
            const start = line.cells[from]
            const end = line.cells[to - 1]
            found.push({ handler, text, from, to, range: { start: { x: start.x + 1, y: start.y + 1 }, end: { x: end.x + end.width, y: end.y + 1 } } })
        }
    }
    return found.map(({ handler, text, range }) => ({ handler, text, range }))
}

/** Whether `text` is an address with a scheme and a host, such as `https://example.com/x`. */
export function isWebAddress (text: string): boolean {
    try {
        const url = new URL(text)
        const login = url.username ? `${url.username}${url.password ? `:${url.password}` : ''}@` : ''
        return text.toLowerCase().startsWith(`${url.protocol}//${login}${url.host}`.toLowerCase())
    } catch {
        return false
    }
}
