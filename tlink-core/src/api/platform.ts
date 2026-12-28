import { MenuItemOptions } from './menu'
import { Subject, Observable } from 'rxjs'

/* eslint-disable @typescript-eslint/no-unused-vars */
export interface ClipboardContent {
    text: string
    html?: string
}

export interface MessageBoxOptions {
    type: 'warning'|'error'
    message: string
    detail?: string
    buttons: string[]
    defaultId?: number
    cancelId?: number
}

export interface MessageBoxResult {
    response: number
}

export abstract class FileTransfer {
    abstract getName (): string
    abstract getSize (): number
    abstract close (): void

    /** The local file read or written, when there is one (Retry uses it again). */
    getLocalPath (): string|null {
        return null
    }

    getSpeed (): number {
        return this.lastChunkSpeed
    }

    getCompletedBytes (): number {
        return this.completedBytes
    }

    getStatus (): string {
        return this.status
    }

    getTotalSize (): number {
        return this.totalSize
    }

    isComplete (): boolean {
        return this.completed || this.completedBytes >= this.getSize()
    }

    isCancelled (): boolean {
        return this.cancelled
    }

    cancel (): void {
        this.cancelled = true
        this.close()
    }

    setStatus (status: string): void {
        this.status = status
    }

    setTotalSize (size: number): void {
        this.totalSize = size
    }

    setCompleted (completed: boolean): void {
        this.completed = completed
    }

    /** Back to nothing done, to go through the file again. */
    protected resetProgress (): void {
        this.completedBytes = 0
        this.completed = false
        this.lastChunkSpeed = 0
    }

    /** Bytes that were done before this transfer started (a resumed upload): progress, but not speed. */
    protected addEarlierBytes (bytes: number): void {
        this.completedBytes += bytes
        this.lastChunkStartTime = Date.now()
    }

    protected increaseProgress (bytes: number): void {
        if (!bytes) {
            return
        }
        this.completedBytes += bytes
        this.lastChunkSpeed = bytes * 1000 / (Date.now() - this.lastChunkStartTime)
        this.lastChunkStartTime = Date.now()
    }

    private completedBytes = 0
    private totalSize = 0
    private lastChunkStartTime = Date.now()
    private lastChunkSpeed = 0
    private cancelled = false
    private completed = false
    private status = ''
}

export abstract class FileDownload extends FileTransfer {
    abstract write (buffer: Uint8Array): Promise<void>

    /** Whether writeAt() works: parts of one download written side by side. */
    canWriteAt (): boolean {
        return false
    }

    /** Writes at a byte of the file (see canWriteAt). */
    async writeAt (_buffer: Uint8Array, _position: number): Promise<void> {
        throw new Error('This download can only be written in order')
    }

    /**
     * Stops after a failure and keeps the part file as it is, so a Retry can add
     * what's missing (PlatformService.resumeDownload). Without a part file to
     * keep, the same as cancel().
     */
    keepPart (): void {
        this.cancel()
    }

    /** Deletes the part keepPart() kept, when there won't be a Retry. */
    async discardPart (): Promise<void> {
        // Nothing kept
    }

    /**
     * After close(): resolves once the file is in place under its name (a
     * download can be written under a temporary name first), rejects when it
     * couldn't be put there.
     */
    async saved (): Promise<void> {
        // Written in place: nothing to wait for.
    }
}

export abstract class DirectoryDownload extends FileTransfer {
    abstract createDirectory (relativePath: string): Promise<void>
    abstract createFile (relativePath: string, mode: number, size: number): Promise<FileDownload>
}

export abstract class FileUpload extends FileTransfer {
    abstract getMode (): number

    abstract read (): Promise<Uint8Array>

    /** When the local file last changed (ms since the epoch), if known: a resume needs the same file. */
    getModifiedTime (): number|null {
        return null
    }

    /**
     * Before the first read: makes reads start at this byte and counts the bytes
     * before it as done. False when this upload can't start in the middle.
     */
    async startAt (_offset: number): Promise<boolean> {
        return false
    }

    /**
     * After close(): opens the local file again as it is now, with nothing read
     * yet (see startAt). False when it can't be, or was cancelled meanwhile.
     */
    async reopen (): Promise<boolean> {
        return false
    }

