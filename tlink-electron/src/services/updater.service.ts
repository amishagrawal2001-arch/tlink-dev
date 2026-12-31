import { Injectable, NgZone } from '@angular/core'
import axios from 'axios'
import { BehaviorSubject } from 'rxjs'

import { Logger, LogService, ConfigService, UpdaterService, UpdateDownload, PlatformService, TranslateService, downloadErrorText } from 'tlink-core'
import { ElectronService } from '../services/electron.service'

// Releases are published on this repo's GitHub Releases. Windows and Linux
// AppImage builds carry an electron-updater feed on them (scripts/
// update-feed.mjs): updates download in the background and install on quit.
// macOS builds download the release's dmg and swap the app themselves
// (app/lib/macUpdate.ts): electron-updater installs only apps signed with a
// Developer ID there. Elsewhere (deb/rpm/portable can't replace themselves),
// or when those fail, this check finds the newer release and Update opens
// its page.
const LATEST_RELEASE_URL = 'https://api.github.com/repos/amishagrawal2001-arch/tlink-dev/releases/latest'
const RELEASES_PAGE_URL = 'https://github.com/amishagrawal2001-arch/tlink-dev/releases/latest'

/**
 * True when release `latest` is newer than `current` (x.y.z; a pre-release
 * such as 2.1.8-nightly.3 comes before 2.1.8). Unparseable versions never
 * count as newer, so a dev build isn't told to update.
 */
export function isNewerVersion (latest: string, current: string): boolean {
    const parse = (version: string) => {
        const match = /^v?(\d+)\.(\d+)\.(\d+)(-\S+)?$/.exec(version.trim())
        return match ? { parts: [match[1], match[2], match[3]].map(Number), prerelease: !!match[4] } : null
    }
    const a = parse(latest)
    const b = parse(current)
    if (!a || !b) {
        return false
    }
    for (let i = 0; i < 3; i++) {
        if (a.parts[i] !== b.parts[i]) {
            return a.parts[i] > b.parts[i]
        }
    }
    return b.prerelease && !a.prerelease
}

/**
 * Whether electron-updater can replace this install: not a Windows portable
 * build, on Linux only an AppImage (APPIMAGE is set when one runs), and not
 * on macOS, which updates through the app's own updater.
 */
export function canSelfUpdate (platform: string, env: Record<string, string | undefined>): boolean {
    if (platform === 'darwin' || env.PORTABLE_EXECUTABLE_FILE) {
        return false
    }
    return platform !== 'linux' || !!env.APPIMAGE
}

@Injectable()
export class ElectronUpdaterService extends UpdaterService {
    private logger: Logger
    /** Windows and Linux: whether the version found last downloaded, and what settles it. */
    private downloaded: Promise<boolean>
    private settleDownload: (ok: boolean) => void
    private electronUpdaterAvailable = true
    private updateURL: string|null = null
    /** macOS: the version being downloaded, and whether it downloaded. */
    private macUpdate: { version: string, downloaded: Promise<boolean> } | null = null
    /** macOS: the release the last check found, for Update to download again after a failure. */
    private macRelease: { version: string, assets: unknown[] } | null = null

    // Enhanced update notification state
    readonly updateAvailable$ = new BehaviorSubject<boolean>(false)
    readonly updateVersion$ = new BehaviorSubject<string>('')
    readonly releaseNotes$ = new BehaviorSubject<string>('')
    readonly downloadProgress$ = new BehaviorSubject<number>(-1)

    // eslint-disable-next-line @typescript-eslint/max-params -- Angular dependency injection
    constructor (
        log: LogService,
        private config: ConfigService,
        private translate: TranslateService,
        private platform: PlatformService,
        private electron: ElectronService,
        private zone: NgZone,
    ) {
        super()
        this.logger = log.create('updater')

        // The app checks at launch and every 12 hours (AppRootComponent).
        if (!canSelfUpdate(process.platform, process.env)) {
            this.electronUpdaterAvailable = false
            if (process.platform === 'darwin') {
                this.listenToMacUpdater()
            }
        } else {
            this.listenToElectronUpdater()
        }
    }

