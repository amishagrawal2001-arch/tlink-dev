import { posix as path } from 'path'
import { Component, Input, Output, EventEmitter, Inject, Optional, ElementRef, OnChanges, OnDestroy, SimpleChanges, ViewChild, AfterViewChecked } from '@angular/core'
import { FileUpload, DirectoryUpload, DirectoryDownload, FileDownload, FileTransfer, MenuItemOptions, NotificationsService, PlatformService, ConfigService } from 'tlink-core'
import { DownloadState, PartialUploadMismatch, SFTPSession, SFTPFile } from '../session/sftp'
import { remotePathSegments, resolveRemotePath, safeLocalName } from '../session/sftpPaths'
import { SSHSession } from '../session/ssh'
import { SFTPContextMenuItemProvider } from '../api'
import { NgbModal } from '@ng-bootstrap/ng-bootstrap'
import { SFTPCreateDirectoryModalComponent } from './sftpCreateDirectoryModal.component'
import { replacePromptText } from '../session/sftpReplacePrompt'
import { FruitlessLimit, JobLimit, downloadStoppedMessage, isLinkError, modeString, transferDetail, transferErrorText, transferSize, uploadStoppedMessage } from '../sftpTransfer'

interface PathSegment {
    name: string
    path: string
}

/** A transfer under the file list: running, or failed (kept with Retry until dismissed). */
/** The size and change time of the local file a stopped upload read: a Retry goes on only from the same file. */
interface UploadedFrom {
    size: number
    modifiedTime: number|null
}

/** The remote file a download read, as it was then: a Retry goes on only from the same file. */
interface DownloadedFrom {
    size: number
    modified: number
    state: DownloadState
    /** Bytes that arrived. */
    done: number
}

interface DownloadRequest {
    itemPath: string
    mode: number
    size: number
    /** Retry: save to the same place again instead of asking. */
    filePath?: string
    earlier?: DownloadedFrom
    /** Retry: the stopped transfer's row, which the new one takes over. */
    replaces?: TransferRow
}

/** Files a folder upload or download moves at once (each one waits a round trip per chunk). */
const FOLDER_PARALLEL_FILES = 3

/** After a dropped link, a transfer waits this long for the connection, and looks this often. */
const CONNECTION_WAIT = 30 * 60_000
const CONNECTION_POLL = 2000
/** Goes in a row without a new byte after which it gives up, although the server answers. */
const FRUITLESS_GOES = 5

export interface TransferRow {
    transfer: FileTransfer
    download: boolean
    /** "69.5 MB of 309.5 MB · 300.0 kB/s · 13 min left", refreshed while it runs. */
    detail: string
    /** How many of its files wait for the connection to come back. */
    waiting: number
    /** Ended by the user with ×. */
    cancelled: boolean
    /** Why it stopped. */
    failed: string|null
    retry: (() => Promise<void>)|null
    /** Deletes what a stopped transfer left for its Retry (an upload's partial file). */
    discard: (() => Promise<void>)|null
    /** Bytes done over the last seconds, for a steady speed. */
    samples: { at: number, bytes: number }[]
}

@Component({
    standalone: false,
    selector: 'sftp-panel',
    templateUrl: './sftpPanel.component.pug',
    styleUrls: ['./sftpPanel.component.scss'],
})
export class SFTPPanelComponent implements OnChanges, OnDestroy, AfterViewChecked {
    @ViewChild('pathInput') pathInput?: ElementRef<HTMLInputElement>
    @Input() session: SSHSession
    /**
     * The tab's connection now, for transfers after a dropped link, also once this
     * panel is closed: null while there's none, undefined when none will come.
     */
    @Input() currentSession: () => SSHSession|null|undefined = () => this.session.open ? this.session : null
    @Output() closed = new EventEmitter<void>()
    sftp: SFTPSession
    fileList: SFTPFile[]|null = null
    filteredFileList: SFTPFile[] = []
    @Input() path = '/'
    @Output() pathChange = new EventEmitter<string>()
    pathSegments: PathSegment[] = []
    @Input() cwdDetectionAvailable = false
    editingPath: string|null = null
    showFilter = false
    filterText = ''
    isNavigating = false // Track if navigation is in progress
    navigationWarning = false // Show warning if operation is taking too long
    private navigationAbortController: AbortController|null = null
    private sftpClosedSubscription: any = null
    private warningTimeoutId: ReturnType<typeof setTimeout> | null = null
    private resizeStartY: number|null = null
    private resizeStartHeight = 0
    private resizeMoveHandler: ((event: MouseEvent) => void)|null = null
    private resizeUpHandler: (() => void)|null = null
    private navigationToken = 0
    private hardTimeoutId: ReturnType<typeof setTimeout>|null = null
    private pendingPathFocus = false

    transferRows: TransferRow[] = []
    private transferPollTimer: ReturnType<typeof setInterval> | null = null
    /** Remote files being downloaded: a second click (a double-click) doesn't start another. */
    private downloadsRunning = new Set<string>()
    /** The latest upload to each remote file: the partial file there is its own. */
    private uploads = new Map<string, FileUpload>()
    private destroyed = false

    // eslint-disable-next-line @typescript-eslint/max-params -- Angular dependency injection
    constructor (
        private ngbModal: NgbModal,
        private notifications: NotificationsService,
        public platform: PlatformService,
        private host: ElementRef<HTMLElement>,
        private config: ConfigService,
        @Optional() @Inject(SFTPContextMenuItemProvider) protected contextMenuProviders: SFTPContextMenuItemProvider[],
    ) {
        this.contextMenuProviders.sort((a, b) => a.weight - b.weight)
    }

    get bookmarks (): string[] {
        // Defensive ?. — session is @Input and can be undefined for a
        // change-detection tick before the parent binds it. lint --fix
        // tends to strip these as unnecessary; they aren't, leave alone.
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
        return this.session?.profile?.options?.sftpBookmarks ?? []
    }

    get isBookmarked (): boolean {
        return this.bookmarks.includes(this.path)
    }

    toggleBookmark (): void {
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
        if (!this.session?.profile?.options) {
            return
        }
        const bookmarks = [...(this.session.profile.options.sftpBookmarks ?? [])]
        const idx = bookmarks.indexOf(this.path)
        if (idx >= 0) {
            bookmarks.splice(idx, 1)
        } else {
            bookmarks.push(this.path)
        }
        this.session.profile.options.sftpBookmarks = bookmarks
        this.config.save()
    }

