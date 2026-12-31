import { randomBytes } from 'crypto'
import type { Socket } from 'net'
import { ByteReader } from './byteReader'
import { DeflateStream, encodeRaw, ENCODING_DESKTOP_SIZE, ENCODING_RAW, ENCODING_TIGHT, ENCODING_ZRLE, jpegQuality, tightJpeg, zrleTiles } from './encoders'
import { changedTiles, Frame, isPhoto, isUsable, joinTiles, PixelFormat, PixelWriter, readPixelFormat, Rect, SERVER_FORMAT, writePixelFormat } from './pixels'
import { isRightResponse, LoginAttempts } from './vncAuth'

const SECURITY_VNC = 2
/** A viewer that hasn't logged in by then is let go. */
const LOGIN_TIMEOUT = 20000
const CLIPBOARD_MAX = 256 * 1024

export type ViewerInput =
    { type: 'key', keysym: number, down: boolean } |
    { type: 'pointer', x: number, y: number, buttons: number } |
    { type: 'clipboard', text: string }

/** What the server has for its viewers. */
export interface ViewerHost {
    /** The password; empty lets nobody in. */
    password: () => string
    attempts: LoginAttempts
    /** Asks the person at this computer, if they want to be asked. */
    approve: (viewer: Viewer) => Promise<boolean>
    /** The screen as it is now; the first call may have to wait for it. */
    screen: () => Promise<Frame>
    name: string
    jpeg: (frame: Frame, rect: Rect, quality: number) => Promise<Buffer>
    input: (viewer: Viewer, input: ViewerInput) => void
    joined: (viewer: Viewer) => void
    left: (viewer: Viewer, reason: string) => void
}

/** Why a viewer was let go, for the list of what happened. */
class Refused extends Error { }

/** For viewers that can't change their size: the part that fits, black around it. */
function cut (frame: Frame, size: { width: number, height: number }): Frame {
    const pixels = new Uint32Array(size.width * size.height).fill(0xff000000)
    const width = Math.min(size.width, frame.width)
    for (let y = 0; y < Math.min(size.height, frame.height); y++) {
        pixels.set(frame.pixels.subarray(y * frame.width, y * frame.width + width), y * size.width)
    }
    return { ...size, pixels }
}

/** One viewer of this screen, from "hello" to the end (RFC 6143). */
export class Viewer {
    readonly address: string
    readonly since = new Date()
    /** After the login and, where asked, the approval. */
    watching = false
    closed = false

    private reader = new ByteReader()
    private frame: Frame | null = null
    /** What this viewer has on its screen. */
    private shown: Uint32Array | null = null
    private size = { width: 0, height: 0 }
    private wanted: 'all' | 'changes' | null = null
    private sending = false
    private format: PixelFormat = SERVER_FORMAT
    private writer = new PixelWriter(SERVER_FORMAT)
    private encodings: number[] = [ENCODING_RAW]
    private quality: number | null = null
    private deflate = new DeflateStream()
    private loginTimer: ReturnType<typeof setTimeout>

    constructor (private socket: Socket, private host: ViewerHost) {
        // "::ffff:192.0.2.7" is 192.0.2.7
        this.address = (socket.remoteAddress ?? 'unknown').replace(/^::ffff:/, '')
        socket.setNoDelay(true)
        // Notices a viewer that dropped off the network: it says no goodbye.
        socket.setKeepAlive(true, 30000)
        socket.on('data', data => {
            this.reader.push(data)
            // Nothing a viewer sends is long; more is an attempt to fill the memory.
            if (this.reader.pending > 2 * CLIPBOARD_MAX) {
                this.close('sent too much at once')
            }
        })
        socket.on('error', error => this.close(error.message))
        socket.on('close', () => this.close('closed the connection'))
        this.loginTimer = setTimeout(() => this.close('didn\'t log in in time'), LOGIN_TIMEOUT)
        this.run().catch(error => this.close(error instanceof Error ? error.message : String(error)))
    }

    close (reason: string): void {
        if (this.closed) {
            return
        }
        this.closed = true
        clearTimeout(this.loginTimer)
        this.reader.end(new Refused(reason))
        this.deflate.close()
        this.socket.end()
        // Whoever doesn't answer "goodbye" is cut off.
        setTimeout(() => this.socket.destroy(), 1000)
        this.shown = this.frame = null
        this.host.left(this, reason)
    }

    /** A new picture of the screen. */
    show (frame: Frame): void {
        this.frame = frame
        void this.update()
    }

