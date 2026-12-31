import { constants, createDeflate, Deflate } from 'zlib'
import { Frame, PixelWriter, Rect, TILE } from './pixels'

export const ENCODING_RAW = 0
export const ENCODING_TIGHT = 7
export const ENCODING_ZRLE = 16
export const ENCODING_DESKTOP_SIZE = -223

/** One compressed stream per viewer: each part builds on what came before. */
export class DeflateStream {
    private deflate: Deflate = createDeflate({ level: 5 })
    private parts: Buffer[] = []

    constructor () {
        this.deflate.on('data', (part: Buffer) => this.parts.push(part))
    }

    compress (data: Buffer): Promise<Buffer> {
        return new Promise((resolve, reject) => {
            this.deflate.once('error', reject)
            this.deflate.write(data)
            this.deflate.flush(constants.Z_SYNC_FLUSH, () => {
                this.deflate.off('error', reject)
                const { parts } = this
                this.parts = []
                resolve(Buffer.concat(parts))
            })
        })
    }

    close (): void {
        this.deflate.close()
    }
}

export function encodeRaw (frame: Frame, rect: Rect, writer: PixelWriter): Buffer {
    const data = Buffer.allocUnsafe(rect.width * rect.height * writer.bytes)
    let at = 0
    for (let { y } = rect; y < rect.y + rect.height; y++) {
        for (let { x } = rect; x < rect.x + rect.width; x++) {
            at = writer.write(data, at, frame.pixels[y * frame.width + x])
        }
    }
    return data
}

/** Writes one tile into `data` and returns where it ends. */
function zrleTile ({ pixels, width }: Frame, tile: Rect, { writer, data, start }: { writer: PixelWriter, data: Buffer, start: number }): number {
    const palette = new Map<number, number>()
    for (let { y } = tile; y < tile.y + tile.height && palette.size <= 16; y++) {
        for (let i = y * width + tile.x, end = i + tile.width; i < end; i++) {
            if (!palette.has(pixels[i])) {
                palette.set(pixels[i], palette.size)
                if (palette.size > 16) {
                    break
                }
            }
        }
    }
    let at = start
    if (palette.size > 16) {
        data[at++] = 0
        for (let { y } = tile; y < tile.y + tile.height; y++) {
            for (let i = y * width + tile.x, end = i + tile.width; i < end; i++) {
                at = writer.writeCompact(data, at, pixels[i])
            }
        }
        return at
    }
    data[at++] = palette.size
    for (const color of palette.keys()) {
        at = writer.writeCompact(data, at, color)
    }
    if (palette.size === 1) {
        return at
    }
    const bits = palette.size === 2 ? 1 : palette.size <= 4 ? 2 : 4
    for (let { y } = tile; y < tile.y + tile.height; y++) {
        let byte = 0
        let free = 8
        for (let i = y * width + tile.x, end = i + tile.width; i < end; i++) {
            free -= bits
            byte |= palette.get(pixels[i])! << free
            if (free === 0) {
                data[at++] = byte
                byte = 0
                free = 8
            }
        }
        if (free < 8) { // each line starts with a new byte
            data[at++] = byte
        }
    }
    return at
}

/** ZRLE's tiles, before compression: one color, up to 16 colors, or every pixel. */
export function zrleTiles (frame: Frame, rect: Rect, writer: PixelWriter): Buffer {
    const data = Buffer.allocUnsafe((1 + TILE * TILE * writer.compactBytes) * Math.ceil(rect.width / TILE) * Math.ceil(rect.height / TILE))
    let at = 0
    for (let top = rect.y; top < rect.y + rect.height; top += TILE) {
        for (let left = rect.x; left < rect.x + rect.width; left += TILE) {
            at = zrleTile(frame, { x: left, y: top, width: Math.min(TILE, rect.x + rect.width - left), height: Math.min(TILE, rect.y + rect.height - top) }, { writer, data, start: at })
        }
    }
    return data.subarray(0, at)
}

/** The JPEG quality (0 to 1) for the ten levels a viewer can ask for. */
const JPEG_QUALITY = [0.15, 0.29, 0.41, 0.5, 0.62, 0.77, 0.79, 0.86, 0.92, 0.98]

export function jpegQuality (level: number): number {
    return JPEG_QUALITY[Math.max(0, Math.min(9, level))]
}

/** A picture as Tight carries it: what it is, its length in 7-bit groups, the picture. */
export function tightJpeg (jpeg: Buffer): Buffer {
    const length = [jpeg.length & 0x7f]
    if (jpeg.length > 0x7f) {
        length[0] |= 0x80
        length.push(jpeg.length >> 7 & 0x7f)
        if (jpeg.length > 0x3fff) {
            length[1] |= 0x80
            length.push(jpeg.length >> 14 & 0xff)
        }
    }
    return Buffer.concat([Buffer.from([0x90, ...length]), jpeg])
}