    navigateToBookmark (bm: string): void {
        this.navigate(bm)
    }

    removeBookmark (bm: string, event: Event): void {
        event.stopPropagation()
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
        if (!this.session?.profile?.options) {
            return
        }
        const bookmarks = (this.session.profile.options.sftpBookmarks ?? []).filter(b => b !== bm)
        this.session.profile.options.sftpBookmarks = bookmarks
        this.config.save()
    }

    async ngOnInit (): Promise<void> {
        try {
            // openSFTP has its own timeout (the profile's ready timeout, else 15 s) and
            // says why it fails; a shorter one here only replaced that with "Please retry".
            this.sftp = await this.session.openSFTP()
            this.watchSFTPClosed()
        } catch (error) {
            const message = error?.message ?? 'Failed to open SFTP session.'
            console.warn('Failed to open SFTP session:', error)
            // Ensure UI doesn't stay in a loading state
            this.isNavigating = false
            this.navigationWarning = false
            this.navigationAbortController = null
            this.fileList = []
            this.filteredFileList = []
            this.pathSegments = []
            this.notifications.error(message)
            this.closed.emit()
            return
        }

        try {
            await this.navigate(this.path)
        } catch (error) {
            console.warn('Could not navigate to', this.path, ':', error)
            this.notifications.error(error.message)
            await this.navigate('/')
        }
    }

    /** A reconnect brings a new SSH session: browse, and Retry, through it (the old SFTP session is gone). */
    ngOnChanges (changes: SimpleChanges): void {
        // Before ngOnInit has opened one, there's nothing to replace
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- unset until ngOnInit's open finishes
        if (changes.session && !changes.session.firstChange && this.sftp) {
            void this.reopenSFTP()
        }
    }

    private async reopenSFTP (): Promise<void> {
        this.sftpClosedSubscription?.unsubscribe()
        this.sftpClosedSubscription = null
        try {
            this.sftp = await this.session.openSFTP()
        } catch (error) {
            this.notifications.error(`Can't open SFTP on the new connection: ${transferErrorText(error)}`)
            return
        }
        this.watchSFTPClosed()
        await this.navigate(this.path)
    }

    /** Stops a listing that would hang on a closed session. */
    private watchSFTPClosed (): void {
        this.sftpClosedSubscription = this.sftp.closed$.subscribe(() => {
            if (this.isNavigating) {
                this.isNavigating = false
                if (this.navigationAbortController) {
                    this.navigationAbortController.abort()
                    this.navigationAbortController = null
                }
                this.notifications.error('SFTP session was closed')
            }
        })
    }

    ngOnDestroy (): void {
        this.destroyed = true
        this.stopResize()
        // Cancel any ongoing navigation
        if (this.navigationAbortController) {
            this.navigationAbortController.abort()
            this.navigationAbortController = null
        }
        // Clear all timeouts
        if (this.hardTimeoutId) {
            clearTimeout(this.hardTimeoutId)
            this.hardTimeoutId = null
        }
        if (this.warningTimeoutId) {
            clearTimeout(this.warningTimeoutId)
            this.warningTimeoutId = null
        }
        this.isNavigating = false
        this.navigationWarning = false
        this.navigationToken = 0
        // Unsubscribe from SFTP closed events
        if (this.sftpClosedSubscription) {
            this.sftpClosedSubscription.unsubscribe()
            this.sftpClosedSubscription = null
        }
        // Clean up transfer polling
        if (this.transferPollTimer) {
            clearInterval(this.transferPollTimer)
            this.transferPollTimer = null
        }
        // Running transfers carry on without the panel: show them in the global transfers list
        for (const row of this.transferRows) {
            if (!row.failed && !row.transfer.isComplete() && !row.transfer.isCancelled()) {
                this.platform.showTransfer(row.transfer)
            }
            // A stopped transfer's Retry goes with the panel, so its partial file goes too
            if (row.retry) {
                row.cancelled = true
                row.discard?.().catch(() => null)
            }
        }
    }

