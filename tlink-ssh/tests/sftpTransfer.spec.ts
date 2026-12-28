import { FruitlessLimit, JobLimit, copyRangesToDownload, copyToDownload, isLinkError, missingRanges, splitRange, downloadStoppedMessage, modeString, timeLeft, transferDetail, transferErrorText, transferSize, uploadStoppedMessage } from '../src/sftpTransfer'
import { firstDifference } from './firstDifference'

/** A remote file read in chunks; `fail` makes the read after `failAfter` chunks reject. */
function reader (chunks: number[], options: { fail?: Error, failAfter?: number } = {}) {
    let next = 0
    return {
        reads: () => next,
        read: async (): Promise<Uint8Array> => {
            if (options.fail && next === options.failAfter) {
                next++
                throw options.fail
            }
            const size = chunks[next++] ?? 0
            return new Uint8Array(size)
        },
    }
}

function download (size: number) {
    let done = 0
    let cancelled = false
    return {
        write: async (chunk: Uint8Array) => { done += chunk.length },
        isCancelled: () => cancelled,
        cancel: () => { cancelled = true },
        getSize: () => size,
        getCompletedBytes: () => done,
    }
}

describe('copyToDownload', () => {
    it('copies the whole file', async () => {
        const transfer = download(600)
        await copyToDownload(reader([256, 256, 88]), transfer)
        expect(transfer.getCompletedBytes()).toBe(600)
    })

    it('counts the bytes itself: a folder\'s file keeps no count of its own', async () => {
        const transfer = { ...download(600), getCompletedBytes: () => 0 }
        await copyToDownload(reader([256, 256, 88]), transfer)
        const short = { ...download(1000), getCompletedBytes: () => 0 }
        await expect(copyToDownload(reader([256, 256]), short)).rejects.toThrow('the server ended the file early')
    })

    it('throws when the file ends before its size', async () => {
        const transfer = download(1000)
        await expect(copyToDownload(reader([256, 256]), transfer)).rejects.toThrow('the server ended the file early')
        expect(transfer.getCompletedBytes()).toBe(512)
    })

    it('takes the end as it comes when the size is unknown', async () => {
        const transfer = download(0)
        await copyToDownload(reader([10]), transfer)
        expect(transfer.getCompletedBytes()).toBe(10)
    })

    it('passes a read error on', async () => {
        const transfer = download(1000)
        await expect(copyToDownload(reader([256, 256, 256], { fail: new Error('Timeout'), failAfter: 2 }), transfer)).rejects.toThrow('Timeout')
        expect(transfer.getCompletedBytes()).toBe(512)
    })

    it('stops without an error on a cancel', async () => {
        const transfer = download(1000)
        const source = reader([256, 256, 256])
        const write = transfer.write
        transfer.write = async chunk => {
            await write(chunk)
            transfer.cancel()
        }
        await copyToDownload(source, transfer)
        expect(source.reads()).toBe(1)
    })
})

