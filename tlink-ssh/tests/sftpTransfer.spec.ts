import { copyToDownload, downloadStoppedMessage, transferErrorText, transferSize, uploadStoppedMessage } from '../src/sftpTransfer'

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
            'Downloading sdk-all-6.5.34.tar.gz stopped at 69.5 MB of 309.5 MB: timeout. The partial file was removed; download it again to try again.',
        )
        expect(uploadStoppedMessage('config.txt', { done: 1200, total: 4000 }, new Error('Channel closed.'))).toBe(
            'Uploading config.txt stopped at 1.2 kB of 4.0 kB: channel closed. Upload it again to try again.',
        )
        expect(uploadStoppedMessage('folder', { done: 0, total: 0 }, 'Permission denied')).toBe('Uploading folder stopped: permission denied. Upload it again to try again.')
    })

    it('keeps the reason to one clean line', () => {
        expect(transferErrorText(new Error('Error: SFTP error: No such file\n    at read'))).toBe('SFTP error: No such file')
        expect(transferErrorText(new Error(''))).toBe('no reason given')
        expect(transferErrorText(undefined)).toBe('no reason given')
    })

    it('writes sizes as the panel lists them', () => {
        expect(transferSize(512)).toBe('512 B')
        expect(transferSize(246_100)).toBe('246.1 kB')
        expect(transferSize(309_520_000)).toBe('309.5 MB')
        expect(transferSize(2_500_000_000)).toBe('2.50 GB')
    })
})
