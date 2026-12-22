import * as path from 'path'
import * as fs from 'fs/promises'
import * as fsSync from 'fs'
import * as os from 'os'
import promiseIpc, { RendererProcessType } from 'electron-promise-ipc'
import { execFile } from 'mz/child_process'
import { Injectable, NgZone } from '@angular/core'
import { PlatformService, ClipboardContent, Platform, MenuItemOptions, MessageBoxOptions, MessageBoxResult, DirectoryUpload, FileUpload, FileDownload, DirectoryDownload, FileUploadOptions, wrapPromise, TranslateService, FileTransfer, PlatformTheme } from 'tlink-core'
import { ElectronService } from '../services/electron.service'
import { ElectronHostWindow } from './hostWindow.service'
import { ShellIntegrationService } from './shellIntegration.service'
import { ElectronHostAppService } from './hostApp.service'
import { configPath } from '../../../app/lib/config'
const fontManager = require('fontmanager-redux') // eslint-disable-line

/**
 * `relativePath` inside `base`, or an error when it would end up elsewhere.
 * Downloaded folders take their names from a remote server, which could
 * send `..` or (on Windows) `\` in a name.
 */
function pathInside (base: string, relativePath: string): string {
    const full = path.resolve(base, relativePath)
    const rel = path.relative(path.resolve(base), full)
    if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
        throw new Error(`Refused to write outside the download folder: ${relativePath}`)
    }
    return full
}

/* eslint-disable block-scoped-var */

try {
    // eslint-disable-next-line no-var
    var windowsProcessTreeNative = require('@tabby-gang/windows-process-tree/build/Release/windows_process_tree.node')
    // eslint-disable-next-line no-var
    var wnr = require('windows-native-registry')
} catch { }

@Injectable({ providedIn: 'root' })
export class ElectronPlatformService extends PlatformService {
    supportsWindowControls = true
    private configPath: string

    // eslint-disable-next-line @typescript-eslint/max-params -- Angular dependency injection
    constructor (
        private hostApp: ElectronHostAppService,
        private hostWindow: ElectronHostWindow,
        private electron: ElectronService,
        private zone: NgZone,
        private shellIntegration: ShellIntegrationService,
        private translate: TranslateService,
    ) {
        super()
        this.configPath = configPath

        electron.ipcRenderer.on('host:display-metrics-changed', () => {
            this.zone.run(() => this.displayMetricsChanged.next())
        })

        electron.nativeTheme.on('updated', () => {
            this.zone.run(() => this.themeChanged.next(this.getTheme()))
        })
    }

    async getAllFiles (dir: string, root: DirectoryUpload): Promise<DirectoryUpload> {
        const names = await fs.readdir(dir)
        for (const name of names) {
            const itemPath = path.join(dir, name)
            // lstat, not stat: a symlink in the folder (say, to ~/.ssh) must not pull in files from
            // outside it, and FIFOs, sockets and devices would block or never end
            const stat = await fs.lstat(itemPath)
            if (stat.isDirectory()) {
                root.pushChildren(await this.getAllFiles(itemPath, new DirectoryUpload(name)))
            } else if (!stat.isFile()) {
                console.warn('Upload: skipping a symlink or special file', itemPath)
            } else {
                const file = new ElectronFileUpload(itemPath, this.electron)
                root.pushChildren(file)
                await wrapPromise(this.zone, file.open())
                this.fileTransferStarted.next(file)
            }
        }
        return root
    }

    // Since Electron 44 the clipboard lives only in the main process
    // (app/lib/app.ts). Synchronous IPC keeps this API synchronous for
    // callers and plugins; reading text takes about a millisecond.
    readClipboard (): string {
        return this.electron.ipcRenderer.sendSync('clipboard:read-text') ?? ''
    }

    setClipboard (content: ClipboardContent): void {
        this.electron.ipcRenderer.invoke('clipboard:write', { text: content.text, html: content.html }).catch(error => {
            console.error('Could not write to the clipboard:', error)
        })
    }

    async installPlugin (name: string, version: string): Promise<void> {
        await (promiseIpc as RendererProcessType).send('plugin-manager:install', name, version)
    }