    async check (): Promise<boolean> {
        if (!this.electronUpdaterAvailable) {
            return this.checkLatestRelease()
        }
        const ipc = this.electron.ipcRenderer
        return new Promise<boolean>(resolve => {
            const handlers: Record<string, () => void> = {}
            const done = (result: boolean|Promise<boolean>) => {
                for (const [channel, handler] of Object.entries(handlers)) {
                    ipc.off(channel, handler)
                }
                resolve(result)
            }
            handlers['updater:update-not-available'] = () => {
                this.lastCheckResult = 'up-to-date'
                done(false)
            }
            handlers['updater:update-available'] = () => {
                this.lastCheckResult = 'available'
                // Don't wait for the download (minutes for ~270 MB): Settings
                // shows Update and the download's progress meanwhile.
                done(true)
            }
            // No feed in this build, an unsigned app, offline...: look for a
            // newer release on GitHub instead.
            handlers['updater:error'] = () => done(this.checkLatestRelease())
            for (const [channel, handler] of Object.entries(handlers)) {
                ipc.on(channel, handler)
            }
            try {
                ipc.send('updater:check-for-updates')
            } catch (e) {
                this.electronUpdaterAvailable = false
                this.logger.info('Electron updater unavailable, falling back', e)
                handlers['updater:error']()
            }
        })
    }

    checkWhatsNew (): { version: string, notes: string } | null {
        const currentVersion = this.electron.app.getVersion()
        const lastSeen = this.config.store.lastSeenVersion ?? ''
        if (lastSeen && lastSeen !== currentVersion) {
            this.config.store.lastSeenVersion = currentVersion
            this.config.save()
            return { version: currentVersion, notes: this.releaseNotes$.value }
        }
        if (!lastSeen) {
            this.config.store.lastSeenVersion = currentVersion
            this.config.save()
        }
        return null
    }

    async update (): Promise<void> {
        if (this.download?.state === 'installing') {
            return
        }
        await this.lookForNewer()
        if (this.macUpdate) {
            await this.installMacUpdate(this.macUpdate.downloaded)
        } else if (this.download?.state === 'failed' && this.download.retry && this.macRelease) {
            // The download failed: try it again (it goes on from the part already downloaded).
            void this.downloadMacUpdate(this.macRelease.version, this.macRelease.assets)
        } else if (!this.electronUpdaterAvailable) {
            await this.electron.shell.openExternal(this.updateURL ?? RELEASES_PAGE_URL)
        } else {
            if ((await this.platform.showMessageBox(
                {
                    type: 'warning',
                    message: this.translate.instant('Installing the update will close all tabs and restart NexTerm.'),
                    // The Windows installer runs silently and, with antivirus
                    // scanning every file, can take many minutes; a NexTerm
                    // started meanwhile opens on half-copied files and hangs.
                    detail: process.platform === 'win32'
                        ? this.translate.instant('The new version installs in the background, which can take several minutes. NexTerm opens again by itself when it\'s done; please don\'t start it before then.')
                        : undefined,
                    buttons: [
                        this.translate.instant('Update'),
                        this.translate.instant('Cancel'),
                    ],
                    defaultId: 0,
                    cancelId: 1,
                },
            )).response === 0 && await this.downloaded) {
                this.electron.ipcRenderer.send('updater:quit-and-install')
            }
        }
    }

    /**
     * Before Update installs a version that was downloaded up to 12 hours
     * ago: a newer one, if there is one by now, is downloaded and installed
     * instead. When the check fails, the downloaded version is what there is.
     */
    private async lookForNewer (): Promise<void> {
        if (this.download?.state === 'ready') {
            const before = this.lastCheckResult
            await this.check()
            this.lastCheckResult = before
        }
    }

    /** Asks before closing the app, then has the main process swap in the downloaded version. */
    private async installMacUpdate (downloaded: Promise<boolean>): Promise<void> {
        if (!await downloaded) {
            // The download failed: Settings says why, and Update tries again.
            return
        }
        if ((await this.platform.showMessageBox(
            {
                type: 'warning',
                message: this.translate.instant('Installing the update will close all tabs and restart NexTerm.'),
                buttons: [
                    this.translate.instant('Update'),
                    this.translate.instant('Cancel'),
                ],
                defaultId: 0,
                cancelId: 1,
            },
        )).response === 0) {
            this.electron.ipcRenderer.send('updater:mac-install')
        }
    }