    sendClipboard (text: string): void {
        const data = Buffer.from(text.slice(0, CLIPBOARD_MAX).replace(/\r\n/g, '\n').replace(/[^\0-\xff]/g, '?'), 'latin1')
        const head = Buffer.alloc(8)
        head[0] = 3
        head.writeUInt32BE(data.length, 4)
        this.write(Buffer.concat([head, data]))
    }

    private write (data: Buffer): void {
        if (!this.closed) {
            this.socket.write(data)
        }
    }

    private async run (): Promise<void> {
        await this.login()
        await this.reader.read(1) // whether others may watch too: here they always may
        const frame = await this.host.screen()
        this.frame = frame
        this.size = { width: frame.width, height: frame.height }
        const name = Buffer.from(this.host.name, 'utf8')
        const head = Buffer.alloc(4)
        head.writeUInt16BE(frame.width, 0)
        head.writeUInt16BE(frame.height, 2)
        const length = Buffer.alloc(4)
        length.writeUInt32BE(name.length)
        this.write(Buffer.concat([head, writePixelFormat(SERVER_FORMAT), length, name]))
        this.watching = true
        this.host.joined(this)
        for (;;) {
            await this.message()
        }
    }

    private async login (): Promise<void> {
        this.write(Buffer.from('RFB 003.008\n'))
        const version = /^RFB 003\.(\d{3})\n$/.exec((await this.reader.read(12)).toString('latin1'))
        if (!version) {
            throw new Refused('isn\'t a VNC viewer')
        }
        // Viewers may know 3.3, 3.7 or 3.8; anything else counts as 3.3.
        const minor = [7, 8].includes(Number(version[1])) ? Number(version[1]) : Number(version[1]) > 8 ? 8 : 3
        const refuse = (reason: string, seen = reason): never => {
            const text = Buffer.from(reason)
            const length = Buffer.alloc(4)
            length.writeUInt32BE(text.length)
            // Instead of the ways to log in, 0 and the reason.
            this.write(Buffer.concat([minor === 3 ? Buffer.alloc(4) : Buffer.alloc(1), length, text]))
            throw new Refused(seen)
        }
        const tooMany = (seconds: number) => [`Too many wrong passwords. Try again in ${seconds} seconds.`, 'has to wait after wrong passwords'] as const
        const wait = this.host.attempts.waitFor(this.address)
        if (wait) {
            refuse(...tooMany(wait))
        }
        if (!this.host.password()) {
            refuse('This screen has no password yet.')
        }
        if (minor === 3) {
            this.write(Buffer.from([0, 0, 0, SECURITY_VNC]))
        } else {
            this.write(Buffer.from([1, SECURITY_VNC]))
            if ((await this.reader.read(1))[0] !== SECURITY_VNC) {
                throw new Refused('wanted to log in without the password')
            }
        }
        const challenge = randomBytes(16)
        this.write(challenge)
        const response = await this.reader.read(16)
        const fail = (reason: string, seen: string): never => {
            const text = Buffer.from(reason)
            const head = Buffer.alloc(8)
            head.writeUInt32BE(1, 0)
            head.writeUInt32BE(text.length, 4)
            this.write(minor === 8 ? Buffer.concat([head, text]) : head.subarray(0, 4))
            throw new Refused(seen)
        }
        // Again: several logins at once don't give more tries.
        const waitNow = this.host.attempts.waitFor(this.address)
        if (waitNow) {
            fail(...tooMany(waitNow))
        }
        if (!isRightResponse(this.host.password(), challenge, response)) {
            this.host.attempts.failed(this.address)
            fail('Wrong password.', 'gave a wrong password')
        }
        this.host.attempts.succeeded(this.address)
        clearTimeout(this.loginTimer)
        if (!await this.host.approve(this)) {
            fail('The person at this computer didn\'t allow it.', 'wasn\'t allowed to watch')
        }
        this.write(Buffer.alloc(4))
    }

