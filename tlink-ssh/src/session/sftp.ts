/* eslint-disable @typescript-eslint/no-unused-vars */
import { Subject, Observable } from 'rxjs'
import { posix as posixPath } from 'path'
import { Injector } from '@angular/core'
import { FileDownload, FileUpload, Logger, LogService } from 'tlink-core'
import * as russh from 'russh'
import { copyToDownload } from '../sftpTransfer'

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

    async read (): Promise<Uint8Array> {
        if (!this.inner) {
            return Promise.resolve(new Uint8Array(0))
        }
        return this.inner.read(256 * 1024)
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

export class SFTPSession {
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

    async upload (path: string, transfer: FileUpload): Promise<void> {
        this.logger.info('Uploading into', path)
        const tempPath = path + '.tlink-upload'
        // The file being replaced, if any: its permissions carry over (a 0600 file must not become 0644)
        const existing = await this.stat(path).catch(() => null)
        let handle: Awaited<ReturnType<typeof this.open>> | null = null
        try {
            // Clear a leftover temp file first (or a symlink planted under its name), then truncate
            // anyway so no bytes of an older, longer upload survive
            await this.unlink(tempPath).catch(() => null)
            handle = await this.open(tempPath, russh.OPEN_WRITE | russh.OPEN_CREATE | russh.OPEN_TRUNCATE)
            // 0 means the server didn't report permissions. russh's stat() never
            // does (seen live: a 0600 file came back 0644), but a listing of the folder does.
            const keptMode = existing && !existing.isDirectory ? (existing.mode || await this.listedMode(path)) & 0o7777 : 0
            if (keptMode) {
                // Before any data is written, so the content is never readable with the default mode
                await this.chmod(tempPath, keptMode).catch(error => {
                    this.logger.warn('Could not keep the permissions of', path, error)
                })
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
            await this.unlink(path).catch(() => null)
            await this.rename(tempPath, path)
            transfer.close()
        } catch (e) {
            // A cancel closes the local file under the read: that's not a failure
            const cancelled = transfer.isCancelled()
            transfer.cancel()
            try { await handle?.close() } catch { /* already gone */ }
            this.unlink(tempPath).catch(() => null)
            if (cancelled) {
                this.logger.info('Upload into', path, 'cancelled')
                return
            }
            this.logger.warn('Upload into', path, 'stopped at', transfer.getCompletedBytes(), 'of', transfer.getSize(), 'bytes:', e)
            throw e
        }
    }

    async download (path: string, transfer: FileDownload): Promise<void> {
        this.logger.info('Downloading', path)
        // Inferred from `await this.open()`. Russh exports its handle
        // type as SFTPFile (see line 22 above), not SFTPHandle. Explicit
        // = undefined satisfies init-declarations lint.
        let handle: Awaited<ReturnType<typeof this.open>> | undefined = undefined
        try {
            handle = await this.open(path, russh.OPEN_READ)
            // Stops between chunks on a user cancel (closing the panel
            // too), and throws when the file ends short of its size.
            await copyToDownload(handle, transfer)
            handle.close()
            if (transfer.isCancelled()) {
                // Its own cancel, or its folder's: no part left behind either way
                transfer.cancel()
            } else {
                transfer.close()
                // In place under its name (it was written as "<name>.part").
                await transfer.saved()
            }
        } catch (e) {
            this.logger.warn('Download of', path, 'stopped at', transfer.getCompletedBytes(), 'of', transfer.getSize(), 'bytes:', e)
            // The "file closed" race is now neutered inside
            // FileDownload.write itself, but we still defensively
            // close the SFTP handle so the remote channel doesn't leak.
            try { handle?.close() } catch { /* already gone */ }
            if (!transfer.isCancelled()) {
                transfer.cancel()
            }
            throw e
        }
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