    async uninstallPlugin (name: string): Promise<void> {
        await (promiseIpc as RendererProcessType).send('plugin-manager:uninstall', name)
    }

    async isProcessRunning (name: string): Promise<boolean> {
        if (this.hostApp.platform === Platform.Windows) {
            return new Promise<boolean>(resolve => {
                windowsProcessTreeNative.getProcessList(list => { // eslint-disable-line block-scoped-var
                    resolve(list.some(x => x.name === name))
                }, 0)
            })
        } else {
            throw new Error('Not supported')
        }
    }

    getWinSCPPath (): string|null {
        const key = wnr.getRegistryKey(wnr.HK.CR, 'WinSCP.Url\\DefaultIcon')
        if (key?.['']) {
            let detectedPath = key[''].value?.split(',')[0]
            detectedPath = detectedPath?.substring(1, detectedPath.length - 1)
            return detectedPath
        }
        return null
    }

    async exec (app: string, argv: string[]): Promise<void> {
        await execFile(app, argv)
    }

    /** Electron safeStorage in the main process (app/lib/safeStorage.ts). */
    encryptSecretData (plain: string): string|null {
        return this.electron.ipcRenderer.sendSync('app:safe-storage', 'encrypt', plain) ?? null
    }

    decryptSecretData (data: string): string|null {
        return this.electron.ipcRenderer.sendSync('app:safe-storage', 'decrypt', data) ?? null
    }

    isShellIntegrationSupported (): boolean {
        // A dev run (`yarn start`) has no packaged extras to install, and the
        // Explorer/Finder entries would launch bare Electron, not this app.
        return this.hostApp.platform !== Platform.Linux && this.electron.app.isPackaged
    }

    async isShellIntegrationInstalled (): Promise<boolean> {
        return this.shellIntegration.isInstalled()
    }

    async installShellIntegration (): Promise<void> {
        await this.shellIntegration.install()
    }

    async uninstallShellIntegration (): Promise<void> {
        await this.shellIntegration.remove()
    }

    async loadConfig (): Promise<string> {
        if (fsSync.existsSync(this.configPath)) {
            return fs.readFile(this.configPath, 'utf8')
        } else {
            return ''
        }
    }

    async saveConfig (content: string): Promise<void> {
        await wrapPromise(this.zone, this.hostApp.saveConfig(content))
    }

    getConfigPath (): string|null {
        return this.configPath
    }

    getLogPath (): string|null {
        try {
            return this.electron.ipcRenderer.sendSync('app:log-path') ?? null
        } catch {
            return null
        }
    }

    showItemInFolder (p: string): void {
        this.electron.shell.showItemInFolder(p)
    }

    openExternal (url: string): void {
        this.electron.shell.openExternal(url)
    }

    openPath (p: string): void {
        this.electron.shell.openPath(p)
    }

    getOSRelease (): string {
        return os.release()
    }

    getAppVersion (): string {
        return this.electron.app.getVersion()
    }

    async listFonts (): Promise<string[]> {
        if (this.hostApp.platform === Platform.Windows || this.hostApp.platform === Platform.macOS) {
            let fonts = await new Promise<any[]>(resolve => fontManager.getAvailableFonts(resolve))
            fonts = fonts.map(x => x.family.trim())
            return fonts
        }
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
        if (this.hostApp.platform === Platform.Linux) {
            const [stdout] = await execFile('fc-list', [':spacing=mono'])
            const fonts = stdout.toString()
                .split('\n')
                .filter(x => !!x)
                .map(x => x.split(':')[1].trim())
                .map(x => x.split(',')[0].trim())
            fonts.sort()
            return fonts
        }
        return []
    }

    popupContextMenu (menu: MenuItemOptions[], _event?: MouseEvent): void {
        this.electron.Menu.buildFromTemplate(menu.map(item => this.rewrapMenuItemOptions(item))).popup({})
    }

