// SFTPSession.download against an in-memory server whose file handles can seek
// (NexTerm's build of the SSH library): large files come in parts, a stopped
// download keeps the bytes of every part, a resumed one reads only the rest, and
// after a dropped link it goes on by itself.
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
import { DownloadState, SFTPSession } from '../src/session/sftp'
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
    failWith = 'custom { kind: Other, error: "Timeout" }'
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
                    throw new Error(this.failWith)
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
    kept = false
    private position = 0

    /** `stopped`: the download that kept its part, to go on with it. */
    constructor (private size: number, { stopped = null, positional = true }: { stopped?: FakeDownload|null, positional?: boolean } = {}) {
        this.part = stopped?.part ?? new Uint8Array(size)
        this.done = stopped?.done ?? 0
        this.positional = positional
    }

    private positional: boolean

    getName () { return 'sdk.tar.gz' }
    getSize () { return this.size }
    getCompletedBytes () { return this.done }
    isCancelled () { return this.cancelled }
    canWriteAt () { return this.positional }
    cancel () { this.cancelled = true; this.closed = true }
    close () { this.closed = true }
    async saved () { /* renamed */ }
    keepPart () { this.kept = true; this.cancel() }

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

    it('keeps the bytes of every part when it stops, and a resume reads only the rest', async () => {
        const { server, session } = setUp()
        server.failAfter = 5 * MB
        const first = new FakeDownload(source.length)
        const state: DownloadState = { missing: [] }
        await expect(session.download(remotePath, first as any, { keepPart: true, state })).rejects.toThrow('Timeout')
        expect(first.kept).toBe(true)
        // All that was served counts, not only the first part
        expect(first.done).toBeGreaterThanOrEqual(5 * MB)
        expect(state.missing.reduce((sum, { start, end }) => sum + end - start, 0)).toBe(source.length - first.done)

        server.failAfter = Infinity
        server.served = 0
        const resumed = new FakeDownload(source.length, { stopped: first })
        await session.download(remotePath, resumed as any, { keepPart: true, state })
        expect(server.served).toBe(source.length - first.done)
        expect(firstDifference(resumed.part, source)).toBe(-1)
        expect(resumed.done).toBe(source.length)
    })

    it('goes on by itself after a dropped link, with the session the reconnect brought', async () => {
        for (const positional of [true, false]) {
            const { server, session } = setUp()
            const again = setUp()
            server.failAfter = 3 * MB
            again.server.failAfter = 2 * MB
            const last = setUp()
            const sessions = [again.session, last.session]
            const download = new FakeDownload(source.length, { positional })
            await session.download(remotePath, download as any, { keepPart: true, goOn: async () => sessions.shift()! })
            expect(sessions).toHaveLength(0)
            expect(firstDifference(download.part, source)).toBe(-1)
            expect(download.closed && !download.cancelled).toBe(true)
            // Nothing is read twice
            expect(server.served + again.server.served + last.server.served).toBe(source.length)
        }
    })

    it('goes on with a small file, which is written in order at first', async () => {
        const { server, session } = setUp()
        const again = setUp()
        const small = source.slice(0, MB + 11)
        server.files.set(remotePath, small)
        again.server.files.set(remotePath, small)
        server.failAfter = MB / 2
        const download = new FakeDownload(small.length)
        await session.download(remotePath, download as any, { goOn: async () => again.session })
        expect(firstDifference(download.part, small)).toBe(-1)
        expect(again.server.served).toBe(small.length - MB / 2)
    })

    it('does not go on when the server refuses, when told to give up, or after a cancel', async () => {
        const refused = setUp()
        refused.server.files.set(remotePath, source.slice(0, source.length - 5000))
        const goOn = jest.fn(async () => refused.session)
        await expect(refused.session.download(remotePath, new FakeDownload(source.length) as any, { goOn })).rejects.toThrow('the server ended the file early')
        expect(goOn).not.toHaveBeenCalled()

        const { server, session } = setUp()
        server.failAfter = MB
        const givenUp = new FakeDownload(source.length)
        await expect(session.download(remotePath, givenUp as any, { keepPart: true, goOn: async () => null })).rejects.toThrow('Timeout')
        expect(givenUp.kept).toBe(true)

        server.served = 0
        const cancelled = new FakeDownload(source.length)
        await session.download(remotePath, cancelled as any, { keepPart: true, goOn: async () => { cancelled.cancel(); return null } })
        expect(cancelled.kept).toBe(false)
    })

    it('notices at once that the connection ended, without waiting for answers', async () => {
        const { server, session } = setUp()
        server.stat = () => new Promise<never>(() => null)
        const asked = session.stat(remotePath)
        server.closed$.next()
        await expect(asked).rejects.toThrow('The connection was lost')
        await expect(session.stat(remotePath)).rejects.toThrow('The connection was lost')
        expect(session.alive).toBe(false)
    })

    it('goes on after any error once the session is gone', async () => {
        const { server, session } = setUp()
        const again = setUp()
        server.failAfter = MB
        server.failWith = 'something the library says'
        const download = new FakeDownload(source.length)
        await expect(session.download(remotePath, download as any, { goOn: async () => again.session })).rejects.toThrow('something the library says')
        server.served = 0
        server.closed$.next()
        const second = new FakeDownload(source.length)
        await session.download(remotePath, second as any, { goOn: async () => again.session })
        expect(firstDifference(second.part, source)).toBe(-1)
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
            expect(stopped.kept).toBe(false)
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