    async navigate (newPath: string, fallbackOnError = true): Promise<void> {
        const token = ++this.navigationToken
        // Cancel any ongoing navigation
        if (this.navigationAbortController) {
            this.navigationAbortController.abort()
        }
        this.navigationAbortController = new AbortController()
        const abortSignal = this.navigationAbortController.signal

        // Validate path before proceeding
        if (!newPath || typeof newPath !== 'string' || newPath.trim() === '') {
            this.notifications.error('Invalid path provided')
            this.isNavigating = false
            this.navigationAbortController = null
            return
        }
        // A relative path (typed, or reported by the server for the terminal's
        // folder) is taken from the current folder; `~` can't be expanded here.
        const resolvedPath = resolveRemotePath(this.path, newPath)
        if (!resolvedPath) {
            this.notifications.error('Enter a full path, starting with /')
            this.isNavigating = false
            this.navigationAbortController = null
            return
        }
        newPath = resolvedPath

        // Check if SFTP session is available
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- defensive: the SFTP session can close or the navigation be cancelled while this awaits
        if (!this.sftp) {
            this.notifications.error('SFTP session is not available')
            this.isNavigating = false
            this.navigationAbortController = null
            return
        }

        this.isNavigating = true
        const previousPath = this.path
        // Hard fail-safe: force-stop after 8s to avoid stuck UI
        // This ensures the UI remains responsive even if the operation hangs
        if (this.hardTimeoutId) {
            clearTimeout(this.hardTimeoutId)
        }
        this.hardTimeoutId = setTimeout(() => {
            // Check if this navigation is still active
            if (token !== this.navigationToken || !this.isNavigating) {
                return
            }
            // Force stop navigation to prevent UI freeze
            this.navigationToken++
            this.navigationWarning = false
            this.isNavigating = false
            if (this.navigationAbortController) {
                this.navigationAbortController.abort()
                this.navigationAbortController = null
            }
            // Clear all timeouts
            if (this.warningTimeoutId) {
                clearTimeout(this.warningTimeoutId)
                this.warningTimeoutId = null
            }
            // Revert to previous path so UI is consistent
            this.path = previousPath
            this.pathChange.next(this.path)
            this.fileList = []
            this.filteredFileList = []
            this.notifications.error('SFTP operation timed out after 8 seconds. The UI was unresponsive. Please try again or check the path.')
        }, 8000)

        // Normalize path
        const normalizedPath = newPath.trim()
        this.path = normalizedPath
        this.pathChange.next(this.path)

        // Force UI update to show loading state immediately
        // Use setTimeout to ensure the UI updates before the blocking operation
        await new Promise(resolve => setTimeout(resolve, 0))

        this.clearFilter()

        this.pathSegments = remotePathSegments(newPath)

        this.fileList = null
        this.filteredFileList = []

        let timeoutId: ReturnType<typeof setTimeout> | null = null
        let readdirPromise: Promise<SFTPFile[]> | null = null

        try {
            // Double-check SFTP session is still available
            // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- defensive: the SFTP session can close or the navigation be cancelled while this awaits
            if (!this.sftp) {
                throw new Error('SFTP session is not available')
            }

            // Check if navigation was aborted before starting
            if (abortSignal.aborted || token !== this.navigationToken) {
                this.isNavigating = false
                this.navigationAbortController = null
                return
            }

            // Show warning after 2 seconds if operation is still pending
            this.navigationWarning = false
            this.warningTimeoutId = setTimeout(() => {
                if (this.isNavigating && !abortSignal.aborted && token === this.navigationToken) {
                    this.navigationWarning = true
                }
            }, 2000) // Show warning after 2 seconds

            // Add timeout wrapper around readdir to prevent hanging
            // Start the readdir operation
            readdirPromise = this.sftp.readdir(this.path)

            // Create timeout promise that will reject after 4 seconds (reduced for faster feedback)
            const timeoutPromise = new Promise<never>((_, reject) => {
                timeoutId = setTimeout(() => {
                    // Force rejection even if readdir is still pending
                    reject(new Error(`SFTP operation timed out after 4 seconds. The path "${this.path}" may be invalid or the server is unresponsive.`))
                }, 4000) // 4 second timeout
            })

            // Use Promise.race to ensure timeout works - this will reject if timeout occurs
            // Wrap both promises to ensure proper cleanup
            const wrappedReaddir = readdirPromise.then(result => {
                // Clear timeouts if readdir succeeded
                if (timeoutId) {
                    clearTimeout(timeoutId)
                    timeoutId = null
                }
                if (this.warningTimeoutId) {
                    clearTimeout(this.warningTimeoutId)
                    this.warningTimeoutId = null
                }
                this.navigationWarning = false
                return result
            }).catch(err => {
                // Clear timeouts on error
                if (timeoutId) {
                    clearTimeout(timeoutId)
                    timeoutId = null
                }
                if (this.warningTimeoutId) {
                    clearTimeout(this.warningTimeoutId)
                    this.warningTimeoutId = null
                }
                this.navigationWarning = false
                throw err
            })

            const wrappedTimeout = timeoutPromise.catch(err => {
                // Timeout triggered - ensure cleanup
                if (timeoutId) {
                    clearTimeout(timeoutId)
                    timeoutId = null
                }
                if (this.warningTimeoutId) {
                    clearTimeout(this.warningTimeoutId)
                    this.warningTimeoutId = null
                }
                this.navigationWarning = false
                throw err
            })

            const result = await Promise.race([wrappedReaddir, wrappedTimeout])

            // Check if navigation was aborted or invalidated (double-check after await)
            // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- defensive: the SFTP session can close or the navigation be cancelled while this awaits
            if (abortSignal.aborted || !this.sftp || token !== this.navigationToken) {
                if (token === this.navigationToken) {
                    this.isNavigating = false
                    this.navigationAbortController = null
                    this.navigationWarning = false
                }
                return
            }

            // Verify we got a valid result
            // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- defensive: the SFTP session can close or the navigation be cancelled while this awaits
            if (!result || !Array.isArray(result)) {
                throw new Error('Invalid response from SFTP server')
            }

            // Final check before updating UI
            if (token === this.navigationToken) {
                this.fileList = result
            }
        } catch (error) {
            // Clear all timeouts in case of error
            // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- defensive: the SFTP session can close or the navigation be cancelled while this awaits
            if (timeoutId) {
                clearTimeout(timeoutId)
                timeoutId = null
            }
            if (this.warningTimeoutId) {
                clearTimeout(this.warningTimeoutId)
                this.warningTimeoutId = null
            }
            this.navigationWarning = false

            // Don't show error if navigation was cancelled
            if (abortSignal.aborted) {
                if (token === this.navigationToken) {
                    this.isNavigating = false
                    this.navigationAbortController = null
                    this.navigationWarning = false
                }
                return
            }

            // Force UI update to show error state
            await new Promise(resolve => setTimeout(resolve, 0))

            // In words, with the folder it was for (a closed session said `UnexpectedBehavior("session closed")`)
            this.notifications.error(`Can't list ${normalizedPath}: ${transferErrorText(error)}`)
            // Ensure UI exits loading state on failure
            this.fileList = []
            this.filteredFileList = []

            // Reset to previous path if available
            if (previousPath && fallbackOnError && previousPath !== this.path) {
                // Reset navigating flag before recursive call
                this.isNavigating = false
                this.navigationAbortController = null
                this.navigationWarning = false
                // Use setTimeout to allow UI to update before navigating back
                setTimeout(() => {
                    this.navigate(previousPath, false).catch(() => {
                        // Ignore errors in fallback navigation
                    })
                }, 100)
                return
            }
            if (token === this.navigationToken) {
                this.isNavigating = false
                this.navigationAbortController = null
                this.navigationWarning = false
            }
            return
        } finally {
            // Ensure all timeouts are cleared
            // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- defensive: the SFTP session can close or the navigation be cancelled while this awaits
            if (timeoutId) {
                clearTimeout(timeoutId)
                timeoutId = null
            }
            if (this.warningTimeoutId) {
                clearTimeout(this.warningTimeoutId)
                this.warningTimeoutId = null
            }
            // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- defensive: the SFTP session can close or the navigation be cancelled while this awaits
            if (this.hardTimeoutId) {
                clearTimeout(this.hardTimeoutId)
                this.hardTimeoutId = null
            }
        }

        // Check again if navigation was aborted after readdir
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- defensive: the SFTP session can close or the navigation be cancelled while this awaits
        if (abortSignal.aborted) {
            this.isNavigating = false
            this.navigationAbortController = null
            return
        }

        // Final validation before updating UI
        if (token !== this.navigationToken || !this.fileList) {
            // Navigation was invalidated or fileList is null, don't update UI
            return
        }

        const dirKey = a => a.isDirectory ? 1 : 0
        this.fileList.sort((a, b) =>
            dirKey(b) - dirKey(a) ||
            a.name.localeCompare(b.name))

        this.updateFilteredList()
        this.isNavigating = false
        this.navigationWarning = false
        this.navigationAbortController = null

        // Clear hard timeout since navigation completed successfully
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- defensive: the SFTP session can close or the navigation be cancelled while this awaits
        if (this.hardTimeoutId) {
            clearTimeout(this.hardTimeoutId)
            this.hardTimeoutId = null
        }
    }