    rewrapMenuItemOptions (menu: MenuItemOptions): MenuItemOptions {
        return {
            ...menu,
            click: () => {
                this.zone.run(() => {
                    menu.click?.()
                })
            },
            submenu: menu.submenu ? menu.submenu.map(x => this.rewrapMenuItemOptions(x)) : undefined,
        }
    }

    async showMessageBox (options: MessageBoxOptions): Promise<MessageBoxResult> {
        return this.electron.dialog.showMessageBox(this.hostWindow.getWindow(), options)
    }

    quit (): void {
        this.electron.app.exit(0)
    }

    // `silent` callers (e.g. the SFTP panel) handle their own progress
    // UI and want to suppress the fileTransferStarted$ event that drives
    // the global floating widget. Without this, SFTP downloads/uploads
    // showed in BOTH the SFTP panel's inline rows AND the floating
    // "File transfers" widget — a duplicate that confused users.

    async startUpload (options?: FileUploadOptions, paths?: string[]): Promise<FileUpload[]> {
        options ??= { multiple: false }
        // silent lives inside the options bag because Electron already
        // uses positional `paths` after options; can't add a third
        // positional without breaking the abstract signature.
        const silent = options.silent === true

        const properties: any[] = ['openFile', 'treatPackageAsDirectory']
        if (options.multiple) {
            properties.push('multiSelections')
        }

        if (!paths) {
            const result = await this.electron.dialog.showOpenDialog(
                this.hostWindow.getWindow(),
                {
                    buttonLabel: this.translate.instant('Select'),
                    properties,
                },
            )
            if (result.canceled) {
                return []
            }
            paths = result.filePaths
        }

        return Promise.all(paths.map(async p => {
            const transfer = new ElectronFileUpload(p, this.electron)
            await wrapPromise(this.zone, transfer.open())
            if (!silent) {
                this.fileTransferStarted.next(transfer)
            }
            return transfer
        }))
    }

    async startUploadDirectory (paths?: string[], _silent = false): Promise<DirectoryUpload> {
        // startUploadDirectory doesn't fire fileTransferStarted itself
        // (it builds a tree the caller iterates); silent is wired for
        // API symmetry but is currently a no-op here.
        const properties: any[] = ['openFile', 'treatPackageAsDirectory', 'openDirectory']

        if (!paths) {
            const result = await this.electron.dialog.showOpenDialog(
                this.hostWindow.getWindow(),
                {
                    buttonLabel: this.translate.instant('Select'),
                    properties,
                },
            )
            if (result.canceled) {
                return new DirectoryUpload()
            }
            paths = result.filePaths
        }

        const root = new DirectoryUpload()
        root.pushChildren(await this.getAllFiles(paths[0].split(path.sep).join(path.posix.sep), new DirectoryUpload(path.basename(paths[0]))))
        return root
    }

    async resumeDownload ({ filePath, mode, size, silent = false }: { filePath: string, mode: number, size: number, silent?: boolean }): Promise<FileDownload|null> {
        const transfer = new ElectronFileDownload(filePath, mode, size, this.electron)
        if (!await wrapPromise(this.zone, transfer.openToResume())) {
            return null
        }
        if (!silent) {
            this.fileTransferStarted.next(transfer)
        }
        return transfer
    }

    // eslint-disable-next-line @typescript-eslint/max-params -- PlatformService API
    async startDownload (name: string, mode: number, size: number, silent = false, filePath?: string): Promise<FileDownload|null> {
        // silent comes before filePath so the positional aligns with
        // the abstract base. filePath is an Electron-only extension
        // (used by sftpContextMenu to write into a temp dir).
        if (!filePath) {
            const result = await this.electron.dialog.showSaveDialog(
                this.hostWindow.getWindow(),
                {
                    defaultPath: name,
                },
            )
            if (!result.filePath) {
                return null
            }
            // eslint-disable-next-line @typescript-eslint/prefer-destructuring -- reassigns the parameter
            filePath = result.filePath
        }
        const transfer = new ElectronFileDownload(filePath, mode, size, this.electron)
        await wrapPromise(this.zone, transfer.open())
        if (!silent) {
            this.fileTransferStarted.next(transfer)
        }
        return transfer
    }