describe('messages', () => {
    it('says where a download stopped, why, and what was done with the part', () => {
        expect(downloadStoppedMessage('sdk-all-6.5.34.tar.gz', { done: 69_457_920, total: 309_520_000 }, new Error('Timeout'))).toBe(
            'Downloading sdk-all-6.5.34.tar.gz stopped at 69.5 MB of 309.5 MB: no answer from the server (timed out). The partial file was removed; download it again to try again.',
        )
        expect(downloadStoppedMessage('sdk-all-6.5.34.tar.gz', { done: 69_457_920, total: 309_520_000, next: 'Retry goes on from where it stopped.' }, new Error('Timeout'))).toBe(
            'Downloading sdk-all-6.5.34.tar.gz stopped at 69.5 MB of 309.5 MB: no answer from the server (timed out). Retry goes on from where it stopped.',
        )
        expect(uploadStoppedMessage('config.txt', { done: 1200, total: 4000 }, new Error('Channel closed.'))).toBe(
            'Uploading config.txt stopped at 1.2 kB of 4.0 kB: the connection was lost. Upload it again to try again.',
        )
        expect(uploadStoppedMessage('folder', { done: 0, total: 0 }, 'Permission denied')).toBe('Uploading folder stopped: permission denied. Upload it again to try again.')
    })

    it('keeps the reason to one clean line', () => {
        expect(transferErrorText(new Error('Error: SFTP error: No such file\n    at read'))).toBe('SFTP error: No such file')
        expect(transferErrorText(new Error(''))).toBe('no reason given')
        expect(transferErrorText(undefined)).toBe('no reason given')
    })

    it('says what a dropped connection means', () => {
        // As the SSH library reported it when the link dropped mid-download
        expect(transferErrorText(new Error('custom { kind: Other, error: "Timeout" }'))).toBe('no answer from the server (timed out)')
        expect(transferErrorText(new Error('Kind(ConnectionReset)'))).toBe('kind(ConnectionReset)')
        expect(transferErrorText(new Error('Custom { kind: ConnectionReset }'))).toBe('the connection was lost')
        expect(transferErrorText(new Error('Disconnected'))).toBe('the connection was lost')
        expect(transferErrorText(new Error('Channel closed'))).toBe('the connection was lost')
        // A listing on a session that had dropped
        expect(transferErrorText(new Error('UnexpectedBehavior("session closed")'))).toBe('the connection was lost')
        expect(transferErrorText(new Error('custom { kind: Other, error: "Permission denied" }'))).toBe('permission denied')
    })

    it('writes sizes as the panel lists them', () => {
        expect(transferSize(512)).toBe('512 B')
        expect(transferSize(246_100)).toBe('246.1 kB')
        expect(transferSize(309_520_000)).toBe('309.5 MB')
        expect(transferSize(2_500_000_000)).toBe('2.50 GB')
    })
})

describe('progress line', () => {
    it('says how far, how fast and how long', () => {
        expect(transferDetail({ done: 69_457_920, total: 309_520_000 }, 300_000)).toBe('69.5 MB of 309.5 MB · 300.0 kB/s · 13 min left')
        expect(transferDetail({ done: 1_000_000, total: 2_000_000 }, 0)).toBe('1.0 MB of 2.0 MB')
        expect(transferDetail({ done: 4096, total: 0 }, 2048)).toBe('4.1 kB · 2.0 kB/s')
    })

    it('rounds the time left', () => {
        expect(timeLeft(1000, 100)).toBe('10 s left')
        expect(timeLeft(90_000, 1000)).toBe('2 min left')
        expect(timeLeft(7_500_000, 1000)).toBe('2 h 5 min left')
        expect(timeLeft(100, 0)).toBeNull()
        expect(timeLeft(0, 100)).toBeNull()
    })
})

describe('modeString', () => {
    it('writes permissions as ls -l does', () => {
        expect(modeString(0o755, 'directory')).toBe('drwxr-xr-x')
        expect(modeString(0o644, 'file')).toBe('-rw-r--r--')
        expect(modeString(0o777, 'symlink')).toBe('lrwxrwxrwx')
        expect(modeString(0o4750, 'file')).toBe('-rwsr-x---')
        expect(modeString(0o2640, 'file')).toBe('-rw-r-S---')
        expect(modeString(0o1777, 'directory')).toBe('drwxrwxrwt')
        expect(modeString(0o1776, 'directory')).toBe('drwxrwxrwT')
    })
})

describe('JobLimit', () => {
    const tick = () => new Promise(resolve => setImmediate(resolve))

    function gate () {
        let open!: () => void
        let fail!: (error: Error) => void
        const promise = new Promise<void>((resolve, reject) => { open = resolve; fail = reject })
        return { promise, open, fail }
    }

    it('runs at most the limit at once, in order', async () => {
        const limit = new JobLimit(2)
        const gates = [gate(), gate(), gate(), gate()]
        const started: number[] = []
        const jobs = gates.map((g, i) => limit.run(async () => {
            started.push(i)
            await g.promise
            return i
        }))
        await tick()
        expect(started).toEqual([0, 1])
        gates[1].open()
        await tick()
        expect(started).toEqual([0, 1, 2])
        gates[0].open()
        gates[2].open()
        gates[3].open()
        expect(await Promise.all(jobs)).toEqual([0, 1, 2, 3])
    })

    it('after a failure, fails the waiting jobs without running them and lets running ones finish', async () => {
        const limit = new JobLimit(2)
        const [first, second] = [gate(), gate()]
        const ran: string[] = []
        const a = limit.run(async () => { await first.promise; ran.push('a') })
        const b = limit.run(async () => { await second.promise; ran.push('b') })
        const c = limit.run(async () => { ran.push('c') })
        const d = limit.run(async () => { ran.push('d') })
        await tick()
        first.fail(new Error('the connection was lost'))
        await expect(a).rejects.toThrow('the connection was lost')
        await expect(c).rejects.toThrow('the connection was lost')
        await expect(d).rejects.toThrow('the connection was lost')
        expect(limit.failed).toBe(true)
        second.open()
        await b
        expect(ran).toEqual(['b'])
        await expect(limit.run(async () => 'late')).rejects.toThrow('the connection was lost')
    })
})