    async readAll (): Promise<Uint8Array> {
        const result = new Uint8Array(this.getSize())
        let pos = 0
        while (true) {
            const buf = await this.read()
            if (!buf.length) {
                break
            }
            result.set(buf, pos)
            pos += buf.length
        }
        return result
    }
}

export interface FileUploadOptions {
    multiple: boolean
    /**
     * When true, suppress the fileTransferStarted$ event for the
     * created transfers. Callers using this opt out of the global
     * floating "File transfers" widget because they render their
     * own progress UI (e.g. the SFTP panel's inline rows).
     */
    silent?: boolean
}

export class DirectoryUpload {
    private childrens: (FileUpload|DirectoryUpload)[] = []

    constructor (private name = '') {
        // Just set name for now.
    }

    getName (): string {
        return this.name
    }

    getChildrens (): (FileUpload|DirectoryUpload)[] {
        return this.childrens
    }

    pushChildren (item: FileUpload|DirectoryUpload): void {
        this.childrens.push(item)
    }
}

export type PlatformTheme = 'light'|'dark'

export abstract class PlatformService {
    supportsWindowControls = false

    get fileTransferStarted$ (): Observable<FileTransfer> { return this.fileTransferStarted }
    get displayMetricsChanged$ (): Observable<void> { return this.displayMetricsChanged }
    get themeChanged$ (): Observable<PlatformTheme> { return this.themeChanged }

    protected fileTransferStarted = new Subject<FileTransfer>()
    protected displayMetricsChanged = new Subject<void>()

    /** Shows a transfer started silently in the global transfers list (e.g. when its panel closes). */
    showTransfer (transfer: FileTransfer): void {
        this.fileTransferStarted.next(transfer)
    }

    protected themeChanged = new Subject<PlatformTheme>()

    abstract readClipboard (): string
    abstract setClipboard (content: ClipboardContent): void
    abstract loadConfig (): Promise<string>
    abstract saveConfig (content: string): Promise<void>

    /**
     * `silent` callers handle their own progress UI (e.g. the SFTP
     * panel's inline transfer rows) and want to suppress the
     * fileTransferStarted$ event that drives the global floating
     * "File transfers" widget. The transfer object still works
     * normally — we just skip the global notification.
     *
     * For startUpload, silent lives inside FileUploadOptions because
     * the Electron impl already uses positional `paths` after options.
     */
    /** `filePath`: save there instead of asking where (where supported). */
    abstract startDownload (name: string, mode: number, size: number, silent?: boolean, filePath?: string): Promise<FileDownload|null>
    abstract startDownloadDirectory (name: string, estimatedSize?: number, silent?: boolean): Promise<DirectoryDownload|null>

    /**
     * Goes on with a download that stopped and kept its part (FileDownload.keepPart).
     * `done`: how many bytes of it arrived; what's missing is written with writeAt().
     * Null when that part isn't there any more.
     */
    async resumeDownload (_options: { filePath: string, mode: number, size: number, done: number, silent?: boolean }): Promise<FileDownload|null> {
        return null
    }
    /** `paths`: upload these instead of asking which (where supported). */
    abstract startUpload (options?: FileUploadOptions, paths?: string[]): Promise<FileUpload[]>
    abstract startUploadDirectory (paths?: string[], silent?: boolean): Promise<DirectoryUpload>