    getFileType (fileExtension: string): string {
        const codeExtensions = ['js', 'ts', 'py', 'java', 'cpp', 'h', 'cs', 'html', 'css', 'rb', 'php', 'swift', 'go', 'kt', 'sh', 'json', 'cc', 'c', 'xml']
        const imageExtensions = ['jpg', 'jpeg', 'png', 'gif', 'bmp']
        const pdfExtensions = ['pdf']
        const archiveExtensions = ['zip', 'rar', 'tar', 'gz']
        const wordExtensions = ['doc', 'docx']
        const videoExtensions = ['mp4', 'avi', 'mkv', 'mov']
        const powerpointExtensions = ['ppt', 'pptx']
        const textExtensions = ['txt', 'log']
        const audioExtensions = ['mp3', 'wav', 'flac']
        const excelExtensions = ['xls', 'xlsx']

        const lowerCaseExtension = fileExtension.toLowerCase()

        if (codeExtensions.includes(lowerCaseExtension)) {
            return 'code'
        } else if (imageExtensions.includes(lowerCaseExtension)) {
            return 'image'
        } else if (pdfExtensions.includes(lowerCaseExtension)) {
            return 'pdf'
        } else if (archiveExtensions.includes(lowerCaseExtension)) {
            return 'archive'
        } else if (wordExtensions.includes(lowerCaseExtension)) {
            return 'word'
        } else if (videoExtensions.includes(lowerCaseExtension)) {
            return 'video'
        } else if (powerpointExtensions.includes(lowerCaseExtension)) {
            return 'powerpoint'
        } else if (textExtensions.includes(lowerCaseExtension)) {
            return 'text'
        } else if (audioExtensions.includes(lowerCaseExtension)) {
            return 'audio'
        } else if (excelExtensions.includes(lowerCaseExtension)) {
            return 'excel'
        } else {
            return 'unknown'
        }
    }

    startResize (event: MouseEvent): void {
        event.preventDefault()
        event.stopPropagation()

        this.resizeStartY = event.clientY
        this.resizeStartHeight = this.host.nativeElement.getBoundingClientRect().height

        this.resizeMoveHandler = (moveEvent: MouseEvent) => {
            if (this.resizeStartY === null) {
                return
            }
            const delta = this.resizeStartY - moveEvent.clientY
            const parentHeight = this.host.nativeElement.parentElement?.getBoundingClientRect().height ?? window.innerHeight
            const minHeight = 200
            const maxHeight = Math.round(parentHeight * 0.95)
            const nextHeight = Math.max(minHeight, Math.min(maxHeight, this.resizeStartHeight + delta))
            this.host.nativeElement.style.height = `${Math.round(nextHeight)}px`
        }

        this.resizeUpHandler = () => this.stopResize()
        document.addEventListener('mousemove', this.resizeMoveHandler)
        document.addEventListener('mouseup', this.resizeUpHandler)
    }

    private stopResize (): void {
        if (this.resizeMoveHandler) {
            document.removeEventListener('mousemove', this.resizeMoveHandler)
        }
        if (this.resizeUpHandler) {
            document.removeEventListener('mouseup', this.resizeUpHandler)
        }
        this.resizeMoveHandler = null
        this.resizeUpHandler = null
        this.resizeStartY = null
    }

    getIcon (item: SFTPFile): string {
        if (item.isDirectory) {
            return 'fas fa-folder text-info'
        }
        if (item.isSymlink) {
            return 'fas fa-link text-warning'
        }
        const fileMatch = /\.([^.]+)$/.exec(item.name)
        const extension = fileMatch ? fileMatch[1] : null
        if (extension !== null) {
            const fileType = this.getFileType(extension)

            switch (fileType) {
                case 'unknown':
                    return 'fas fa-file'
                default:
                    return `fa-solid fa-file-${fileType} `
            }
        }
        return 'fas fa-file'
    }

    goUp (): void {
        this.navigate(path.dirname(this.path))
    }

    editPath (): void {
        this.editingPath = this.path || '/'
        this.pendingPathFocus = true
    }

    cancelEditPath (): void {
        this.editingPath = null
        this.pendingPathFocus = false
    }

    ngAfterViewChecked (): void {
        if (!this.pendingPathFocus) {
            return
        }
        const input = this.pathInput?.nativeElement
        if (!input) {
            return
        }
        input.focus()
        input.select()
        this.pendingPathFocus = false
    }

    async confirmPath (): Promise<void> {
        const target = this.editingPath?.trim()
        this.editingPath = null
        if (target && target !== this.path) {
            await this.navigate(target)
        }
    }

    async open (item: SFTPFile): Promise<void> {
        if (item.isDirectory) {
            await this.navigate(item.fullPath)
        } else if (item.isSymlink) {
            const target = path.resolve(this.path, await this.sftp.readlink(item.fullPath))
            const stat = await this.sftp.stat(target)
            if (stat.isDirectory) {
                await this.navigate(item.fullPath)
            } else {
                await this.download(item.fullPath, stat.mode, stat.size)
            }
        } else {
            await this.download(item.fullPath, item.mode, item.size)
        }
    }

    async openCreateDirectoryModal (): Promise<void> {
        const modal = this.ngbModal.open(SFTPCreateDirectoryModalComponent)
        const directoryName = await modal.result.catch(() => null)
        if (directoryName?.trim()) {
            this.sftp.mkdir(path.join(this.path, directoryName)).then(() => {
                this.notifications.notice('The directory was created successfully')
                this.navigate(path.join(this.path, directoryName))
            }).catch(() => {
                this.notifications.error('The directory could not be created')
            })
        }
    }

    async upload (): Promise<void> {
        // silent: true suppresses the global "File transfers" widget —
        // we render inline progress rows in the SFTP panel and don't
        // want to double up.
        const transfers = await this.platform.startUpload({ multiple: true, silent: true })
        if (!transfers.length) {
            return
        }
        // The folder the user looked at when choosing, even if they navigate meanwhile
        const dir = this.path
        if (!await this.confirmReplace(dir, transfers)) {
            this.cancelUploads(transfers)
            return
        }
        await Promise.all(transfers.map(t => this.uploadOne(t, dir)))
    }