    async startDownloadDirectory (name: string, estimatedSize?: number, silent = false): Promise<DirectoryDownload|null> {
        const selectedFolder = await this.pickDirectory(this.translate.instant('Select destination folder for {name}', { name }), this.translate.instant('Download here'))
        if (!selectedFolder) {
            return null
        }

        // One plain name, inside the chosen folder (it can come from a server).
        if (name !== path.basename(name) || name === '.' || name === '..') {
            name = 'download'
        }
        let downloadPath = path.join(selectedFolder, name)
        let counter = 1
        while (fsSync.existsSync(downloadPath)) {
            downloadPath = path.join(selectedFolder, `${name} (${counter})`)
            counter++
        }

        const transfer = new ElectronDirectoryDownload(downloadPath, name, estimatedSize ?? 0, this.electron, this.zone)
        await wrapPromise(this.zone, transfer.open())
        if (!silent) {
            this.fileTransferStarted.next(transfer)
        }
        return transfer
    }

    _registerFileTransfer (transfer: FileTransfer): void {
        this.fileTransferStarted.next(transfer)
    }

    setErrorHandler (handler: (_: any) => void): void {
        this.electron.ipcRenderer.on('uncaughtException', (_$event, err) => {
            handler(err)
        })
    }

    async pickDirectory (title?: string, buttonLabel?: string): Promise<string | null> {
        const result = await this.electron.dialog.showOpenDialog(
            this.hostWindow.getWindow(),
            {
                title,
                buttonLabel,
                properties: ['openDirectory', 'showHiddenFiles'],
            },
        )
        if (result.canceled || !result.filePaths.length) {
            return null
        }
        return result.filePaths[0]
    }

    getTheme (): PlatformTheme {
        if (this.electron.nativeTheme.shouldUseDarkColors) {
            return 'dark'
        } else {
            return 'light'
        }
    }
}

class ElectronFileUpload extends FileUpload {
    private size: number
    private mode: number
    private modifiedTime: number
    /** Where the next read starts; null reads on from the last one. */
    private position: number|null = null
    private file: fs.FileHandle
    private buffer: Uint8Array
    private powerSaveBlocker = 0

    constructor (private filePath: string, private electron: ElectronService) {
        super()
        this.buffer = new Uint8Array(256 * 1024)
        this.powerSaveBlocker = electron.powerSaveBlocker.start('prevent-app-suspension')
    }

    getLocalPath (): string {
        return this.filePath
    }

    async open (): Promise<void> {
        const stat = await fs.stat(this.filePath)
        this.size = stat.size
        this.mode = stat.mode
        this.modifiedTime = stat.mtimeMs
        this.setTotalSize(this.size)
        this.file = await fs.open(this.filePath, 'r')
    }

    getModifiedTime (): number {
        return this.modifiedTime
    }

    async startAt (offset: number): Promise<boolean> {
        if (this.position !== null || this.getCompletedBytes() || !Number.isInteger(offset) || offset < 0 || offset > this.size) {
            return false
        }
        this.position = offset
        this.addEarlierBytes(offset)
        return true
    }

    getName (): string {
        return path.basename(this.filePath)
    }

    getMode (): number {
        return this.mode
    }

    getSize (): number {
        return this.size
    }

    async read (): Promise<Uint8Array> {
        const result = await this.file.read(this.buffer, 0, this.buffer.length, this.position)
        if (this.position !== null) {
            this.position += result.bytesRead
        }
        this.increaseProgress(result.bytesRead)
        if (this.getCompletedBytes() >= this.getSize()) {
            this.setCompleted(true)
        }
        return this.buffer.slice(0, result.bytesRead)
    }

    close (): void {
        this.electron.powerSaveBlocker.stop(this.powerSaveBlocker)
        this.file.close()
    }
}

class ElectronFileDownload extends FileDownload {
    private file: fs.FileHandle
    private powerSaveBlocker: number|null = null
    /** Where write() puts the next chunk; null writes on from the last one. */
    private position: number|null = null
    /** Set by keepPart(): the part is cut to this many bytes instead of deleted. */
    private keptBytes: number|null = null

