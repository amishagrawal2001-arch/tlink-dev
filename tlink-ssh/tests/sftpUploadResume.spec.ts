// SFTPSession.upload against an in-memory server: a stopped upload keeps its
// partial file, a Retry appends the rest, and a server that ignores "append"
// is caught by the size check.
import { Subject } from 'rxjs'

jest.mock('tlink-core', () => ({ LogService: class { }, FileUpload: class { }, FileDownload: class { } }), { virtual: true })
jest.mock('russh', () => ({
    OPEN_READ: 1, OPEN_WRITE: 2, OPEN_APPEND: 4, OPEN_CREATE: 8, OPEN_TRUNCATE: 16,
    SFTPFileType: { File: 0, Directory: 1, Symlink: 2 },
}), { virtual: true })

// eslint-disable-next-line import/first
import { PartialUploadMismatch, SFTPSession } from '../src/session/sftp'

const OPEN_WRITE = 2, OPEN_APPEND = 4, OPEN_CREATE = 8, OPEN_TRUNCATE = 16

class FakeServer {
    files = new Map<string, Uint8Array>()
    links = new Set<string>()
    /** Like a server that writes at the offset sent even for a file opened to append. */
    ignoreAppend = false
    /** Writes fail once this many bytes have gone through (a dropped link). */
    failAfter = Infinity
    written = 0
    closed$ = new Subject<void>()

    async stat (p: string) {
        const data = this.files.get(p)
        if (!data) {
            throw new Error('No such file')
        }
        return { type: this.links.has(p) ? 2 : 0, permissions: 0o644, size: data.length, mtime: 0 }
    }

    async readlink (p: string) {
        if (!this.links.has(p)) {
            throw new Error('Not a link')
        }
        return '/elsewhere'
    }

    async removeFile (p: string) {
        this.files.delete(p)
    }

    async rename (from: string, to: string) {
        this.files.set(to, this.files.get(from)!)
        this.files.delete(from)
    }

    async chmod () { /* not tracked */ }

    async open (p: string, mode: number) {
        if (!this.files.has(p)) {
            if (!(mode & OPEN_CREATE)) {
                throw new Error('No such file')
            }
            this.files.set(p, new Uint8Array(0))
        }
        if (mode & OPEN_TRUNCATE) {
            this.files.set(p, new Uint8Array(0))
        }
        // russh sends each write at its own running offset, from 0
        let offset = 0
        return {
            writeAll: async (chunk: Uint8Array) => {
                if (!(mode & OPEN_WRITE)) {
                    throw new Error('Not open for writing')
                }
                if (this.written + chunk.length > this.failAfter) {
                    throw new Error('custom { kind: Other, error: "Timeout" }')
                }
                this.written += chunk.length
                const old = this.files.get(p)!
                const at = mode & OPEN_APPEND && !this.ignoreAppend ? old.length : offset
                const next = new Uint8Array(Math.max(old.length, at + chunk.length))
                next.set(old)
                next.set(chunk, at)
                this.files.set(p, next)
                offset += chunk.length
            },
            read: async () => new Uint8Array(0),
            shutdown: async () => { /* nothing to flush */ },
        }
    }
}

/** A local file: reads in chunks, can start in the middle like ElectronFileUpload. */
class FakeUpload {
    done = 0
    cancelled = false
    private position = 0

    constructor (private data: Uint8Array, private modifiedTime = 1000, private chunk = 1000) { }

    getName () { return 'image.bin' }
    getSize () { return this.data.length }
    getModifiedTime () { return this.modifiedTime }
    getLocalPath () { return '/local/image.bin' }
    getCompletedBytes () { return this.done }
    isCancelled () { return this.cancelled }
    cancel () { this.cancelled = true }
    close () { /* nothing open */ }

    async startAt (offset: number) {
        this.position = offset
        this.done = offset
        return true
    }

    async read () {
        const part = this.data.slice(this.position, this.position + this.chunk)
        this.position += part.length
        this.done += part.length
        return part
    }
}

const logger = { debug: () => null, info: () => null, warn: () => null }
const injector = { get: () => ({ create: () => logger }) }
const source = Uint8Array.from({ length: 10_000 }, (_, i) => i * 7 % 251)
const target = '/home/lab/image.bin'
const partial = target + '.tlink-upload'

function setUp () {
    const server = new FakeServer()
    const session = new SFTPSession(server as any, injector as any)
    return { server, session }
}