    async uploadFolder (): Promise<void> {
        const transfer = await this.platform.startUploadDirectory(undefined, true)
        await this.uploadOneFolder(transfer)
    }

    /** Uploads a picked or dropped tree into the current folder. */
    async uploadOneFolder (transfer: DirectoryUpload): Promise<void> {
        const dir = this.path
        const items = transfer.getChildrens()
        if (!items.length) {
            return
        }
        if (!await this.confirmReplace(dir, items)) {
            this.cancelUploads(items)
            return
        }
        try {
            await this.uploadTree(dir, items)
        } catch (error) {
            this.notifications.error(uploadStoppedMessage(transfer.getName(), { done: 0, total: 0 }, error))
        }
        if (this.path === dir) {
            await this.navigate(this.path)
        }
    }

    async uploadOne (transfer: FileUpload, dir = this.path, { earlier = null, replaces }: { earlier?: UploadedFrom|null, replaces?: TransferRow } = {}): Promise<void> {
        const savedPath = this.path
        const remotePath = path.join(dir, transfer.getName())
        // A Retry goes on from the bytes already sent, when the local file hasn't changed
        let resumeAt = earlier ? await this.sftp.uploadResumeOffset(remotePath, transfer, earlier).catch(() => 0) : 0
        if (resumeAt && !await transfer.startAt(resumeAt)) {
            resumeAt = 0
        }
        // After startAt: the bytes sent before don't count as speed
        const row = this.addTransferRow(transfer, false, replaces)
        try {
            // A cancel ends it without an error
            await this.sendFile(remotePath, transfer, { row, resumeAt })
            this.removeTransferRow(row)
        } catch (error) {
            const done = transfer.getCompletedBytes()
            const next = this.destroyed ? undefined : done > 0 && !(error instanceof PartialUploadMismatch) ? 'Retry goes on from there.' : 'Use Retry to send it again.'
            this.notifications.error(uploadStoppedMessage(transfer.getName(), { done, total: transfer.getSize(), next }, error))
            if (this.destroyed) {
                // No panel, no Retry
                void this.discardUpload(remotePath, transfer)
                return
            }
            const localPath = transfer.getLocalPath()
            const from: UploadedFrom = { size: transfer.getSize(), modifiedTime: transfer.getModifiedTime() }
            this.failTransferRow(row, error, {
                retry: localPath ? () => this.uploadAgain(localPath, dir, { earlier: from, replaces: row }) : null,
                discard: () => this.discardUpload(remotePath, transfer),
            })
            // Nothing new in the folder (and after a dropped link the listing would fail too)
            return
        }
        if (!transfer.isCancelled() && !this.destroyed && this.path === savedPath) {
            await this.navigate(this.path)
        }
    }

    /**
     * Sends one file. After a dropped link it goes on by itself, from the bytes
     * already sent, once the server answers again. A cancel ends it without an error.
     */
    private async sendFile (remotePath: string, transfer: FileUpload, { row, resumeAt = 0 }: { row: TransferRow, resumeAt?: number }): Promise<void> {
        const limit = new FruitlessLimit(FRUITLESS_GOES)
        let { sftp } = this
        this.uploads.set(remotePath, transfer)
        while (true) {
            try {
                await sftp.upload(remotePath, transfer, { resumeAt, keepPartial: true })
                this.uploads.delete(remotePath)
                return
            } catch (error) {
                let problem = error
                const dropped = !sftp.alive || isLinkError(error)
                const next = dropped && limit.again(transfer.getCompletedBytes()) ? await this.waitForConnection(row, { stopped: () => transfer.isCancelled() }) : null
                const from: UploadedFrom = { size: transfer.getSize(), modifiedTime: transfer.getModifiedTime() }
                const reopened = !!next && await transfer.reopen().catch((reason: unknown) => {
                    problem = reason
                    return false
                })
                if (transfer.isCancelled()) {
                    void this.discardUpload(remotePath, transfer)
                    return
                }
                if (!next || !reopened) {
                    transfer.cancel() // It ends here
                    throw problem
                }
                resumeAt = await next.uploadResumeOffset(remotePath, transfer, from).catch(() => 0)
                if (resumeAt && !await transfer.startAt(resumeAt)) {
                    resumeAt = 0
                }
                row.samples = []
                sftp = next
            }
        }
    }

    /** Deletes a stopped upload's partial file, once there's a connection, unless a newer upload uses it by then. */
    private async discardUpload (remotePath: string, transfer: FileUpload): Promise<void> {
        const sftp = await this.waitForConnection({ waiting: 0, cancelled: false }, { first: 0 })
        if (this.uploads.get(remotePath) === transfer) {
            this.uploads.delete(remotePath)
            await sftp?.unlink(SFTPSession.partialUploadPath(remotePath)).catch(() => null)
        }
    }

    /** Retry: the same local file into the same folder (no replace question: it was asked the first time). */
    private async uploadAgain (localPath: string, dir: string, again: { earlier: UploadedFrom, replaces: TransferRow }): Promise<void> {
        const transfers = await this.platform.startUpload({ multiple: false, silent: true }, [localPath]).catch((error: unknown) => {
            this.notifications.error(`Can't upload ${path.basename(localPath)} again: ${transferErrorText(error)}`)
            return []
        })
        await Promise.all(transfers.map(t => this.uploadOne(t, dir, again)))
    }

    /** Folders first, then a few files at a time. The first failure stops it (files running finish). */
    private async uploadTree (remoteDir: string, items: (FileUpload|DirectoryUpload)[]): Promise<void> {
        const queue = { limit: new JobLimit(FOLDER_PARALLEL_FILES), jobs: [] as Promise<void>[] }
        await this.queueTreeUploads(remoteDir, items, queue)
        await Promise.all(queue.jobs)
    }

    private async queueTreeUploads (remoteDir: string, items: (FileUpload|DirectoryUpload)[], queue: { limit: JobLimit, jobs: Promise<void>[] }): Promise<void> {
        const { limit, jobs } = queue
        for (const t of items) {
            const remotePath = path.join(remoteDir, t.getName())
            if (t instanceof DirectoryUpload) {
                if (!limit.failed) {
                    try {
                        await this.overDrops({ waiting: 0, cancelled: false }, sftp => sftp.mkdir(remotePath))
                    } catch {
                        // Intentionally ignoring errors from making duplicate dirs.
                    }
                }
                await this.queueTreeUploads(remotePath, t.getChildrens(), queue)
            } else {
                let started = false
                const job = limit.run(async () => {
                    started = true
                    await this.uploadTreeFile(remotePath, t)
                })
                // Never started (an earlier file failed): close the local file. Errors reach uploadTree.
                job.catch(() => {
                    if (!started) {
                        t.cancel()
                    }
                })
                jobs.push(job)
            }
        }
    }

