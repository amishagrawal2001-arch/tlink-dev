/** One picture of the screen: a pixel is one number, with red in the lowest byte. */
export interface Frame {
    width: number
    height: number
    pixels: Uint32Array
}

export interface Rect { x: number, y: number, width: number, height: number }

/** How a viewer wants a pixel. */
export interface PixelFormat {
    bitsPerPixel: number
    depth: number
    bigEndian: boolean
    trueColor: boolean
    redMax: number
    greenMax: number
    blueMax: number
    redShift: number
    greenShift: number
    blueShift: number
}

export const TILE = 64

/** What the server offers: 32 bits, blue in the lowest byte. */
export const SERVER_FORMAT: PixelFormat = {
    bitsPerPixel: 32, depth: 24, bigEndian: false, trueColor: true,
    redMax: 255, greenMax: 255, blueMax: 255, redShift: 16, greenShift: 8, blueShift: 0,
}

export function readPixelFormat (data: Buffer): PixelFormat {
    return {
        bitsPerPixel: data[0], depth: data[1], bigEndian: data[2] !== 0, trueColor: data[3] !== 0,
        redMax: data.readUInt16BE(4), greenMax: data.readUInt16BE(6), blueMax: data.readUInt16BE(8),
        redShift: data[10], greenShift: data[11], blueShift: data[12],
    }
}

export function writePixelFormat (format: PixelFormat): Buffer {
    const data = Buffer.alloc(16)
    data[0] = format.bitsPerPixel
    data[1] = format.depth
    data[2] = format.bigEndian ? 1 : 0
    data[3] = format.trueColor ? 1 : 0
    data.writeUInt16BE(format.redMax, 4)
    data.writeUInt16BE(format.greenMax, 6)
    data.writeUInt16BE(format.blueMax, 8)
    data[10] = format.redShift
    data[11] = format.greenShift
    data[12] = format.blueShift
    return data
}

export function isUsable (format: PixelFormat): boolean {
    return format.trueColor && [8, 16, 32].includes(format.bitsPerPixel) &&
        [format.redMax, format.greenMax, format.blueMax].every(max => max > 0) &&
        [format.redShift, format.greenShift, format.blueShift].every(shift => shift < format.bitsPerPixel)
}

/** Writes pixels the way one viewer wants them. */
export class PixelWriter {
    readonly bytes: number
    /** Bytes of a pixel in ZRLE, which leaves out the unused fourth one. */
    readonly compactBytes: number
    private skipFirst = false

    constructor (private format: PixelFormat) {
        this.bytes = format.bitsPerPixel / 8
        this.compactBytes = this.bytes
        if (format.bitsPerPixel === 32 && format.depth <= 24) {
            const used = (format.redMax << format.redShift | format.greenMax << format.greenShift | format.blueMax << format.blueShift) >>> 0
            const low = (used & 0xff000000) === 0
            const high = (used & 0xff) === 0
            if (low || high) {
                this.compactBytes = 3
                // In the order they are sent: a big-endian pixel starts with its highest byte.
                this.skipFirst = format.bigEndian ? low : high
            }
        }
    }

    private value (pixel: number): number {
        const f = this.format
        const scaled = (channel: number, max: number) => max === 255 ? channel : Math.round(channel * max / 255)
        return (scaled(pixel & 0xff, f.redMax) << f.redShift | scaled(pixel >> 8 & 0xff, f.greenMax) << f.greenShift | scaled(pixel >> 16 & 0xff, f.blueMax) << f.blueShift) >>> 0
    }

    /** One pixel in full; returns the position after it. */
    write (target: Buffer, at: number, pixel: number): number {
        const value = this.value(pixel)
        for (let i = 0; i < this.bytes; i++) {
            target[at + i] = value >>> 8 * (this.format.bigEndian ? this.bytes - 1 - i : i) & 0xff
        }
        return at + this.bytes
    }

    /** One pixel as ZRLE has it. */
    writeCompact (target: Buffer, at: number, pixel: number): number {
        if (this.compactBytes === this.bytes) {
            return this.write(target, at, pixel)
        }
        const value = this.value(pixel)
        for (let i = 0; i < 3; i++) {
            const index = this.skipFirst ? i + 1 : i
            target[at + i] = value >>> 8 * (this.format.bigEndian ? 3 - index : index) & 0xff
        }
        return at + 3
    }
}

function tileDiffers (before: Uint32Array, { width, height, pixels }: Frame, [x, y]: [number, number]): boolean {
    const right = Math.min(x + TILE, width)
    const bottom = Math.min(y + TILE, height)
    for (let line = y; line < bottom; line++) {
        for (let i = line * width + x, end = line * width + right; i < end; i++) {
            if (before[i] !== pixels[i]) {
                return true
            }
        }
    }
    return false
}

/** The tiles in which two pictures of the same size differ, as [column, row]. */
export function changedTiles (before: Uint32Array | null, frame: Frame): [number, number][] {
    const changed: [number, number][] = []
    for (let row = 0; row * TILE < frame.height; row++) {
        for (let column = 0; column * TILE < frame.width; column++) {
            if (!before || tileDiffers(before, frame, [column * TILE, row * TILE])) {
                changed.push([column, row])
            }
        }
    }
    return changed
}

/** Whether a tile looks like a photo or a film: more colors than text and controls have. */
export function isPhoto ({ width, height, pixels }: Frame, column: number, row: number): boolean {
    const colors = new Set<number>()
    const right = Math.min((column + 1) * TILE, width)
    const bottom = Math.min((row + 1) * TILE, height)
    for (let y = row * TILE; y < bottom; y += 2) {
        for (let x = column * TILE; x < right; x += 2) {
            colors.add(pixels[y * width + x])
            if (colors.size > 200) {
                return true
            }
        }
    }
    return false
}

/** Tiles next to each other in a row become one rectangle, photos and the rest apart. */
export function joinTiles (tiles: [number, number][], frame: Frame, photo: (column: number, row: number) => boolean): (Rect & { photo: boolean })[] {
    const rects: (Rect & { photo: boolean })[] = []
    for (const [column, row] of tiles) {
        const last = rects.at(-1)
        const kind = photo(column, row)
        const x = column * TILE
        const y = row * TILE
        const width = Math.min(TILE, frame.width - x)
        if (last?.y === y && last.x + last.width === x && last.photo === kind) {
            last.width += width
        } else {
            rects.push({ x, y, width, height: Math.min(TILE, frame.height - y), photo: kind })
        }
    }
    return rects
}