    private async message (): Promise<void> {
        const [type] = await this.reader.read(1)
        if (type === 0) {
            const format = readPixelFormat((await this.reader.read(19)).subarray(3))
            if (!isUsable(format)) {
                throw new Refused('wants colors in a way that isn\'t supported')
            }
            this.format = format
            this.writer = new PixelWriter(format)
            this.shown = null
        } else if (type === 2) {
            const count = (await this.reader.read(3)).readUInt16BE(1)
            const list = await this.reader.read(count * 4)
            this.encodings = Array.from({ length: count }, (_, i) => list.readInt32BE(i * 4))
            const level = this.encodings.find(x => x >= -32 && x <= -23)
            this.quality = level === undefined ? null : level + 32
        } else if (type === 3) {
            const incremental = (await this.reader.read(9))[0] !== 0
            this.wanted = incremental && this.wanted !== 'all' ? 'changes' : 'all'
            void this.update()
        } else if (type === 4) {
            const data = await this.reader.read(7)
            this.host.input(this, { type: 'key', down: data[0] !== 0, keysym: data.readUInt32BE(3) })
        } else if (type === 5) {
            const data = await this.reader.read(5)
            this.host.input(this, {
                type: 'pointer', buttons: data[0],
                x: Math.min(data.readUInt16BE(1), this.size.width - 1), y: Math.min(data.readUInt16BE(3), this.size.height - 1),
            })
        } else if (type === 6) {
            const length = (await this.reader.read(7)).readInt32BE(3)
            // A negative length is the newer way with formats, which this server doesn't offer.
            if (length < 0 || length > CLIPBOARD_MAX) {
                throw new Refused('sent a clipboard that is too long')
            }
            this.host.input(this, { type: 'clipboard', text: (await this.reader.read(length)).toString('latin1') })
        } else {
            throw new Refused(`sent something unknown (${type})`)
        }
    }

    /** Sends what changed, once the viewer has asked for it and is done with the last picture. */
    private async update (): Promise<void> {
        if (this.sending || !this.wanted || !this.frame || this.closed) {
            return
        }
        this.sending = true
        try {
            // A new picture or question during the sending gets its turn right after.
            while (await this.sendOne()) { /* again */ }
        } catch (error) {
            this.close(error instanceof Error ? error.message : String(error))
        } finally {
            this.sending = false
        }
    }

    /** False when there is nothing to send now. */
    private async sendOne (): Promise<boolean> {
        let { frame } = this
        const { wanted } = this
        if (!frame || !wanted || this.closed) {
            return false
        }
        if (frame.width !== this.size.width || frame.height !== this.size.height) {
            if (this.encodings.includes(ENCODING_DESKTOP_SIZE)) {
                this.size = { width: frame.width, height: frame.height }
                this.shown = null
                this.wanted = null
                await this.send([this.rectHead({ x: 0, y: 0, ...this.size }, ENCODING_DESKTOP_SIZE)])
                return true
            }
            frame = cut(frame, this.size)
        }
        const tiles = changedTiles(wanted === 'all' ? null : this.shown, frame)
        if (!tiles.length) {
            return false
        }
        this.wanted = null
        // For the whole picture, also when the viewer asks for other colors meanwhile.
        const { writer } = this
        const quality = this.encodings.includes(ENCODING_TIGHT) && this.format.bitsPerPixel >= 16 ? this.quality : null
        const parts: Buffer[] = []
        for (const rect of joinTiles(tiles, frame, (column, row) => quality !== null && isPhoto(frame, column, row))) {
            if (rect.photo) {
                parts.push(this.rectHead(rect, ENCODING_TIGHT), tightJpeg(await this.host.jpeg(frame, rect, jpegQuality(quality!))))
            } else if (this.encodings.includes(ENCODING_ZRLE)) {
                const data = await this.deflate.compress(zrleTiles(frame, rect, writer))
                const length = Buffer.alloc(4)
                length.writeUInt32BE(data.length)
                parts.push(this.rectHead(rect, ENCODING_ZRLE), length, data)
            } else {
                parts.push(this.rectHead(rect, ENCODING_RAW), encodeRaw(frame, rect, writer))
            }
        }
        this.shown = frame.pixels
        await this.send(parts, parts.length ? undefined : 0)
        return true
    }

    private rects = 0

    private rectHead (rect: Rect, encoding: number): Buffer {
        const head = Buffer.alloc(12)
        head.writeUInt16BE(rect.x, 0)
        head.writeUInt16BE(rect.y, 2)
        head.writeUInt16BE(rect.width, 4)
        head.writeUInt16BE(rect.height, 6)
        head.writeInt32BE(encoding, 8)
        this.rects++
        return head
    }

    /** One update with all rectangles made since the last; done when the network took it. */
    private send (parts: Buffer[], count = this.rects): Promise<void> {
        this.rects = 0
        const head = Buffer.alloc(4)
        head.writeUInt16BE(count, 2)
        const data = Buffer.concat([head, ...parts])
        return new Promise(resolve => {
            if (this.closed || this.socket.write(data)) {
                resolve()
                return
            }
            const done = () => {
                this.socket.off('drain', done)
                this.socket.off('close', done)
                resolve()
            }
            this.socket.on('drain', done)
            this.socket.on('close', done)
        })
    }
}