    private async uploadTreeFile (remotePath: string, t: FileUpload): Promise<void> {
        const row = this.addTransferRow(t, false)
        try {
            await this.sendFile(remotePath, t, { row })
            this.removeTransferRow(row)
        } catch (error) {
            // The folder stops here; uploading it again picks up from the start
            void this.discardUpload(remotePath, t)
            this.failTransferRow(row, error, {})
            throw error
        }
    }

    /**
     * An upload replaces remote files of the same name, so ask once per batch.
     * Cancel uploads nothing at all (not even the new files): a half-done batch is harder to reason about.
     */
    private async confirmReplace (remoteDir: string, items: (FileUpload|DirectoryUpload)[]): Promise<boolean> {
        const existing = await this.findExistingTargets(remoteDir, items)
        if (!existing.length) {
            return true
        }
        const text = replacePromptText(existing.map(p => path.relative(remoteDir, p)))
        const { response } = await this.platform.showMessageBox({
            type: 'warning',
            message: text.message,
            detail: text.detail,
            buttons: ['Cancel', 'Replace'],
            defaultId: 0,
            cancelId: 0,
        })
        return response === 1
    }

    /** Remote files an upload would replace. Lists each remote folder that exists once, rather than a stat per file. */
    private async findExistingTargets (remoteDir: string, items: (FileUpload|DirectoryUpload)[]): Promise<string[]> {
        const listing = await this.sftp.readdir(remoteDir).catch(() => null)
        if (!listing && !await this.remoteExists(remoteDir)) {
            // A folder that doesn't exist yet has nothing to replace
            return []
        }
        const names = listing ? new Set(listing.map(x => x.name)) : null
        const found: string[] = []
        for (const item of items) {
            const remotePath = path.join(remoteDir, item.getName())
            // A folder that exists but can't be listed: check entries one by one
            const exists = names ? names.has(item.getName()) : await this.remoteExists(remotePath)
            if (!exists) {
                continue
            }
            if (item instanceof DirectoryUpload) {
                found.push(...await this.findExistingTargets(remotePath, item.getChildrens()))
            } else {
                found.push(remotePath)
            }
        }
        return found
    }

    private remoteExists (remotePath: string): Promise<boolean> {
        return this.sftp.stat(remotePath).then(() => true, () => false)
    }

    /** Releases the local files a cancelled batch had opened. */
    private cancelUploads (items: (FileUpload|DirectoryUpload)[]): void {
        for (const item of items) {
            if (item instanceof DirectoryUpload) {
                this.cancelUploads(item.getChildrens())
            } else {
                item.cancel()
            }
        }
    }

    /** Downloads one file, asking where to save it. */
    async download (itemPath: string, mode: number, size: number): Promise<void> {
        await this.downloadFile({ itemPath, mode, size })
    }

    /** While it starts or runs, another click on the file (a double-click) does nothing. */
    private async downloadFile ({ itemPath, mode, size, filePath, earlier, replaces }: DownloadRequest): Promise<void> {
        if (this.downloadsRunning.has(itemPath)) {
            return
        }
        this.downloadsRunning.add(itemPath)
        try {
            // The file as it is now: a Retry goes on only if it hasn't changed since.
            // (A modified time of 0 is one the server didn't report: then it starts over.)
            let remote = await this.sftp.stat(itemPath).then(file => ({ size: file.size, modified: file.modified.getTime() }), (error: unknown) => {
                if (earlier) {
                    // Starting over would throw away what's there
                    throw error
                }
                return null
            })
            const same = (file: { size: number, modified: number }, before = remote) => !!before?.modified && before.size === file.size && before.modified === file.modified
            const { download, state } = await this.openDownload({ itemPath, mode, size: remote?.size ?? size, filePath, earlier: earlier && same(earlier) ? earlier : undefined })
            if (!download) {
                return
            }
            const row = this.addTransferRow(download, true, replaces)
            try {
                // A cancel ends it without an error
                const goOn = this.goOnWhenSame(row, { itemPath, transfer: download, same: file => {
                    const now = { size: file.size, modified: file.modified.getTime() }
                    if (!remote && !download.getCompletedBytes() && now.size === download.getSize()) {
                        // Clicked without a connection: nothing to mix it with yet
                        remote = now
                    }
                    return same(now)
                } })
                await this.sftp.download(itemPath, download, { keepPart: true, state, goOn })
                this.removeTransferRow(row)
                if (!download.isCancelled()) {
                    this.notifications.notice(`Downloaded ${download.getName()} (${transferSize(download.getCompletedBytes())})`)
                }
            } catch (error) {
                const next = SFTPSession.canSeek && !this.destroyed ? 'Retry goes on from where it stopped.' : undefined
                this.notifications.error(downloadStoppedMessage(download.getName(), { done: download.getCompletedBytes(), total: download.getSize(), next }, error))
                if (this.destroyed) {
                    // No panel, no Retry
                    await download.discardPart()
                    return
                }
                const savedTo = download.getLocalPath() ?? undefined
                const stopped = remote ? { ...remote, state, done: download.getCompletedBytes() } : undefined
                this.failTransferRow(row, error, {
                    retry: () => this.downloadFile({ itemPath, mode, size, filePath: savedTo, earlier: stopped, replaces: row }),
                    discard: () => download.discardPart(),
                })
            }
        } finally {
            this.downloadsRunning.delete(itemPath)
        }
    }

    /** A Retry of an unchanged file goes on from the part kept; otherwise a new download. */
    private async openDownload ({ itemPath, mode, size, filePath, earlier }: DownloadRequest): Promise<{ download: FileDownload|null, state: DownloadState }> {
        // silent: the panel shows the transfer itself (the global list gets it if the panel closes)
        if (earlier?.state.missing.length && filePath && SFTPSession.canSeek) {
            const { state, done } = earlier
            const download = await this.platform.resumeDownload({ filePath, mode, size, done, silent: true })
            if (download) {
                return { download, state }
            }
        }
        const download = await this.platform.startDownload(safeLocalName(path.basename(itemPath)) ?? 'download', mode, size, true, filePath)
        return { download, state: { missing: [] } }
    }