    async startUploadFromDragEvent (event: DragEvent, multiple = false): Promise<DirectoryUpload> {
        const result = new DirectoryUpload()

        if (!event.dataTransfer) {
            return Promise.resolve(result)
        }

        // Electron drag/drop exposes absolute paths on dataTransfer.files, which we
        // need later for file operations (rename/delete on disk).
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- defensive: not every drag carries files
        const directFiles = Array.from(event.dataTransfer.files ?? [])
        if (directFiles.length) {
            for (const file of directFiles) {
                const transfer = new HTMLFileUpload(file)
                this.fileTransferStarted.next(transfer)
                result.pushChildren(transfer)
                if (!multiple) {
                    break
                }
            }
            if (result.getChildrens().length) {
                return result
            }
        }

        const traverseFileTree = (item: any, root: DirectoryUpload = result): Promise<void> => {
            return new Promise((resolve) => {
                if (item.isFile) {
                    item.file((file: File) => {
                        const transfer = new HTMLFileUpload(file)
                        this.fileTransferStarted.next(transfer)
                        root.pushChildren(transfer)
                        resolve()
                    })
                } else if (item.isDirectory) {
                    const dirReader = item.createReader()
                    const childrenFolder = new DirectoryUpload(item.name)
                    dirReader.readEntries(async (entries: any[]) => {
                        for (const entry of entries) {
                            await traverseFileTree(entry, childrenFolder)
                        }
                        resolve()
                    })
                    root.pushChildren(childrenFolder)
                } else {
                    resolve()
                }
            })
        }

        const promises: Promise<void>[] = []

        const { items } = event.dataTransfer
        // eslint-disable-next-line @typescript-eslint/prefer-for-of
        for (let i = 0; i < items.length; i++) {
            const item = items[i].webkitGetAsEntry()
            if (item) {
                promises.push(traverseFileTree(item))
                if (!multiple) {
                    break
                }
            }
        }
        return Promise.all(promises).then(() => result)
    }

    getConfigPath (): string|null {
        return null
    }

    /** The app's log file, where there is one. */
    getLogPath (): string|null {
        return null
    }

    /**
     * Encrypts `plain` for storage on this computer (base64), or null where
     * that isn't available. Synchronous, so code that reads and writes its
     * files synchronously can use it. See `secrets.ts` for the stored format.
     */
    encryptSecretData (plain: string): string|null {
        return null
    }

    /** Decrypts what `encryptSecretData` returned, or null when it can't (another computer, keychain refused). */
    decryptSecretData (data: string): string|null {
        return null
    }

    showItemInFolder (path: string): void {
        throw new Error('Not implemented')
    }

    async isProcessRunning (name: string): Promise<boolean> {
        return false
    }

    async installPlugin (name: string, version: string): Promise<void> {
        throw new Error('Not implemented')
    }

    async uninstallPlugin (name: string): Promise<void> {
        throw new Error('Not implemented')
    }

    getWinSCPPath (): string|null {
        throw new Error('Not implemented')
    }

    async exec (app: string, argv: string[]): Promise<void> {
        throw new Error('Not implemented')
    }

    isShellIntegrationSupported (): boolean {
        return false
    }

    async isShellIntegrationInstalled (): Promise<boolean> {
        return false
    }

    async installShellIntegration (): Promise<void> {
        throw new Error('Not implemented')
    }

    async uninstallShellIntegration (): Promise<void> {
        throw new Error('Not implemented')
    }

    openPath (path: string): void {
        throw new Error('Not implemented')
    }

    getTheme (): PlatformTheme {
        return 'dark'
    }

    abstract getOSRelease (): string
    abstract getAppVersion (): string
    abstract openExternal (url: string): void
    abstract listFonts (): Promise<string[]>
    abstract setErrorHandler (handler: (_: any) => void): void
    abstract popupContextMenu (menu: MenuItemOptions[], event?: MouseEvent): void
    abstract showMessageBox (options: MessageBoxOptions): Promise<MessageBoxResult>
    abstract pickDirectory (): Promise<string | null>
    abstract quit (): void
}

export class HTMLFileUpload extends FileUpload {
    private stream: ReadableStream
    private reader: ReadableStreamDefaultReader
    readonly filePath: string|null

    constructor (private file: File) {
        super()
        const rawPath = (this.file as any)?.path
        this.filePath = typeof rawPath === 'string' && rawPath ? rawPath : null
        this.stream = this.file.stream()
        this.reader = this.stream.getReader()
    }

    getName (): string {
        return this.file.name
    }

    getMode (): number {
        return 0o644
    }

    getSize (): number {
        return this.file.size
    }

    async read (): Promise<Uint8Array> {
        const result: any = await this.reader.read()
        if (result.done || !result.value) {
            return new Uint8Array(0)
        }
        const chunk = new Uint8Array(result.value)
        this.increaseProgress(chunk.length)
        return chunk
    }

    // eslint-disable-next-line @typescript-eslint/no-empty-function
    bringToFront (): void { }

    // eslint-disable-next-line @typescript-eslint/no-empty-function
    close (): void { }
}