    // eslint-disable-next-line @typescript-eslint/max-params -- existing constructor signature
    constructor (
        private filePath: string,
        private mode: number,
        private size: number,
        private electron: ElectronService,
    ) {
        super()
        this.setTotalSize(size)
    }

    /**
     * Written as "<name>.part" and renamed once complete: a file of the same
     * name stays as it was until then, and a part never passes for the whole.
     */
    async open (): Promise<void> {
        // No permission bits: the server didn't report them (russh's stat() never
        // does, so a link's target came back 0). A file the user can't read is no use.
        this.file = await fs.open(this.partPath, 'w', this.mode & 0o777 ? this.mode : 0o644)
        this.powerSaveBlocker = this.electron.powerSaveBlocker.start('prevent-app-suspension')
    }

    /**
     * Opens the part a stopped download kept, to write after it. Returns its
     * size; 0 when there's nothing to go on from (and nothing was opened).
     */
    async openToResume (): Promise<number> {
        const part = await fs.lstat(this.partPath).catch(() => null)
        if (!part?.isFile() || !part.size || part.size >= this.size) {
            return 0
        }
        this.file = await fs.open(this.partPath, 'r+')
        this.powerSaveBlocker = this.electron.powerSaveBlocker.start('prevent-app-suspension')
        this.position = part.size
        this.addEarlierBytes(part.size)
        return part.size
    }

    getName (): string {
        return path.basename(this.filePath)
    }

    getSize (): number {
        return this.size
    }

    async saved (): Promise<void> {
        await this.renamed
    }

    getLocalPath (): string {
        return this.filePath
    }

    async write (buffer: Uint8Array): Promise<void> {
        // A cancelled transfer has already closed the file handle; any
        // in-flight chunk from the producer (SFTP read loop, fetch
        // stream, etc.) that arrives after cancel() must NOT throw —
        // it would surface as "Uncaught (in promise): file closed" in
        // the host renderer. We silently drop the chunk; the producer's
        // own cancellation check will break its loop on the next tick.
        if (this.isCancelled() || this.closed) {
            return
        }
        let pos = 0
        while (pos < buffer.length) {
            try {
                const result = await this.file.write(buffer, pos, buffer.length - pos, this.position)
                this.increaseProgress(result.bytesWritten)
                pos += result.bytesWritten
                if (this.position !== null) {
                    this.position += result.bytesWritten
                }
            } catch (e: any) {
                // Race: cancel() landed between the loop entry and the
                // actual write. Same idempotent drop as the pre-loop guard.
                // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- close() can run while the write above is pending
                if (this.isCancelled() || this.closed || /file closed|EBADF/i.test(e?.message ?? '')) {
                    return
                }
                throw e
            }
        }
        if (this.getCompletedBytes() >= this.getSize()) {
            this.setCompleted(true)
        }
    }

    canWriteAt (): boolean {
        return true
    }

    async writeAt (buffer: Uint8Array, position: number): Promise<void> {
        let pos = 0
        while (pos < buffer.length) {
            if (this.isCancelled() || this.closed) {
                // Same as write(): a chunk that arrives after a cancel is dropped
                return
            }
            try {
                const result = await this.file.write(buffer, pos, buffer.length - pos, position + pos)
                this.increaseProgress(result.bytesWritten)
                pos += result.bytesWritten
            } catch (e: any) {
                // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- close() can run while the write above is pending
                if (this.isCancelled() || this.closed || /file closed|EBADF/i.test(e?.message ?? '')) {
                    return
                }
                throw e
            }
        }
        if (this.getCompletedBytes() >= this.getSize()) {
            this.setCompleted(true)
        }
    }

    keepPart (goodBytes: number): void {
        this.keptBytes = Math.max(0, Math.floor(goodBytes))
        this.cancel()
    }

    async discardPart (): Promise<void> {
        await this.fileClosed
        await this.partKept
        await fs.unlink(this.partPath).catch(() => null)
    }