    /** For SFTPSession.download: after a dropped link, go on once the server answers, if it still has the same file. */
    private goOnWhenSame (row: TransferRow, { itemPath, transfer, same }: { itemPath: string, transfer: FileTransfer, same: (file: SFTPFile) => boolean }): () => Promise<SFTPSession|null> {
        const limit = new FruitlessLimit(FRUITLESS_GOES)
        return async () => limit.again(transfer.getCompletedBytes())
            ? this.waitForConnection(row, { stopped: () => transfer.isCancelled(), check: async sftp => same(await sftp.stat(itemPath)) })
            : null
    }

    /**
     * Waits until the tab has a connection and the server answers over it. Null
     * when the user ended the transfer (or `stopped`), no connection will come,
     * it takes too long, or `check` says no.
     */
    private async waitForConnection (row: Pick<TransferRow, 'waiting'|'cancelled'>, { stopped = () => false, check = async () => true, first = CONNECTION_POLL }: { stopped?: () => boolean, check?: (sftp: SFTPSession) => Promise<boolean>, first?: number } = {}): Promise<SFTPSession|null> {
        const until = Date.now() + CONNECTION_WAIT
        row.waiting++
        this.refreshTransferRows()
        try {
            for (let pause = first; Date.now() < until; pause = CONNECTION_POLL) {
                await new Promise(resolve => setTimeout(resolve, pause))
                const session = this.currentSession()
                if (session === undefined || row.cancelled || stopped()) {
                    return null
                }
                // (Its SFTP may not open at the first try: the next round asks again)
                const sftp = await session?.openSFTP().catch(() => null)
                if (!sftp) {
                    continue
                }
                try {
                    // Any answer will do, also "no such file"
                    await sftp.stat('/').catch((error: unknown) => {
                        if (!sftp.alive || isLinkError(error)) {
                            throw error
                        }
                    })
                    if (!await check(sftp)) {
                        return null
                    }
                    if (!this.sftp.alive) {
                        // The panel's own is still being replaced (see reopenSFTP)
                        this.sftp = sftp
                    }
                    return sftp
                } catch (error) {
                    if (sftp.alive && !isLinkError(error)) {
                        return null
                    }
                }
            }
            return null
        } finally {
            row.waiting--
            this.refreshTransferRows()
        }
    }

    /** Runs a listing (or another step of a folder transfer) again after a dropped link, once the server answers. */
    private async overDrops<T> (row: Pick<TransferRow, 'waiting'|'cancelled'> & Partial<TransferRow>, step: (sftp: SFTPSession) => Promise<T>): Promise<T> {
        const limit = new FruitlessLimit(FRUITLESS_GOES)
        let { sftp } = this
        while (true) {
            try {
                return await step(sftp)
            } catch (error) {
                const dropped = !sftp.alive || isLinkError(error)
                const next = dropped && limit.again(0) ? await this.waitForConnection(row, { stopped: () => !!row.transfer?.isCancelled() }) : null
                if (!next) {
                    throw error
                }
                sftp = next
            }
        }
    }

    cancelTransfer (row: TransferRow): void {
        row.cancelled = true
        row.transfer.cancel()
        this.removeTransferRow(row)
        // One that stopped and waits to go on (Retry) left a part
        row.discard?.().catch(() => null)
    }

    /** The row stays, waiting, until the server answers: without a connection a Retry couldn't tell what's still good. */
    async retryTransfer (row: TransferRow): Promise<void> {
        const { failed, retry } = row
        if (!retry) {
            return
        }
        row.failed = null
        let problem = failed
        if (await this.waitForConnection(row, { first: 0 })) {
            await retry().catch((error: unknown) => {
                problem = transferErrorText(error)
                this.notifications.error(`Can't go on with ${row.transfer.getName()}: ${problem}`)
            })
        }
        if (this.transferRows.includes(row)) {
            // Nothing started: it can be tried again
            row.failed = problem
            this.refreshTransferRows()
        }
    }

    dismissTransfer (row: TransferRow): void {
        this.removeTransferRow(row)
        row.discard?.().catch(() => null)
    }

    transferPercent (row: TransferRow): number {
        const total = row.transfer.getSize()
        return total > 0 ? Math.min(100, row.transfer.getCompletedBytes() / total * 100) : 0
    }

    /** `replaces`: the stopped transfer's row it takes over (Retry). */
    private addTransferRow (transfer: FileTransfer, download: boolean, replaces?: TransferRow): TransferRow {
        const row: TransferRow = { transfer, download, detail: '', waiting: 0, cancelled: false, failed: null, retry: null, discard: null, samples: [] }
        this.transferRows = replaces && this.transferRows.includes(replaces) ? this.transferRows.map(r => r === replaces ? row : r) : [...this.transferRows, row]
        this.refreshTransferRows()
        this.transferPollTimer ??= setInterval(() => this.refreshTransferRows(), 500)
        return row
    }

    private removeTransferRow (row: TransferRow): void {
        this.transferRows = this.transferRows.filter(r => r !== row)
        this.stopTransferPollIfIdle()
    }

    private failTransferRow (row: TransferRow, error: unknown, { retry = null, discard = null }: Pick<Partial<TransferRow>, 'retry'|'discard'>): void {
        if (!this.transferRows.includes(row)) {
            // Cancelled meanwhile
            discard?.().catch(() => null)
            return
        }
        row.failed = transferErrorText(error)
        row.retry = retry
        row.discard = discard
        this.transferRows = [...this.transferRows]
        this.stopTransferPollIfIdle()
    }

    private stopTransferPollIfIdle (): void {
        if (this.transferPollTimer && this.transferRows.every(r => r.failed)) {
            clearInterval(this.transferPollTimer)
            this.transferPollTimer = null
        }
    }

    private refreshTransferRows (): void {
        const now = Date.now()
        for (const row of this.transferRows) {
            if (row.failed) {
                continue
            }
            const done = row.transfer.getCompletedBytes()
            if (row.waiting) {
                // No speed, and none carried over the pause
                row.samples = []
                row.detail = transferDetail({ done, total: row.transfer.getSize() }, 0)
                continue
            }
            row.samples.push({ at: now, bytes: done })
            // The speed over the last 10 seconds: steady enough for a time left
            while (row.samples.length > 2 && now - row.samples[0].at > 10_000) {
                row.samples.shift()
            }
            const [first] = row.samples
            const speed = now > first.at ? (done - first.bytes) * 1000 / (now - first.at) : 0
            row.detail = transferDetail({ done, total: row.transfer.getSize() }, speed)
        }
        this.transferRows = [...this.transferRows]
    }

