/* eslint-disable @typescript-eslint/no-unused-vars */
import { Subject, Observable } from 'rxjs'
import { posix as posixPath } from 'path'
import { Injector } from '@angular/core'
import { FileDownload, FileUpload, Logger, LogService } from 'tlink-core'
import * as russh from 'russh'
import { ByteRange, copyRangesToDownload, copyToDownload, goodPrefix, READ_CHUNK, splitRange } from '../sftpTransfer'

export interface SFTPFile {
    name: string
    fullPath: string
    isDirectory: boolean
    isSymlink: boolean
    mode: number
    size: number
    modified: Date
}

export class SFTPFileHandle {
    position = 0

    constructor (
        private inner: russh.SFTPFile|null,
    ) { }

    async read (max = READ_CHUNK): Promise<Uint8Array> {
        if (!this.inner) {
            return Promise.resolve(new Uint8Array(0))
        }
        return this.inner.read(max)
    }

    /** Moves to a byte: the next read or write starts there. False when the SSH library can't (see SFTPSession.canSeek). */
    async seek (position: number): Promise<boolean> {
        const inner = this.inner as (russh.SFTPFile & { seek?: (position: number) => Promise<number> }) | null
        if (!inner?.seek) {
            return false
        }
        await inner.seek(position)
        return true
    }

    async write (chunk: Uint8Array): Promise<void> {
        if (!this.inner) {
            throw new Error('File handle is closed')
        }
        await this.inner.writeAll(chunk)
    }

    async close (): Promise<void> {
        await this.inner?.shutdown()
        this.inner = null
    }
}

/** Parts of one download read side by side: at most this many, none smaller than DOWNLOAD_MIN_PART. */
const DOWNLOAD_PARTS = 4
const DOWNLOAD_MIN_PART = 2 * 1024 * 1024

/** A resumed upload came out the wrong size: the partial file was deleted, so a Retry sends the whole file. */
export class PartialUploadMismatch extends Error { }

export class SFTPSession {
    /**
     * Whether the SSH library can start reading a file in the middle (SftpFile.seek,
     * in NexTerm's build of it): downloads then go on after a stop and read
     * large files in parts side by side.
     */
    static get canSeek (): boolean {
        return typeof (russh as { SFTPFile?: { prototype?: { seek?: unknown } } }).SFTPFile?.prototype?.seek === 'function'
    }

    get closed$ (): Observable<void> { return this.closed }
    private closed = new Subject<void>()
    private logger: Logger

    constructor (private sftp: russh.SFTP, injector: Injector) {
        this.logger = injector.get(LogService).create('sftp')
        sftp.closed$.subscribe(() => {
            this.closed.next()
            this.closed.complete()
        })
    }

    async readdir (p: string): Promise<SFTPFile[]> {
        this.logger.debug('readdir', p)
        const entries = await this.sftp.readDirectory(p)
        return entries.map(entry => this._makeFile(
            posixPath.join(p, entry.name), entry,
        ))
    }

    readlink (p: string): Promise<string> {
        this.logger.debug('readlink', p)
        return this.sftp.readlink(p)
    }

    async stat (p: string): Promise<SFTPFile> {
        this.logger.debug('stat', p)
        const stats = await this.sftp.stat(p)
        return {
            name: posixPath.basename(p),
            fullPath: p,
            isDirectory: stats.type === russh.SFTPFileType.Directory,
            isSymlink: stats.type === russh.SFTPFileType.Symlink,
            mode: stats.permissions ?? 0,
            size: stats.size,
            modified: new Date((stats.mtime ?? 0) * 1000),
        }
    }

    async open (p: string, mode: number): Promise<SFTPFileHandle> {
        this.logger.debug('open', p, mode)
        const handle = await this.sftp.open(p, mode)
        return new SFTPFileHandle(handle)
    }

    async rmdir (p: string): Promise<void> {
        await this.sftp.removeDirectory(p)
    }

    async mkdir (p: string): Promise<void> {
        await this.sftp.createDirectory(p)
    }

    async rename (oldPath: string, newPath: string): Promise<void> {
        this.logger.debug('rename', oldPath, newPath)
        await this.sftp.rename(oldPath, newPath)
    }

