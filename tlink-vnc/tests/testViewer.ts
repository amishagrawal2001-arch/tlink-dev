import { connect, Socket } from 'net'
import { createInflate, Inflate } from 'zlib'
import { vncResponse } from '../src/server/vncAuth'
import { ByteReader } from '../src/server/byteReader'

/** A small VNC viewer that keeps its picture as 32-bit numbers, red lowest. */
export class TestViewer {
    socket: Socket
    reader = new ByteReader()
    width = 0
    height = 0
    name = ''
    picture = new Uint32Array(0)
    clipboard: string[] = []
    /** Encoding of every rectangle received. */
    seen: number[] = []
    jpegs: { x: number, y: number, width: number, height: number, data: Buffer }[] = []
    closed: Promise<void>
    private inflate: Inflate = createInflate()
    private inflated = new ByteReader()

    constructor (port: number) {
        this.socket = connect(port, '127.0.0.1')
        this.socket.on('data', data => this.reader.push(data))
        this.socket.on('error', () => undefined)
        this.closed = new Promise(resolve => this.socket.on('close', () => {
            this.reader.end(new Error('closed'))
            resolve()
        }))
        this.inflate.on('data', (data: Buffer) => this.inflated.push(data))
    }

    private async text (): Promise<string> {
        const length = (await this.reader.read(4)).readUInt32BE()
        return length ? (await this.reader.read(length)).toString() : ''
    }

    /** Returns '' when logged in, else the reason given. */
    async login (password: string, version = '003.008'): Promise<string> {
        expect((await this.reader.read(12)).toString()).toBe('RFB 003.008\n')
        this.socket.write(`RFB ${version}\n`)
        if (version === '003.003') {
            const type = (await this.reader.read(4)).readUInt32BE()
            if (!type) {
                return this.text()
            }
            expect(type).toBe(2)
        } else {
            const count = (await this.reader.read(1))[0]
            if (!count) {
                return this.text()
            }
            expect([...await this.reader.read(count)]).toEqual([2])
            this.socket.write(Buffer.from([2]))
        }
        const challenge = Buffer.from(await this.reader.read(16))
        this.socket.write(vncResponse(password, challenge))
        if ((await this.reader.read(4)).readUInt32BE()) {
            return version === '003.008' ? this.text() : 'refused'
        }
        return ''
    }

    async start (): Promise<void> {
        this.socket.write(Buffer.from([1]))
        const head = Buffer.from(await this.reader.read(20))
        this.resize(head.readUInt16BE(0), head.readUInt16BE(2))
        this.name = await this.text()
    }

    private resize (width: number, height: number): void {
        this.width = width
        this.height = height
        this.picture = new Uint32Array(width * height)
    }

    encodings (...list: number[]): void {
        const data = Buffer.alloc(4 + 4 * list.length)
        data[0] = 2
        data.writeUInt16BE(list.length, 2)
        list.forEach((x, i) => data.writeInt32BE(x, 4 + 4 * i))
        this.socket.write(data)
    }

    ask (incremental: boolean): void {
        const data = Buffer.alloc(10)
        data[0] = 3
        data[1] = incremental ? 1 : 0
        data.writeUInt16BE(this.width, 6)
        data.writeUInt16BE(this.height, 8)
        this.socket.write(data)
    }

    /** Reads one message of the server; 32-bit pixels, blue lowest, as the server offers. */
    async update (): Promise<void> {
        const type = (await this.reader.read(1))[0]
        if (type === 3) {
            await this.reader.read(3)
            this.clipboard.push(await this.text())
            return
        }
        expect(type).toBe(0)
        const count = (await this.reader.read(3)).readUInt16BE(1)
        for (let i = 0; i < count; i++) {
            const head = Buffer.from(await this.reader.read(12))
            const [x, y, width, height] = [0, 2, 4, 6].map(at => head.readUInt16BE(at))
            const encoding = head.readInt32BE(8)
            this.seen.push(encoding)
            if (encoding === 0) {
                const data = await this.reader.read(width * height * 4)
                for (let at = 0; at < width * height; at++) {
                    this.picture[(y + Math.floor(at / width)) * this.width + x + at % width] = color(data, at * 4)
                }
            } else if (encoding === 16) {
                this.inflate.write(Buffer.from(await this.reader.read((await this.reader.read(4)).readUInt32BE())))
                await this.tiles(x, y, width, height)
            } else if (encoding === 7) {
                expect((await this.reader.read(1))[0]).toBe(0x90)
                let length = 0
                for (let shift = 0; shift <= 14; shift += 7) {
                    const byte = (await this.reader.read(1))[0]
                    length |= (shift === 14 ? byte : byte & 0x7f) << shift
                    if (!(byte & 0x80)) {
                        break
                    }
                }
                this.jpegs.push({ x, y, width, height, data: Buffer.from(await this.reader.read(length)) })
            } else if (encoding === -223) {
                this.resize(width, height)
            } else {
                throw new Error(`Unknown encoding ${encoding}`)
            }
        }
    }

    private async tiles (x: number, y: number, width: number, height: number): Promise<void> {
        for (let top = y; top < y + height; top += 64) {
            for (let left = x; left < x + width; left += 64) {
                const w = Math.min(64, x + width - left)
                const h = Math.min(64, y + height - top)
                const kind = (await this.inflated.read(1))[0]
                const set = (i: number, value: number) => { this.picture[(top + Math.floor(i / w)) * this.width + left + i % w] = value }
                if (kind === 0) {
                    const data = await this.inflated.read(w * h * 3)
                    for (let i = 0; i < w * h; i++) {
                        set(i, color(data, i * 3))
                    }
                    continue
                }
                const palette = Buffer.from(await this.inflated.read(kind * 3))
                if (kind === 1) {
                    for (let i = 0; i < w * h; i++) {
                        set(i, color(palette, 0))
                    }
                    continue
                }
                const bits = kind === 2 ? 1 : kind <= 4 ? 2 : 4
                const stride = Math.ceil(w * bits / 8)
                const data = await this.inflated.read(stride * h)
                for (let i = 0; i < w * h; i++) {
                    const column = i % w
                    const byte = data[Math.floor(i / w) * stride + Math.floor(column * bits / 8)]
                    set(i, color(palette, (byte >> 8 - bits - column * bits % 8 & (1 << bits) - 1) * 3))
                }
            }
        }
    }
}

function color (data: Buffer, at: number): number {
    return (0xff000000 | data[at] << 16 | data[at + 1] << 8 | data[at + 2]) >>> 0
}