    close (): void {
        if (this.closed) {return}
        this.closed = true
        if (this.powerSaveBlocker !== null) {
            this.electron.powerSaveBlocker.stop(this.powerSaveBlocker)
        }
        try {
            this.fileClosed = this.file.close().catch(() => null)
        } catch {
            // Already closed under us (race with a parallel cancel /
            // double close). Idempotent close — swallow.
        }
        if (!this.isCancelled()) {
            // Complete: in place under its name, after the close (Windows can't rename an open file).
            this.renamed = this.fileClosed.then(() => fs.rename(this.partPath, this.filePath))
            this.renamed.catch(() => null)
        }
    }

    /**
     * A cancelled or failed download removes its part (keepPart() cuts it to
     * the good bytes instead); a finished one stays.
     */
    cancel (): void {
        const finished = this.closed && !this.isCancelled()
        super.cancel()
        if (!finished) {
            const kept = this.keptBytes
            this.partKept = this.fileClosed.then(() => kept ? fs.truncate(this.partPath, kept) : fs.unlink(this.partPath)).catch(() => null)
        }
    }

    /** True after close() has run. Internal — write() reads this to
     *  short-circuit if a chunk arrives between cancel() and the
     *  producer noticing. */
    private closed = false
    private fileClosed: Promise<unknown> = Promise.resolve()
    private partKept: Promise<unknown> = Promise.resolve()
    private renamed: Promise<void> = Promise.resolve()

    private get partPath (): string {
        return `${this.filePath}.part`
    }
}

class ElectronDirectoryDownload extends DirectoryDownload {
    private powerSaveBlocker = 0

    // eslint-disable-next-line @typescript-eslint/max-params -- existing constructor signature
    constructor (
        private basePath: string,
        private name: string,
        estimatedSize: number,
        private electron: ElectronService,
        private zone: NgZone,
    ) {
        super()
        this.powerSaveBlocker = electron.powerSaveBlocker.start('prevent-app-suspension')
        this.setTotalSize(estimatedSize)
    }

    async open (): Promise<void> {
        await fs.mkdir(this.basePath, { recursive: true })
    }

    getName (): string {
        return this.name
    }

    getSize (): number {
        return this.getTotalSize()
    }

    async createDirectory (relativePath: string): Promise<void> {
        const fullPath = pathInside(this.basePath, relativePath)
        await fs.mkdir(fullPath, { recursive: true })
    }

    async createFile (relativePath: string, mode: number, size: number): Promise<FileDownload> {
        const fullPath = pathInside(this.basePath, relativePath)
        await fs.mkdir(path.dirname(fullPath), { recursive: true })

        const fileDownload = new ElectronFileDownload(fullPath, mode, size, this.electron)
        await wrapPromise(this.zone, fileDownload.open())
        return new DirectoryFileDownload(fileDownload, this)
    }

    close (): void {
        this.electron.powerSaveBlocker.stop(this.powerSaveBlocker)
    }

    recordProgress (bytes: number): void {
        this.increaseProgress(bytes)
        const total = this.getSize()
        if (total > 0 && this.getCompletedBytes() >= total) {
            this.setCompleted(true)
        }
    }
}

class DirectoryFileDownload extends FileDownload {
    constructor (
        private inner: ElectronFileDownload,
        private parent: ElectronDirectoryDownload,
    ) {
        super()
    }

    getName (): string {
        return this.inner.getName()
    }

    getSize (): number {
        return this.inner.getSize()
    }

    getCompletedBytes (): number {
        // The inner file counts what's written
        return this.inner.getCompletedBytes()
    }

    async write (buffer: Uint8Array): Promise<void> {
        await this.inner.write(buffer)
        this.parent.recordProgress(buffer.length)
    }

    async saved (): Promise<void> {
        await this.inner.saved()
    }

    isCancelled (): boolean {
        // A cancelled folder stops the file it is on, too
        return super.isCancelled() || this.parent.isCancelled()
    }

    getLocalPath (): string {
        return this.inner.getLocalPath()
    }

    close (): void {
        this.inner.close()
    }

    cancel (): void {
        this.inner.cancel()
        super.cancel()
    }
}