    async unlink (p: string): Promise<void> {
        await this.sftp.removeFile(p)
    }

    async chmod (p: string, mode: string|number): Promise<void> {
        this.logger.debug('chmod', p, mode)
        await this.sftp.chmod(p, mode)
    }

    /** A file's mode as its folder's listing reports it, or 0. */
    private async listedMode (path: string): Promise<number> {
        const entries = await this.readdir(posixPath.dirname(path)).catch((): SFTPFile[] => [])
        return entries.find(entry => entry.name === posixPath.basename(path))?.mode ?? 0
    }

    /** An upload is written under this name and renamed when complete. */
    static partialUploadPath (path: string): string {
        return path + '.tlink-upload'
    }

    /**
     * Where a Retry can go on from: the size of the partial file a stopped upload
     * kept, when the local file is still the one it read (same size and change
     * time). 0 means start over.
     */
    async uploadResumeOffset (path: string, transfer: FileUpload, earlier: { size: number, modifiedTime: number|null }): Promise<number> {
        const modifiedTime = transfer.getModifiedTime()
        if (modifiedTime === null || modifiedTime !== earlier.modifiedTime || transfer.getSize() !== earlier.size) {
            return 0
        }
        const tempPath = SFTPSession.partialUploadPath(path)
        // Appending follows a link, so only a plain file of ours qualifies
        if (await this.readlink(tempPath).then(() => true, () => false)) {
            return 0
        }
        const partial = await this.stat(tempPath).catch(() => null)
        const size = Number(partial?.size ?? 0)
        return partial && !partial.isDirectory && !partial.isSymlink && size > 0 && size < transfer.getSize() ? size : 0
    }

    /**
     * Writes the file under its partial name, then renames it into place.
     * resumeAt: bytes already in the partial file (see uploadResumeOffset), with
     * the transfer started at the same byte. keepPartial: a failed upload leaves
     * the partial file for a Retry instead of deleting it.
     */
    async upload (path: string, transfer: FileUpload, { resumeAt = 0, keepPartial = false }: { resumeAt?: number, keepPartial?: boolean } = {}): Promise<void> {
        const tempPath = SFTPSession.partialUploadPath(path)
        let handle: Awaited<ReturnType<typeof this.open>> | null = null
        try {
            if (resumeAt > 0) {
                this.logger.info('Uploading into', path, 'from byte', resumeAt)
                // The server adds each write at the end, whatever offset russh sends.
                // Its permissions were set when the partial file was made.
                handle = await this.open(tempPath, russh.OPEN_WRITE | russh.OPEN_APPEND)
            } else {
                this.logger.info('Uploading into', path)
                handle = await this.startPartialUpload(path, tempPath)
            }
            while (true) {
                const chunk = await transfer.read()
                if (!chunk.length) {
                    break
                }
                await handle.write(chunk)
            }
            await handle.close()
            handle = null
            if (resumeAt > 0) {
                // A server that ignored "append" wrote over the start instead: the size gives it away
                const written = Number((await this.stat(tempPath)).size)
                if (written !== transfer.getSize()) {
                    keepPartial = false
                    throw new PartialUploadMismatch(`The server didn't add to the partial file (it has ${written} of ${transfer.getSize()} bytes)`)
                }
            }
            await this.unlink(path).catch(() => null)
            await this.rename(tempPath, path)
            transfer.close()
        } catch (e) {
            // A cancel closes the local file under the read: that's not a failure
            const cancelled = transfer.isCancelled()
            transfer.cancel()
            try { await handle?.close() } catch { /* already gone */ }
            if (cancelled || !keepPartial) {
                this.unlink(tempPath).catch(() => null)
            }
            if (cancelled) {
                this.logger.info('Upload into', path, 'cancelled')
                return
            }
            this.logger.warn('Upload into', path, 'stopped at', transfer.getCompletedBytes(), 'of', transfer.getSize(), 'bytes:', e)
            throw e
        }
    }