describe('going on after a dropped link', () => {
    it('tells a dropped link from a refusal', () => {
        for (const text of ['Custom { kind: Other, error: "Timeout" }', 'custom { kind: ConnectionReset, error: "Connection reset by peer" }', 'Error: channel closed', 'BrokenPipe', 'session closed',
            // As the SSH library words them, each for another moment
            'Disconnect', 'HUP', 'SendError', 'RecvError', 'ChannelClosed', 'ConnectionTimeout', 'KeepaliveTimeout', 'InactivityTimeout', 'Elapsed(())',
            'IO(Os { code: 32, kind: BrokenPipe, message: "Broken pipe" })', 'IO(Os { code: 54, kind: ConnectionReset, message: "Connection reset by peer" })', 'IO("Broken pipe (os error 32)")',
            'IO(Os { code: 51, kind: NetworkUnreachable, message: "Network is unreachable" })', 'UnexpectedBehavior("RecvError: channel closed")']) {
            expect([text, isLinkError(new Error(text))]).toEqual([text, true])
        }
        for (const text of ['No such file', 'Permission denied', 'ChannelOpenFailure(AdministrativelyProhibited)', 'RequestDenied', 'SubsystemRefused', 'disconnect.txt: No such file', 'the server ended the file early', 'ENOSPC: no space left on device, write', '']) {
            expect([text, isLinkError(new Error(text))]).toEqual([text, false])
        }
    })

    it('gives up after goes that brought nothing, and counts anew after one that did', () => {
        const limit = new FruitlessLimit(3)
        expect([limit.again(0), limit.again(0), limit.again(0)]).toEqual([true, true, true])
        expect(limit.again(500)).toBe(true)
        expect([limit.again(500), limit.again(500), limit.again(500)]).toEqual([true, true, false])
    })
})

describe('upload stopped message', () => {
    it('ends with what Retry does', () => {
        expect(uploadStoppedMessage('image.bin', { done: 4000, total: 10000, next: 'Retry goes on from there.' }, new Error('custom { kind: Other, error: "Timeout" }')))
            .toBe('Uploading image.bin stopped at 4.0 kB of 10.0 kB: no answer from the server (timed out). Retry goes on from there.')
    })
})