    /** Updates what Settings shows; IPC events arrive outside Angular's zone. */
    private setDownload (download: UpdateDownload|null): void {
        this.zone.run(() => {
            this.download = download
        })
    }

    private listenToMacUpdater (): void {
        this.electron.ipcRenderer.on('updater:mac-progress', (_event, percent: number) => {
            this.downloadProgress$.next(percent)
            if (this.download?.state === 'downloading') {
                this.setDownload({ ...this.download, percent })
            }
        })
        this.electron.ipcRenderer.on('updater:mac-size', (_event, size: number) => {
            if (this.download?.state === 'downloading') {
                this.setDownload({ ...this.download, size })
            }
        })
        this.electron.ipcRenderer.on('updater:mac-installing', (_event, step: 'preparing' | 'password' | 'refused' | 'quit') => {
            const version = this.macUpdate?.version ?? this.download?.version
            if (version) {
                const installing = step === 'preparing' || step === 'password'
                this.setDownload(installing ? { version, state: 'installing', password: step === 'password' } : { version, state: 'ready', refused: step === 'refused' })
            }
        })
        this.electron.ipcRenderer.on('updater:mac-install-failed', (_event, reason: string, options?: { retry?: boolean }) => {
            this.logger.warn('macOS update install failed', reason)
            if (this.download?.state === 'installing') {
                this.setDownload({ version: this.download.version, state: 'ready' })
            }
            if (options?.retry && this.macUpdate) {
                // Only the changed files were downloaded and they didn't make
                // the new version: Settings says why, and Update downloads the whole one.
                const { version } = this.macUpdate
                this.macUpdate = null
                this.setDownload({ version, state: 'failed', error: downloadErrorText(reason), retry: true })
                return
            }
            void this.platform.showMessageBox({
                type: 'warning',
                message: this.translate.instant('The update couldn\'t be installed automatically.'),
                detail: `${reason}\n\n${this.translate.instant('The downloaded disk image is open: drag NexTerm to Applications to replace the old version.')}`,
                buttons: [this.translate.instant('OK')],
                defaultId: 0,
            })
        })
    }

    /**
     * macOS: has the main process download the release's dmg for this build.
     * Resolves true once it downloaded, false if it failed (Update then opens
     * the release page). One download per version.
     */
    private downloadMacUpdate (version: string, assets: unknown[]): Promise<boolean> {
        if (this.macUpdate?.version === version) {
            return this.macUpdate.downloaded
        }
        const ipc = this.electron.ipcRenderer
        const downloaded = new Promise<boolean>(resolve => {
            const handlers: Record<string, (...args: any[]) => void> = {}
            const done = (ok: boolean) => {
                for (const [channel, handler] of Object.entries(handlers)) {
                    ipc.off(channel, handler)
                }
                resolve(ok)
            }
            handlers['updater:mac-downloaded'] = (_event, downloadedVersion: string) => {
                if (downloadedVersion === version) {
                    this.logger.info('Update downloaded:', version)
                    this.setDownload({ version, state: 'ready' })
                    done(true)
                }
            }
            handlers['updater:mac-failed'] = (_event, reason: string) => {
                this.logger.warn('macOS update download failed', reason)
                this.setDownload({ version, state: 'failed', error: downloadErrorText(reason), retry: true })
                done(false)
            }
            for (const [channel, handler] of Object.entries(handlers)) {
                ipc.on(channel, handler)
            }
        })
        this.macUpdate = { version, downloaded }
        this.setDownload({ version, state: 'downloading' })
        downloaded.then(ok => {
            if (!ok && this.macUpdate?.downloaded === downloaded) {
                // A later check tries again.
                this.macUpdate = null
            }
        })
        ipc.send('updater:mac-download', {
            version,
            assets: assets.map((asset: any) => ({
                name: String(asset?.name ?? ''),
                browser_download_url: String(asset?.browser_download_url ?? ''),
                size: Number(asset?.size ?? 0),
                digest: typeof asset?.digest === 'string' ? asset.digest : null,
            })),
        })
        return downloaded
    }