/** An upload that stops after 4,000 bytes, keeping its partial file. */
async function stoppedUpload (server: FakeServer, session: SFTPSession) {
    server.failAfter = 4000
    await expect(session.upload(target, new FakeUpload(source) as any, { keepPartial: true })).rejects.toThrow('Timeout')
    server.failAfter = Infinity
}

describe('upload resume', () => {
    it('keeps the partial file and appends the rest on a Retry', async () => {
        const { server, session } = setUp()
        await stoppedUpload(server, session)
        expect(server.files.get(partial)?.length).toBe(4000)
        expect(server.files.has(target)).toBe(false)

        const retry = new FakeUpload(source)
        const offset = await session.uploadResumeOffset(target, retry as any, { size: source.length, modifiedTime: 1000 })
        expect(offset).toBe(4000)
        await retry.startAt(offset)
        server.written = 0
        await session.upload(target, retry as any, { resumeAt: offset, keepPartial: true })

        expect(server.written).toBe(6000)
        expect(server.files.get(target)).toEqual(source)
        expect(server.files.has(partial)).toBe(false)
    })

    it('starts over when the local file changed, the partial is gone, or it is a link', async () => {
        const { server, session } = setUp()
        await stoppedUpload(server, session)
        const earlier = { size: source.length, modifiedTime: 1000 }

        expect(await session.uploadResumeOffset(target, new FakeUpload(source, 2000) as any, earlier)).toBe(0)
        expect(await session.uploadResumeOffset(target, new FakeUpload(source.slice(1)) as any, earlier)).toBe(0)
        expect(await session.uploadResumeOffset(target, new FakeUpload(source) as any, { ...earlier, modifiedTime: null })).toBe(0)

        server.links.add(partial)
        expect(await session.uploadResumeOffset(target, new FakeUpload(source) as any, earlier)).toBe(0)
        server.links.clear()

        server.files.delete(partial)
        expect(await session.uploadResumeOffset(target, new FakeUpload(source) as any, earlier)).toBe(0)
    })

    it('catches a server that ignores append, and deletes the partial file', async () => {
        const { server, session } = setUp()
        await stoppedUpload(server, session)
        server.ignoreAppend = true

        const retry = new FakeUpload(source)
        await retry.startAt(4000)
        const result = session.upload(target, retry as any, { resumeAt: 4000, keepPartial: true })
        await expect(result).rejects.toThrow(PartialUploadMismatch)
        await expect(result).rejects.toThrow('it has 6000 of 10000 bytes')
        expect(server.files.has(partial)).toBe(false)
        expect(server.files.has(target)).toBe(false)
    })

    it('only renames when all of it had arrived (the link dropped before the rename)', async () => {
        const { server, session } = setUp()
        const rename = server.rename.bind(server)
        server.rename = async () => { throw new Error('custom { kind: Other, error: "Timeout" }') }
        await expect(session.upload(target, new FakeUpload(source) as any, { keepPartial: true })).rejects.toThrow('Timeout')
        server.rename = rename
        server.written = 0

        const retry = new FakeUpload(source)
        const offset = await session.uploadResumeOffset(target, retry as any, { size: source.length, modifiedTime: 1000 })
        expect(offset).toBe(source.length)
        await retry.startAt(offset)
        await session.upload(target, retry as any, { resumeAt: offset, keepPartial: true })
        expect(server.written).toBe(0)
        expect(server.files.get(target)).toEqual(source)
        expect(server.files.has(partial)).toBe(false)
    })

    it('deletes the partial file when not asked to keep it, and on cancel', async () => {
        const { server, session } = setUp()
        server.failAfter = 4000
        await expect(session.upload(target, new FakeUpload(source) as any)).rejects.toThrow('Timeout')
        await new Promise(resolve => setImmediate(resolve))
        expect(server.files.has(partial)).toBe(false)

        server.failAfter = Infinity
        const cancelled = new FakeUpload(source)
        cancelled.read = async () => {
            cancelled.cancel()
            throw new Error('file closed')
        }
        await session.upload(target, cancelled as any, { keepPartial: true })
        await new Promise(resolve => setImmediate(resolve))
        expect(server.files.has(partial)).toBe(false)
    })

    it('replaces an existing file only once the upload is complete', async () => {
        const { server, session } = setUp()
        server.files.set(target, Uint8Array.of(1, 2, 3))
        await stoppedUpload(server, session)
        expect(server.files.get(target)).toEqual(Uint8Array.of(1, 2, 3))

        const retry = new FakeUpload(source)
        await retry.startAt(4000)
        await session.upload(target, retry as any, { resumeAt: 4000, keepPartial: true })
        expect(server.files.get(target)).toEqual(source)
    })
})