describe('reading a download in parts', () => {
    const MB = 1024 * 1024

    it('splits into up to max parts of at least minPart bytes', () => {
        expect(splitRange(0, 10 * MB, { max: 4, minPart: 2 * MB })).toEqual([
            { start: 0, end: 2.5 * MB }, { start: 2.5 * MB, end: 5 * MB }, { start: 5 * MB, end: 7.5 * MB }, { start: 7.5 * MB, end: 10 * MB },
        ])
        expect(splitRange(0, 5 * MB, { max: 4, minPart: 2 * MB })).toEqual([{ start: 0, end: 2.5 * MB }, { start: 2.5 * MB, end: 5 * MB }])
        expect(splitRange(1000, 3 * MB, { max: 4, minPart: 2 * MB })).toEqual([{ start: 1000, end: 3 * MB }])
        expect(splitRange(7, 7, { max: 4, minPart: 2 * MB })).toEqual([{ start: 7, end: 7 }])
        const odd = splitRange(3, 9 * MB + 5, { max: 4, minPart: 2 * MB })
        expect(odd[0].start).toBe(3)
        expect(odd.at(-1)!.end).toBe(9 * MB + 5)
        odd.slice(1).forEach((r, i) => expect(r.start).toBe(odd[i].end))
    })

    it('knows what is still missing, in every part', () => {
        const ranges = [{ start: 100, end: 200 }, { start: 200, end: 300 }, { start: 300, end: 400 }]
        expect(missingRanges(ranges, [100, 100, 100])).toEqual([])
        expect(missingRanges(ranges, [100, 40, 100])).toEqual([{ start: 240, end: 300 }])
        expect(missingRanges(ranges, [10, 100, 0])).toEqual([{ start: 110, end: 200 }, { start: 300, end: 400 }])
        expect(missingRanges(ranges, [])).toEqual(ranges)
    })

    /** A remote file of `size` bytes (each byte its position mod 251), read by handles that can seek. */
    function remote (size: number, { failAfter = Infinity, shortBy = 0 } = {}) {
        let served = 0
        let opened = 0
        return {
            opened: () => opened,
            open: async () => {
                opened++
                let position = 0
                return {
                    seek: async (p: number) => { position = p; return true },
                    read: async (max: number) => {
                        if (served >= failAfter) {
                            throw new Error('custom { kind: Other, error: "Timeout" }')
                        }
                        const n = Math.max(0, Math.min(max, size - shortBy - position))
                        const chunk = Uint8Array.from({ length: n }, (_, i) => (position + i) % 251)
                        position += n
                        served += n
                        return chunk
                    },
                }
            },
        }
    }

    function target (size: number) {
        const data = new Uint8Array(size)
        let cancelled = false
        return {
            data,
            cancel: () => { cancelled = true },
            isCancelled: () => cancelled,
            writeAt: async (chunk: Uint8Array, position: number) => { data.set(chunk, position) },
        }
    }

    const expected = (size: number) => Uint8Array.from({ length: size }, (_, i) => i % 251)

    it('puts every part where it belongs', async () => {
        const size = 9 * MB + 12345
        const source = remote(size)
        const out = target(size)
        const ranges = splitRange(0, size, { max: 4, minPart: 2 * MB })
        const done: number[] = []
        await copyRangesToDownload(source.open, out, { ranges, done })
        expect(source.opened()).toBe(4)
        expect(firstDifference(out.data, expected(size))).toBe(-1)
        expect(missingRanges(ranges, done)).toEqual([])
    })

    it('stops every part on the first failure and throws it', async () => {
        const size = 8 * MB
        const out = target(size)
        const ranges = splitRange(0, size, { max: 4, minPart: 2 * MB })
        const done: number[] = []
        await expect(copyRangesToDownload(remote(size, { failAfter: 3 * MB }).open, out, { ranges, done })).rejects.toThrow('Timeout')
        expect(done.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(3 * MB + 4 * 256 * 1024)
        const missing = missingRanges(ranges, done)
        expect(missing.length).toBeGreaterThan(0)
        // Everything outside the missing ranges arrived
        const whole = expected(size)
        missing.forEach(({ start, end }) => out.data.set(whole.slice(start, end), start))
        expect(firstDifference(out.data, whole)).toBe(-1)
    })

    it('fails when the server ends the file early', async () => {
        const size = 8 * MB
        await expect(copyRangesToDownload(remote(size, { shortBy: 1000 }).open, target(size), { ranges: splitRange(0, size, { max: 4, minPart: 2 * MB }), done: [] }))
            .rejects.toThrow('the server ended the file early')
    })

    it('stops without an error on a cancel', async () => {
        const size = 8 * MB
        const out = target(size)
        const write = out.writeAt
        out.writeAt = async (chunk, position) => { await write(chunk, position); out.cancel() }
        const done: number[] = []
        await copyRangesToDownload(remote(size).open, out, { ranges: splitRange(0, size, { max: 4, minPart: 2 * MB }), done })
        expect(done.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(4 * 256 * 1024)
    })

    it('expects only the rest of a resumed download', async () => {
        const transfer = download(1000)
        await copyToDownload(reader([256, 144]), transfer, 400)
        await expect(copyToDownload(reader([256]), download(1000), 400)).rejects.toThrow('the server ended the file early')
    })
})