    /** An empty partial file for a new upload, with the permissions of the file it replaces. */
    private async startPartialUpload (path: string, tempPath: string): Promise<SFTPFileHandle> {
        // The file being replaced, if any: its permissions carry over (a 0600 file must not become 0644)
        const existing = await this.stat(path).catch(() => null)
        // Clear a leftover temp file first (or a symlink planted under its name), then truncate
        // anyway so no bytes of an older, longer upload survive
        await this.unlink(tempPath).catch(() => null)
        const handle = await this.open(tempPath, russh.OPEN_WRITE | russh.OPEN_CREATE | russh.OPEN_TRUNCATE)
        // 0 means the server didn't report permissions. russh's stat() never
        // does (seen live: a 0600 file came back 0644), but a listing of the folder does.
        const keptMode = existing && !existing.isDirectory ? (existing.mode || await this.listedMode(path)) & 0o7777 : 0
        if (keptMode) {
            // Before any data is written, so the content is never readable with the default mode
            await this.chmod(tempPath, keptMode).catch(error => {
                this.logger.warn('Could not keep the permissions of', path, error)
            })
        }
        return handle
    }

    /**
     * Downloads into `transfer`. One that was resumed (PlatformService.resumeDownload)
     * already holds its first bytes, so only the rest is read. A large file is read
     * in parts side by side when the SSH library and the download allow it.
     * keepPart: a failed download keeps the bytes it got whole for a Retry.
     */
    async download (path: string, transfer: FileDownload, { keepPart = false }: { keepPart?: boolean } = {}): Promise<void> {
        const start = transfer.getCompletedBytes()
        const size = transfer.getSize()
        const { canSeek } = SFTPSession
        const ranges: ByteRange[] = canSeek && transfer.canWriteAt() && size > start
            ? splitRange(start, size, { max: DOWNLOAD_PARTS, minPart: DOWNLOAD_MIN_PART })
            : [{ start, end: size }]
        this.logger.info('Downloading', path, start ? `from byte ${start}` : '', ranges.length > 1 ? `in ${ranges.length} parts` : '')
        const handles: SFTPFileHandle[] = []
        const open = async () => {
            const handle = await this.open(path, russh.OPEN_READ)
            handles.push(handle)
            return handle
        }
        const done: number[] = []
        try {
            if (ranges.length > 1) {
                await copyRangesToDownload(open, transfer, { ranges, done })
            } else {
                const handle = await open()
                if (start && !await handle.seek(start)) {
                    throw new Error('this version of the SSH library can\'t go on with a download')
                }
                // Stops between chunks on a user cancel (closing the panel
                // too), and throws when the file ends short of its size.
                await copyToDownload(handle, transfer, size - start)
            }
            await this.closeAll(handles)
            if (transfer.isCancelled()) {
                // Its own cancel, or its folder's: no part left behind either way
                transfer.cancel()
            } else {
                transfer.close()
                // In place under its name (it was written as "<name>.part").
                await transfer.saved()
            }
        } catch (e) {
            this.logger.warn('Download of', path, 'stopped at', transfer.getCompletedBytes(), 'of', size, 'bytes:', e)
            // Close the SFTP handles so the remote channel doesn't leak.
            await this.closeAll(handles)
            if (!transfer.isCancelled()) {
                if (keepPart && canSeek) {
                    // The bytes whole from the start: in order, or the parts done in order
                    transfer.keepPart(ranges.length > 1 ? goodPrefix(ranges, done) : transfer.getCompletedBytes())
                } else {
                    transfer.cancel()
                }
            }
            throw e
        }
    }

    private async closeAll (handles: SFTPFileHandle[]): Promise<void> {
        await Promise.all(handles.splice(0).map(async handle => {
            try { await handle.close() } catch { /* already gone */ }
        }))
    }

    private _makeFile (p: string, entry: russh.SFTPDirectoryEntry): SFTPFile {
        return {
            fullPath: p,
            name: posixPath.basename(p),
            isDirectory: entry.metadata.type === russh.SFTPFileType.Directory,
            isSymlink: entry.metadata.type === russh.SFTPFileType.Symlink,
            mode: entry.metadata.permissions ?? 0,
            size: entry.metadata.size,
            modified: new Date((entry.metadata.mtime ?? 0) * 1000),
        }
    }
}
