import { Injectable } from '@angular/core'
import axios from 'axios'
import { BehaviorSubject } from 'rxjs'

import { Logger, LogService, ConfigService, UpdaterService, PlatformService, TranslateService } from 'tlink-core'
import { ElectronService } from '../services/electron.service'

// Releases are published on this repo's GitHub Releases. Windows and Linux
// AppImage builds carry an electron-updater feed on them (scripts/
// update-feed.mjs): updates download in the background and install on quit.
// Elsewhere (macOS needs a signed app; deb/rpm/portable can't replace
// themselves), or when that feed fails, this check finds the newer release
// and Update opens its page.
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
 * build, and on Linux only an AppImage (APPIMAGE is set when one runs).
 */
export function canSelfUpdate (platform: string, env: Record<string, string | undefined>): boolean {
    if (env.PORTABLE_EXECUTABLE_FILE) {
        return false
    }
    return platform !== 'linux' || !!env.APPIMAGE
}

@Injectable()
export class ElectronUpdaterService extends UpdaterService {
    private logger: Logger
    private downloaded: Promise<boolean>
    private electronUpdaterAvailable = true
    private updateURL: string|null = null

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
    ) {
        super()
        this.logger = log.create('updater')

        // The app checks at launch and every 12 hours (AppRootComponent).
        if (!canSelfUpdate(process.platform, process.env)) {
            this.electronUpdaterAvailable = false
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
                done(this.downloaded)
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
        if (!this.electronUpdaterAvailable) {
            await this.electron.shell.openExternal(this.updateURL ?? RELEASES_PAGE_URL)
        } else {
            if ((await this.platform.showMessageBox(
                {
                    type: 'warning',
                    message: this.translate.instant('Installing the update will close all tabs and restart Tlink.'),
                    buttons: [
                        this.translate.instant('Update'),
                        this.translate.instant('Cancel'),
                    ],
                    defaultId: 0,
                    cancelId: 1,
                },
            )).response === 0) {
                await this.downloaded
                this.electron.ipcRenderer.send('updater:quit-and-install')
            }
        }
    }

    private listenToElectronUpdater (): void {
        this.electron.ipcRenderer.on('updater:update-available', (_event, info) => {
            this.logger.info('Update available')
            if (info?.version) {
                this.updateVersion$.next(info.version)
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
            }
        })

        this.electron.ipcRenderer.on('updater:error', (_event, err) => {
            this.logger.warn('Electron updater failed, using GitHub releases', err)
            this.electronUpdaterAvailable = false
        })

        this.downloaded = new Promise<boolean>(resolve => {
            this.electron.ipcRenderer.once('updater:update-downloaded', () => resolve(true))
        })
    }

    /** Looks for a newer release on GitHub; Update then opens its page. */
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