    async downloadFolder (folder: SFTPFile, replaces?: TransferRow): Promise<void> {
        try {
            // The folder's name comes from the server: one plain name only.
            const transfer = await this.platform.startDownloadDirectory(safeLocalName(folder.name) ?? 'download', 0, true)
            if (!transfer) {
                return
            }

            const row = this.addTransferRow(transfer, true, replaces)
            // Start background size calculation and download simultaneously
            const sizeCalculationPromise = this.calculateFolderSizeAndUpdate(folder, transfer, row)
            const skipped: string[] = []
            // Folders as they're listed, files a few at a time; the first failure stops it
            const limit = new JobLimit(FOLDER_PARALLEL_FILES)
            const jobs: Promise<void>[] = []
            const downloadPromise = this.downloadFolderRecursive(folder, transfer, { relativePath: '', skipped, limit, jobs, row })
                .then(async () => { await Promise.all(jobs) })

            try {
                await Promise.all([sizeCalculationPromise, downloadPromise])
                if (transfer.isCancelled()) {
                    return
                }
                transfer.setStatus('')
                transfer.setCompleted(true)
                this.removeTransferRow(row)
                this.notifications.notice(`Downloaded ${transfer.getName()} (${transferSize(transfer.getCompletedBytes())})`)
                if (skipped.length) {
                    this.notifications.error(`Skipped ${skipped.length} item(s) whose names can't be used on this computer: ${skipped.slice(0, 3).map(n => JSON.stringify(n)).join(', ')}${skipped.length > 3 ? '…' : ''}`)
                }
            } catch (error) {
                const cancelled = transfer.isCancelled()
                transfer.cancel()
                if (cancelled) {
                    // Stopped with ×: the files done so far stay
                    return
                }
                this.failTransferRow(row, error, { retry: () => this.downloadFolder(folder, row) })
                throw error
            } finally {
                transfer.close()
            }
        } catch (error) {
            this.notifications.error(`Downloading ${folder.name} stopped: ${transferErrorText(error)}. The files done so far were kept.`)
        }
    }

    private async calculateFolderSizeAndUpdate (folder: SFTPFile, transfer: DirectoryDownload, row: TransferRow) {
        let totalSize = 0
        const items = await this.overDrops(row, sftp => sftp.readdir(folder.fullPath))
        for (const item of items) {
            if (item.isDirectory) {
                totalSize += await this.calculateFolderSizeAndUpdate(item, transfer, row)
            } else {
                totalSize += item.size
            }
            transfer.setTotalSize(totalSize)
        }
        return totalSize
    }

    private async downloadFolderRecursive (folder: SFTPFile, transfer: DirectoryDownload, walk: { relativePath: string, skipped: string[], limit: JobLimit, jobs: Promise<void>[], row: TransferRow }): Promise<void> {
        const { relativePath, skipped, limit, jobs, row } = walk
        const items = await this.overDrops(row, sftp => sftp.readdir(folder.fullPath))

        for (const item of items) {
            if (transfer.isCancelled()) {
                throw new Error('Download cancelled')
            }
            if (limit.failed) {
                // A file failed: its error ends the download (see downloadFolder)
                return
            }

            // Names come from the server; one with `\` or `..` could land outside
            // the chosen folder (on Windows), so it's skipped and reported.
            const name = safeLocalName(item.name)
            if (!name) {
                skipped.push(item.name)
                continue
            }
            const itemRelativePath = relativePath ? `${relativePath}/${name}` : name

            if (item.isDirectory) {
                await transfer.createDirectory(itemRelativePath)
                await this.downloadFolderRecursive(item, transfer, { ...walk, relativePath: itemRelativePath })
            } else {
                const job = limit.run(async () => {
                    if (transfer.isCancelled()) {
                        throw new Error('Download cancelled')
                    }
                    transfer.setStatus(itemRelativePath)
                    const fileDownload = await transfer.createFile(itemRelativePath, item.mode, item.size)
                    const same = (file: SFTPFile) => item.modified.getTime() > 0 && file.size === item.size && file.modified.getTime() === item.modified.getTime()
                    await this.sftp.download(item.fullPath, fileDownload, { goOn: this.goOnWhenSame(row, { itemPath: item.fullPath, transfer: fileDownload, same }) })
                })
                // Its error reaches downloadFolder through the jobs list
                job.catch(() => null)
                jobs.push(job)
            }
        }
    }

    getModeString (item: SFTPFile): string {
        return modeString(item.mode, item.isDirectory ? 'directory' : item.isSymlink ? 'symlink' : 'file')
    }

    async buildContextMenu (item: SFTPFile): Promise<MenuItemOptions[]> {
        let items: MenuItemOptions[] = []
        for (const section of await Promise.all(this.contextMenuProviders.map(x => x.getItems(item, this)))) {
            items.push({ type: 'separator' })
            items = items.concat(section)
        }
        return items.slice(1)
    }

    async showContextMenu (item: SFTPFile, event: MouseEvent): Promise<void> {
        event.preventDefault()
        this.platform.popupContextMenu(await this.buildContextMenu(item), event)
    }

    get shouldShowCWDTip (): boolean {
        return !window.localStorage.sshCWDTipDismissed
    }

    dismissCWDTip (): void {
        window.localStorage.sshCWDTipDismissed = 'true'
    }

    /** The guide's part on it (in the user guide window). */
    openCWDHelp (): void {
        try {
            const { ipcRenderer } = require('electron')
            ipcRenderer.send('open-help-window', 'sftp', 'Working directory detection')
        } catch {
            // No guide window outside the desktop app
        }
    }

    close (): void {
        this.closed.emit()
    }

    clearFilter (): void {
        this.showFilter = false
        this.filterText = ''
        this.updateFilteredList()
    }

    onFilterChange (): void {
        this.updateFilteredList()
    }

    private updateFilteredList (): void {
        if (!this.fileList) {
            this.filteredFileList = []
            return
        }

        if (!this.showFilter || this.filterText.trim() === '') {
            this.filteredFileList = this.fileList
            return
        }

        this.filteredFileList = this.fileList.filter(item =>
            item.name.toLowerCase().includes(this.filterText.toLowerCase()),
        )
    }
}
