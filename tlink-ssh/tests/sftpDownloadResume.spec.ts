// SFTPSession.download against an in-memory server whose file handles can seek
// (NexTerm's build of the SSH library): large files come in parts, a stopped
// download keeps the bytes it got whole, and a resumed one reads only the rest.
import { Subject } from 'rxjs'

jest.mock('tlink-core', () => ({ LogService: class { }, FileUpload: class { }, FileDownload: class { } }), { virtual: true })
jest.mock('russh', () => ({
    OPEN_READ: 1, OPEN_WRITE: 2, OPEN_APPEND: 4, OPEN_CREATE: 8, OPEN_TRUNCATE: 16,
    SFTPFileType: { File: 0, Directory: 1, Symlink: 2 },
    // Only its prototype matters: SFTPSession.canSeek looks for seek there
    SFTPFile: class { async seek () { return 0 } },
}), { virtual: true })

// eslint-disable-next-line import/first
import * as russh from 'russh'
// eslint-disable-next-line import/first
import { SFTPSession } from '../src/session/sftp'
// eslint-disable-next-line import/first
import { firstDifference } from './firstDifference'

const MB = 1024 * 1024

class FakeServer {
    files = new Map<string, Uint8Array>()
    closed$ = new Subject<void>()
    opened = 0
    served = 0
    /** Reads fail once this many bytes have gone out (a dropped link). */
    failAfter = Infinity
    canSeek = true

    async stat (p: string) {
        return { type: 0, permissions: 0o644, size: this.files.get(p)!.length, mtime: 1 }
    }

    async open (p: string) {
        this.opened++
        const data = this.files.get(p)!
        let position = 0
        const handle: Record<string, unknown> = {
            read: async (max: number) => {
                if (this.served >= this.failAfter) {
                    throw new Error('custom { kind: Other, error: "Timeout" }')
                }
                const chunk = data.slice(position, position + Math.min(max, 256 * 1024))
                position += chunk.length
                this.served += chunk.length
                return chunk
            },
            shutdown: async () => { /* nothing to flush */ },
        }
        if (this.canSeek) {
            handle.seek = async (p: number) => { position = p; return p }
        }
        return handle
    }
}

/** A local download: a .part in memory, written in order or at positions. */
class FakeDownload {
    part: Uint8Array
    done = 0
    cancelled = false
    closed = false
    kept: number|null = null
    private position: number

    constructor (private size: number, earlier: Uint8Array|null = null, private positional = true) {
        this.part = new Uint8Array(size)
        if (earlier) {
            this.part.set(earlier)
            this.done = earlier.length
        }
        this.position = this.done
    }

    getName () { return 'sdk.tar.gz' }
    getSize () { return this.size }
    getCompletedBytes () { return this.done }
    isCancelled () { return this.cancelled }
    canWriteAt () { return this.positional }
    cancel () { this.cancelled = true; this.closed = true }
    close () { this.closed = true }
    async saved () { /* renamed */ }
    keepPart (goodBytes: number) { this.kept = goodBytes; this.cancel() }

    async write (chunk: Uint8Array) {
        this.part.set(chunk, this.position)
        this.position += chunk.length
        this.done += chunk.length
    }

    async writeAt (chunk: Uint8Array, position: number) {
        this.part.set(chunk, position)
        this.done += chunk.length
    }
}

const logger = { debug: () => null, info: () => null, warn: () => null }
const injector = { get: () => ({ create: () => logger }) }
const remotePath = '/var/tmp/sdk.tar.gz'
const source = Uint8Array.from({ length: 9 * MB + 777 }, (_, i) => i * 13 % 251)

function setUp () {
    const server = new FakeServer()
    server.files.set(remotePath, source)
    return { server, session: new SFTPSession(server as any, injector as any) }
}

describe('download in parts and resume', () => {
    it('reads a large file in 4 parts side by side', async () => {
        const { server, session } = setUp()
        const download = new FakeDownload(source.length)
        await session.download(remotePath, download as any, { keepPart: true })
        expect(server.opened).toBe(4)
        expect(firstDifference(download.part, source)).toBe(-1)
        expect(download.closed && !download.cancelled).toBe(true)
    })

    it('keeps the bytes whole from the start when it stops, and a resume reads only the rest', async () => {
        const { server, session } = setUp()
        server.failAfter = 5 * MB
        const first = new FakeDownload(source.length)
        await expect(session.download(remotePath, first as any, { keepPart: true })).rejects.toThrow('Timeout')
        expect(first.kept).not.toBeNull()
        const kept = first.kept!
        expect(kept).toBeGreaterThan(0)
        expect(kept).toBeLessThan(source.length)
        expect(firstDifference(first.part.slice(0, kept), source.slice(0, kept))).toBe(-1)

        server.failAfter = Infinity
        server.served = 0
        const resumed = new FakeDownload(source.length, first.part.slice(0, kept))
        await session.download(remotePath, resumed as any, { keepPart: true })
        expect(server.served).toBe(source.length - kept)
        expect(firstDifference(resumed.part, source)).toBe(-1)
    })

    it('goes on in order when the download can only be written in order', async () => {
        const { server, session } = setUp()
        server.failAfter = 3 * MB
        const first = new FakeDownload(source.length, null, false)
        await expect(session.download(remotePath, first as any, { keepPart: true })).rejects.toThrow('Timeout')
        expect(server.opened).toBe(1)
        expect(first.kept).toBe(3 * MB)

        server.failAfter = Infinity
        const resumed = new FakeDownload(source.length, first.part.slice(0, first.kept!), false)
        await session.download(remotePath, resumed as any)
        expect(firstDifference(resumed.part, source)).toBe(-1)
    })

    it('without seek in the SSH library: one handle, and a stop keeps nothing', async () => {
        const proto = (russh as any).SFTPFile.prototype
        const seek = proto.seek
        delete proto.seek
        try {
            expect(SFTPSession.canSeek).toBe(false)
            const { server, session } = setUp()
            server.canSeek = false
            const whole = new FakeDownload(source.length)
            await session.download(remotePath, whole as any, { keepPart: true })
            expect(server.opened).toBe(1)
            expect(firstDifference(whole.part, source)).toBe(-1)

            server.failAfter = server.served + MB
            const stopped = new FakeDownload(source.length)
            await expect(session.download(remotePath, stopped as any, { keepPart: true })).rejects.toThrow('Timeout')
            expect(stopped.kept).toBeNull()
            expect(stopped.cancelled).toBe(true)
        } finally {
            proto.seek = seek
        }
    })

    it('throws when the server ends the file early, in parts too', async () => {
        const { server, session } = setUp()
        server.files.set(remotePath, source.slice(0, source.length - 5000))
        const download = new FakeDownload(source.length)
        await expect(session.download(remotePath, download as any)).rejects.toThrow('the server ended the file early')
        expect(download.cancelled).toBe(true)
    })
})