    private listenToElectronUpdater (): void {
        this.electron.ipcRenderer.on('updater:update-available', (_event, info) => {
            this.logger.info('Update available')
            if (info?.version) {
                this.updateVersion$.next(info.version)
            }
            const version = String(info?.version ?? '')
            if (this.download?.state !== 'ready' || this.download.version !== version) {
                if (this.download?.state === 'ready') {
                    // A newer one replaces the version that was waiting here.
                    this.expectDownload()
                }
                this.setDownload({ version, state: 'downloading' })
            }
            this.updateAvailable$.next(true)
            void this.fetchReleaseNotes()
        })

        this.electron.ipcRenderer.on('updater:update-not-available', () => {
            this.logger.info('No updates')
        })

        this.electron.ipcRenderer.on('updater:download-progress', (_event, progress) => {
            if (progress?.percent !== undefined) {
                this.downloadProgress$.next(progress.percent)
                if (this.download?.state === 'downloading') {
                    this.setDownload({ ...this.download, percent: progress.percent })
                }
            }
        })

        this.electron.ipcRenderer.on('updater:error', (_event, err) => {
            if (this.download?.state === 'ready') {
                // Only this check failed: Update can still install what is here.
                this.logger.warn('Update check failed', err)
                return
            }
            this.logger.warn('Electron updater failed, using GitHub releases', err)
            this.electronUpdaterAvailable = false
            this.settleDownload(false)
            if (this.download?.state === 'downloading') {
                // Update then opens the release page (checkLatestRelease); say why first.
                this.setDownload({ version: this.download.version, state: 'failed', error: downloadErrorText(err) })
            }
        })

        this.expectDownload()
        this.electron.ipcRenderer.on('updater:update-downloaded', () => {
            this.setDownload({ version: this.updateVersion$.value, state: 'ready' })
            this.settleDownload(true)
        })
    }

    private expectDownload (): void {
        this.downloaded = new Promise<boolean>(resolve => {
            this.settleDownload = resolve
        })
    }

    /** Looks for a newer release on GitHub; Update then installs it (macOS) or opens its page. */
    private async checkLatestRelease (): Promise<boolean> {
        if (!this.electron.app.isPackaged) {
            // A dev build's version (app/package.json) isn't a release number.
            this.logger.info('Not checking for updates in a dev build')
            this.lastCheckResult = 'dev-build'
            return false
        }
        try {
            const { data } = await axios.get(LATEST_RELEASE_URL, { timeout: 15000 })
            const latest = String(data?.tag_name ?? '').replace(/^v/, '')
            if (!isNewerVersion(latest, this.electron.app.getVersion())) {
                this.logger.info('No updates')
                this.lastCheckResult = 'up-to-date'
                return false
            }
            this.lastCheckResult = 'available'
            this.logger.info('Update available:', latest)
            this.updateURL = data.html_url || RELEASES_PAGE_URL
            this.updateVersion$.next(latest)
            if (data.body) {
                this.releaseNotes$.next(data.body)
            }
            this.updateAvailable$.next(true)
            if (process.platform === 'darwin' && Array.isArray(data.assets)) {
                // Download it, as on Windows; Update then installs it. Not
                // awaited: the ~350 MB dmg took minutes behind a spinning
                // "Check for updates"; Settings shows its progress instead.
                this.macRelease = { version: latest, assets: data.assets }
                void this.downloadMacUpdate(latest, data.assets)
            }
            return true
        } catch (error) {
            this.logger.warn('Update check failed', error)
            this.lastCheckResult = 'failed'
            return false
        }
    }

    private async fetchReleaseNotes (): Promise<void> {
        try {
            const { data } = await axios.get(LATEST_RELEASE_URL, { timeout: 15000 })
            if (data.body) {
                this.releaseNotes$.next(data.body)
            }
            if (data.tag_name) {
                const version = data.tag_name.replace(/^v/, '')
                this.updateVersion$.next(version)
            }
        } catch (error) {
            this.logger.debug('Failed to fetch release notes', error)
        }
    }
}
