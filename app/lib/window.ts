import * as glasstron from 'glasstron'
import { autoUpdater } from 'electron-updater'
import { Subject, Observable, debounceTime } from 'rxjs'
import { BrowserWindow, app, ipcMain, Rectangle, Menu, screen, BrowserWindowConstructorOptions, TouchBar, nativeImage, WebContents, nativeTheme, net, shell } from 'electron'
const ElectronConfig: any = require('electron-config')
import { enable as enableRemote } from '@electron/remote/main'
import * as path from 'path'
import * as fs from 'fs'
import macOSRelease from 'macos-release'
import { compare as compareVersions } from 'compare-versions'

import type { Application } from './app'
import { parseArgs } from './cli'
import { keepOnOwnPage } from './navigation'
import { appBundleFor, downloadMacUpdate, MacInstall, pickMacUpdate, prepareMacInstall, ReleaseAsset, RELEASES_DOWNLOAD_PREFIX, startInstall, swapPaths } from './macUpdate'
import { downloadMacFiles, FilesUnusable, MacFilesDownload, pickMacFiles, prepareMacFilesInstall } from './macPatch'

export interface WindowOptions {
    hidden?: boolean
    width?: number
    height?: number
    windowRole?: 'default'|'code-editor'
}

abstract class GlasstronWindow extends BrowserWindow {
    blurType: string
    abstract setBlur (_: boolean)
}

const macOSVibrancyType: any = process.platform === 'darwin' ? compareVersions(macOSRelease().version || '0.0', '10.14', '>=') ? 'fullscreen-ui' : 'dark' : null

const activityIcon = nativeImage.createFromPath(`${app.getAppPath()}/assets/activity.png`)

// The macOS update download, shared by every window: one download per version.
// The downloaded update: the dmg, or only the files that changed (macPatch.ts).
let macDownload: { version: string, file: Promise<{ dmg: string } | { files: MacFilesDownload }> } | null = null
// Versions whose changed files couldn't be put together: Update downloads their dmg.
const macWholeOnly = new Set<string>()
// An installation under way: put together or waiting for a password (another
// Update does nothing), or `quit`: it waits for the app to quit.
let macInstalling: 'busy' | 'quit' | null = null
// Downloads, and the new version when it's swapped in with an administrator's password.
const macUpdatesDir = (): string => path.join(app.getPath('userData'), 'updates')

export class Window {
    ready: Promise<void>
    isMainWindow = false
    webContents: WebContents
    private visible = new Subject<boolean>()
    private closed = new Subject<void>()
    private window?: GlasstronWindow
    private windowConfig: any
    private windowBounds?: Rectangle
    private closing = false
    private hasCustomSize = false // Track if window was created with custom size (e.g., the code editor)
    private windowRole: 'default'|'code-editor' = 'default'
    private lastVibrancy: { enabled: boolean, type?: string } | null = null
    private disableVibrancyWhileDragging = false
    private touchBarControl: any
    private isFluentVibrancy = false
    private dockHidden = false

    get visible$ (): Observable<boolean> { return this.visible }
    get closed$ (): Observable<void> { return this.closed }

    // eslint-disable-next-line @typescript-eslint/explicit-module-boundary-types
    constructor (private application: Application, private configStore: any, options?: WindowOptions) {
        options = options ?? {}
        this.windowRole = options.windowRole ?? 'default'

        this.windowConfig = new ElectronConfig({ name: 'window' })
        this.windowBounds = this.windowConfig.get('windowBoundaries')

        // Track if this window has a custom size (should not save bounds)
        this.hasCustomSize = !!(options.width && options.height)

        const maximized = this.windowConfig.get('maximized')
        const bwOptions: BrowserWindowConstructorOptions = {
            width: options.width ?? 1500,
            height: options.height ?? 900,
            title: app.getName(),
            minWidth: 400,
            minHeight: 300,
            webPreferences: {
                nodeIntegration: true,
                backgroundThrottling: false,
                contextIsolation: false,
            },
            maximizable: true,
            frame: false,
            show: false,
            backgroundColor: '#00000000',
            acceptFirstMouse: true,
        }

        // Don't use saved bounds if custom size is specified (e.g., for the code editor window)
        if (this.windowBounds && !options.width && !options.height) {
            Object.assign(bwOptions, this.windowBounds)
            const closestDisplay = screen.getDisplayNearestPoint( { x: this.windowBounds.x, y: this.windowBounds.y } )

            const [left1, top1, right1, bottom1] = [this.windowBounds.x, this.windowBounds.y, this.windowBounds.x + this.windowBounds.width, this.windowBounds.y + this.windowBounds.height]
            const [left2, top2, right2, bottom2] = [closestDisplay.bounds.x, closestDisplay.bounds.y, closestDisplay.bounds.x + closestDisplay.bounds.width, closestDisplay.bounds.y + closestDisplay.bounds.height]

            if ((left2 > right1 || right2 < left1 || top2 > bottom1 || bottom2 < top1) && !maximized) {
                bwOptions.x = closestDisplay.bounds.width / 2 - bwOptions.width / 2
                bwOptions.y = closestDisplay.bounds.height / 2 - bwOptions.height / 2
            }
        } else if (options.width && options.height) {
            // Center window on screen if custom size is specified
            const primaryDisplay = screen.getPrimaryDisplay()
            const { width: screenWidth, height: screenHeight } = primaryDisplay.workAreaSize
            bwOptions.x = Math.floor((screenWidth - bwOptions.width) / 2)
            bwOptions.y = Math.floor((screenHeight - bwOptions.height) / 2)
        }

        if (this.configStore.appearance?.frame === 'native') {
            bwOptions.frame = true
        } else {
            bwOptions.titleBarStyle = 'hidden'
            if (process.platform === 'win32') {
                bwOptions.titleBarOverlay = {
                    color: '#00000000',
                }
            }
        }

        if (process.platform === 'darwin') {
            bwOptions.visualEffectState = 'active'
        }

        if (process.platform === 'darwin') {
            this.window = new BrowserWindow(bwOptions) as GlasstronWindow
        } else {
            this.window = new glasstron.BrowserWindow(bwOptions)
        }

        this.webContents = this.window.webContents

        // CSP for the renderer. `connect-src` allows plain HTTP to ANY host so
        // users can point the AI Assistant at self-hosted vLLM / Ollama /
        // Tabby servers on private LAN IPs (10.x / 192.168.x / a corporate
        // intranet). Without `http://*` those get blocked here even though
        // the code is correct — Electron applies CSP to renderer fetches.
        // The app runs from file:// in an Electron context, not a web page,
        // so the main attack surface CSP defends against (XSS-driven
        // exfiltration to attacker-controlled hosts) is already limited by
        // the sandbox + input validation rather than relying on CSP alone.
        this.window.webContents.session.webRequest.onHeadersReceived((details, callback) => {
            // connect-src uses scheme-only forms (`http:` / `https:` / `ws:` / `wss:`)
            // so non-default ports match too. `http://*` and `https://*` are the
            // host-source form, which per CSP spec only matches the scheme's
            // default port (80 / 443) and silently blocks localhost:11434 (Ollama),
            // localhost:8080 (Tabby), 8000 (vLLM), etc. — the exact use case the
            // original comment promised to allow.
            const csp = 'default-src \'self\' \'unsafe-inline\' \'unsafe-eval\' data: blob:; connect-src \'self\' http: https: ws: wss:; img-src \'self\' data: blob: https: http:; font-src \'self\' data:; media-src \'self\' data: blob:;'
            callback({
                responseHeaders: {
                    ...details.responseHeaders,
                    'Content-Security-Policy': [csp],
                },
            })
        })

        this.window.webContents.once('did-finish-load', () => {
            if (process.platform === 'darwin') {
                this.window.setVibrancy(macOSVibrancyType)
            } else if (process.platform === 'win32' && this.configStore.appearance?.vibrancy) {
                this.setVibrancy(true)
            }

            this.setDarkMode(this.configStore.appearance?.colorSchemeMode ?? 'auto')

            if (!options.hidden) {
                if (maximized) {
                    this.window.maximize()
                } else {
                    this.window.show()
                }
                this.window.focus()
                this.window.moveTop()
                application.focus()
            }
        })

        this.window.on('blur', () => {
            if (
                (this.configStore.appearance?.dock ?? 'off') !== 'off' &&
                this.configStore.appearance?.dockHideOnBlur &&
                !BrowserWindow.getFocusedWindow()
            ) {
                this.hide()
            }
        })

        enableRemote(this.window.webContents)

        this.window.loadFile(path.join(app.getAppPath(), 'dist', 'index.html'))

        this.window.webContents.setVisualZoomLevelLimits(1, 1)
        this.window.webContents.setZoomFactor(1)
        this.window.webContents.session.setPermissionCheckHandler(() => true)
        this.window.webContents.session.setDevicePermissionHandler(() => true)

        if (process.platform === 'darwin') {
            this.touchBarControl = new TouchBar.TouchBarSegmentedControl({
                segments: [],
                change: index => this.send('touchbar-selection', index),
            })
            this.window.setTouchBar(new TouchBar({
                items: [this.touchBarControl],
            }))
        } else {
            this.window.setMenu(null)
        }

        this.setupWindowManagement()
        this.setupUpdater()

        this.ready = new Promise(resolve => {
            const listener = event => {
                if (event.sender === this.window.webContents) {
                    ipcMain.removeListener('app:ready', listener as any)
                    resolve()
                }
            }
            ipcMain.on('app:ready', listener)
        })
    }

    makeMain (): void {
        this.isMainWindow = true
        this.window.webContents.send('host:became-main-window')
    }

    setVibrancy (enabled: boolean, type?: string, userRequested?: boolean): void {
        if (userRequested ?? true) {
            this.lastVibrancy = { enabled, type }
        }
        if (process.platform === 'win32') {
            // Electron runs on Windows 10 and later only.
            this.window.blurType = enabled ? type === 'fluent' ? 'acrylic' : 'blurbehind' : null
            try {
                this.window.setBlur(enabled)
                this.isFluentVibrancy = enabled && type === 'fluent'
            } catch (error) {
                console.error('Failed to set window blur', error)
            }
        } else if (process.platform === 'linux') {
            this.window.setBackgroundColor(enabled ? '#00000000' : '#131d27')
            this.window.setBlur(enabled)
        } else {
            this.window.setVibrancy(enabled ? macOSVibrancyType : null)
        }
    }

    setDarkMode (mode: string): void {
        if (process.platform === 'darwin') {
            if ('light' === mode ) {
                nativeTheme.themeSource = 'light'
            } else if ('auto' === mode) {
                nativeTheme.themeSource = 'system'
            } else {
                nativeTheme.themeSource = 'dark'
            }
        }
    }

    focus (): void {
        this.window.focus()
    }

    send (event: string, ...args: any[]): void {
        if (!this.window) {
            return
        }
        this.window.webContents.send(event, ...args)
        if (event === 'host:config-change') {
            const [config] = args
            this.configStore = config
            this.enableDockedWindowStyles(this.isDockedOnTop())
        }
    }

    isDestroyed (): boolean {
        return !this.window || this.window.isDestroyed()
    }

    isFocused (): boolean {
        return this.window.isFocused()
    }

    isVisible (): boolean {
        return this.window.isVisible()
    }

    isDockedOnTop (): boolean {
        return this.isMainWindow && this.configStore.appearance?.dock && this.configStore.appearance?.dock !== 'off' && (this.configStore.appearance?.dockAlwaysOnTop ?? true)
    }

    async hide (): Promise<void> {
        if (process.platform === 'darwin') {
            // Lose focus
            Menu.sendActionToFirstResponder('hide:')
            if (this.isDockedOnTop()) {
                await this.enableDockedWindowStyles(false)
            }
        }
        this.window.blur()
        this.window.hide()
    }

    async show (): Promise<void> {
        await this.enableDockedWindowStyles(this.isDockedOnTop())
        this.window.show()
        this.window.focus()
    }

    async present (): Promise<void> {
        await this.show()
        this.window.moveTop()
    }

    passCliArguments (argv: string[], cwd: string, secondInstance: boolean): void {
        this.send('cli', parseArgs(argv, cwd), cwd, secondInstance)
    }

    private async enableDockedWindowStyles (enabled: boolean) {
        if (process.platform === 'darwin') {
            if (enabled) {
                if (!this.dockHidden) {
                    app.dock.hide()
                    this.dockHidden = true
                }
                this.window.setAlwaysOnTop(true, 'screen-saver', 1)
                if (!this.window.isVisibleOnAllWorkspaces()) {
                    this.window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
                }
                if (this.window.fullScreenable) {
                    this.window.setFullScreenable(false)
                }
            } else {
                if (this.dockHidden) {
                    await app.dock.show()
                    this.dockHidden = false
                }
                if (this.window.isAlwaysOnTop()) {
                    this.window.setAlwaysOnTop(false)
                }
                if (this.window.isVisibleOnAllWorkspaces()) {
                    this.window.setVisibleOnAllWorkspaces(false)
                }
                if (!this.window.fullScreenable) {
                    this.window.setFullScreenable(true)
                }
            }
        }
    }

    private setupWindowManagement () {
        this.window.on('show', () => {
            this.visible.next(true)
            this.send('host:window-shown')
        })

        this.window.on('hide', () => {
            this.visible.next(false)
        })

        const moveSubscription = new Observable<void>(observer => {
            this.window.on('move', () => observer.next())
        }).pipe(debounceTime(250)).subscribe(() => {
            this.send('host:window-moved')
        })

        // Debounced subscription to save window bounds when resized or moved
        const boundsChangeSubscription = new Observable<void>(observer => {
            const resizeHandler = () => {
                if (this.window && !this.window.isDestroyed() && !this.window.isMaximized()) {
                    this.windowBounds = this.window.getBounds()
                    observer.next()
                }
            }
            const moveHandler = () => {
                if (this.window && !this.window.isDestroyed() && !this.window.isMaximized()) {
                    this.windowBounds = this.window.getBounds()
                    observer.next()
                }
            }
            this.window.on('resize', resizeHandler)
            this.window.on('move', moveHandler)

            // Return cleanup function
            return () => {
                this.window.off('resize', resizeHandler)
                this.window.off('move', moveHandler)
            }
        }).pipe(debounceTime(500)).subscribe(() => {
            // Save window bounds to config periodically (debounced to avoid excessive writes)
            // Don't save bounds for windows with custom size (e.g., the code editor window)
            if (this.windowBounds && this.window && !this.window.isDestroyed() && !this.window.isMaximized() && !this.hasCustomSize) {
                this.windowConfig.set('windowBoundaries', this.windowBounds)
            }
        })

        this.window.on('closed', () => {
            moveSubscription.unsubscribe()
            boundsChangeSubscription.unsubscribe()
        })

        this.window.on('enter-full-screen', () => this.send('host:window-enter-full-screen'))
        this.window.on('leave-full-screen', () => this.send('host:window-leave-full-screen'))

        this.window.on('maximize', () => this.send('host:window-maximized'))
        this.window.on('unmaximize', () => {
            this.send('host:window-unmaximized')
            // Save bounds when unmaximized to ensure correct size is restored
            if (!this.hasCustomSize && this.window && !this.window.isDestroyed()) {
                this.windowBounds = this.window.getBounds()
                this.windowConfig.set('windowBoundaries', this.windowBounds)
            }
        })

        this.window.on('close', event => {
            if (!this.closing) {
                event.preventDefault()
                this.send('host:window-close-request')
                return
            }
            // Only save bounds if window doesn't have custom size
            if (!this.hasCustomSize) {
                this.windowConfig.set('windowBoundaries', this.windowBounds)
                this.windowConfig.set('maximized', this.window.isMaximized())
            }
        })

        this.window.on('closed', () => {
            this.destroy()
        })

        // Window bounds are updated in onResize/onMove handlers above and saved
        // periodically via the debounced boundsChangeSubscription

        this.window.on('focus', () => {
            this.send('host:window-focused')
        })

        this.on('ready', () => {
            this.window?.webContents.send('start', {
                config: this.configStore,
                executable: app.getPath('exe'),
                windowID: this.window.id,
                isMainWindow: this.isMainWindow,
                windowRole: this.windowRole,
                userPluginsPath: this.application.userPluginsPath,
            })
        })

        this.on('window-minimize', () => {
            this.window?.minimize()
        })

        this.on('window-set-bounds', (_, bounds) => {
            this.window?.setBounds(bounds)
        })

        this.on('window-set-always-on-top', (_, flag) => {
            this.window?.setAlwaysOnTop(flag)
        })

        this.on('window-set-vibrancy', (_, enabled, type) => {
            this.setVibrancy(enabled, type)
        })

        this.on('window-set-dark-mode', (_, mode) => {
            this.setDarkMode(mode)
        })

        this.on('window-set-window-controls-color', (_, theme) => {
            if (process.platform === 'win32') {
                const symbolColor: string = theme.foreground
                this.window?.setTitleBarOverlay(
                    {
                        symbolColor: symbolColor,
                        height: 32,
                    },
                )
            }
        })

        this.on('window-set-title', (_, title) => {
            this.window?.setTitle(title)
        })

        this.on('window-bring-to-front', () => {
            if (this.window?.isMinimized()) {
                this.window.restore()
            }
            this.present()
        })

        this.on('window-close', () => {
            this.closing = true
            this.window.close()
        })

        this.on('window-set-touch-bar', (_, segments, selectedIndex) => {
            this.touchBarControl.segments = segments.map(s => ({
                label: s.label,
                icon: s.hasActivity ? activityIcon : undefined,
            }))
            this.touchBarControl.selectedIndex = selectedIndex
        })

        keepOnOwnPage(this.window.webContents, address => shell.openExternal(address))

        ipcMain.on('window-set-disable-vibrancy-while-dragging', (event, value) => {
            // Only handle if this message is for this window
            if (event.sender === this.window?.webContents) {
                this.disableVibrancyWhileDragging = value && this.configStore.hacks?.disableVibrancyWhileDragging
            }
        })

        let moveEndedTimeout: any = null
        const onBoundsChange = () => {
            if (!this.lastVibrancy?.enabled || !this.disableVibrancyWhileDragging || !this.isFluentVibrancy) {
                return
            }
            this.setVibrancy(false, undefined, false)
            if (moveEndedTimeout) {
                clearTimeout(moveEndedTimeout)
            }
            moveEndedTimeout = setTimeout(() => {
                this.setVibrancy(this.lastVibrancy.enabled, this.lastVibrancy.type)
            }, 50)
        }
        this.window.on('move', onBoundsChange)
        this.window.on('resize', onBoundsChange)

        ipcMain.on('window-set-traffic-light-position', (event, x, y) => {
            // Only handle if this message is for this window
            if (event.sender === this.window?.webContents) {
                this.window.setWindowButtonPosition({ x, y })
            }
        })

        ipcMain.on('window-set-opacity', (event, opacity) => {
            // Only handle if this message is for this window
            if (event.sender === this.window?.webContents) {
                this.window.setOpacity(opacity)
            }
        })

        this.on('window-set-progress-bar', (_, value) => {
            this.window?.setProgressBar(value, { mode: value < 0 ? 'none' : 'normal' })
        })
    }

    on (event: string, listener: (...args: any[]) => void): void {
        ipcMain.on(event, (e, ...args) => {
            if (e.sender !== this.window?.webContents) {
                return
            }
            listener(e, ...args)
        })
    }

    private setupUpdater () {
        autoUpdater.autoDownload = true
        autoUpdater.autoInstallOnAppQuit = true

        autoUpdater.on('update-available', (info) => {
            this.send('updater:update-available', info)
        })

        autoUpdater.on('update-not-available', () => {
            this.send('updater:update-not-available')
        })

        autoUpdater.on('error', err => {
            this.send('updater:error', err)
        })

        autoUpdater.on('download-progress', (progress) => {
            this.send('updater:download-progress', progress)
        })

        autoUpdater.on('update-downloaded', () => {
            this.send('updater:update-downloaded')
        })

        this.on('updater:check-for-updates', () => {
            autoUpdater.checkForUpdates().then(result => {
                // null: the updater is inactive (an unpackaged app) and no
                // event follows, so the renderer would wait forever.
                if (!result) {
                    this.send('updater:error', 'Updater inactive')
                }
            }).catch(err => {
                this.send('updater:error', err)
            })
        })

        this.on('updater:quit-and-install', () => {
            // Silent, then start the app again: the installer isn't one-click, so without
            // isSilent Windows showed the whole setup wizard (Next, Finish) on every update.
            autoUpdater.quitAndInstall(true, true)
        })

        // macOS (see macUpdate.ts): the renderer passes the newer release it
        // found; this downloads its dmg, then swaps the app after quitting.
        this.on('updater:mac-download', (_event, release: { version: string, assets: ReleaseAsset[] }) => {
            void this.downloadMacUpdate(release)
        })

        this.on('updater:mac-install', () => {
            if (macInstalling === 'quit') {
                // The new version waits for a quit that was cancelled.
                app.quit()
            } else if (!macInstalling) {
                macInstalling = 'busy'
                void this.installMacUpdate().finally(() => {
                    if (macInstalling === 'busy') {
                        macInstalling = null
                    }
                })
            }
        })
    }

    private async downloadMacUpdate (release: { version: string, assets: ReleaseAsset[] }): Promise<void> {
        const update = pickMacUpdate(release, {
            arch: process.arch,
            ollama: fs.existsSync(path.join(process.resourcesPath, 'ollama')),
        })
        if (!update) {
            this.send('updater:mac-failed', `Release ${release.version} has no download for this Mac (${process.arch}).`)
            return
        }
        if (macDownload?.version !== update.version) {
            const broadcast = (channel: string, value: number) => {
                for (const window of BrowserWindow.getAllWindows()) {
                    window.webContents.send(channel, value)
                }
            }
            const dir = macUpdatesDir()
            const fetchFn = (url: string, init?: { headers?: Record<string, string>, signal?: AbortSignal }) => net.fetch(url, init)
            const onProgress = (percent: number) => broadcast('updater:mac-progress', percent)
            const files = macWholeOnly.has(update.version) ? null : pickMacFiles(release, {
                arch: process.arch,
                ollama: fs.existsSync(path.join(process.resourcesPath, 'ollama')),
            })
            const bundle = appBundleFor(process.execPath)
            // Only when the app can replace itself (with an administrator's password where
            // the user can't write /Applications); otherwise the dmg, opened for a drag to Applications.
            const canSwap = bundle !== null && !('error' in swapPaths(bundle, update.version, { stagingDir: dir }))
            const file = (async () => {
                if (files && bundle && canSwap) {
                    try {
                        // Only the files that changed; null when they're most of the dmg anyway.
                        const download = await downloadMacFiles(files, {
                            dir, appBundle: bundle, fetchFn, fullSize: update.size, onProgress,
                            onSize: bytes => broadcast('updater:mac-size', bytes),
                        })
                        if (download) {
                            return { files: download }
                        }
                    } catch (error) {
                        if (!(error instanceof FilesUnusable)) {
                            // The connection: Update tries again, going on from the files already here.
                            throw error
                        }
                        console.warn('macOS update: downloading the whole version instead:', error.message)
                        fs.rmSync(path.join(dir, `${files.base}.files`), { recursive: true, force: true })
                    }
                }
                broadcast('updater:mac-size', update.size)
                return { dmg: await downloadMacUpdate(update, { dir, fetchFn, onProgress }) }
            })()
            macDownload = { version: update.version, file }
            file.catch(() => {
                if (macDownload?.file === file) {
                    macDownload = null
                }
            })
        }
        try {
            await macDownload.file
            this.send('updater:mac-downloaded', update.version)
        } catch (error: any) {
            this.send('updater:mac-failed', String(error?.message ?? error))
        }
    }

    private async installMacUpdate (): Promise<void> {
        const download = macDownload
        const bundle = appBundleFor(process.execPath)
        const result = download ? await download.file.catch(() => null) : null
        if (!download || !result || !bundle) {
            this.send('updater:mac-install-failed', 'There is no downloaded update to install.')
            return
        }
        // Putting it together takes a while: Settings says so.
        this.send('updater:mac-installing', 'preparing')
        if ('files' in result) {
            const prepared = await prepareMacFilesInstall({
                download: result.files, appBundle: bundle, version: download.version, pid: process.pid, stagingDir: macUpdatesDir(),
                releaseUrl: `${RELEASES_DOWNLOAD_PREFIX.replace(/download\/$/, 'tag/')}v${download.version}`,
            })
            if ('error' in prepared) {
                // Download the whole version instead: Settings says why, and Update does that.
                console.warn('macOS update: the changed files didn\'t make the new version:', prepared.error)
                fs.rmSync(result.files.dir, { recursive: true, force: true })
                macWholeOnly.add(download.version)
                macDownload = null
                this.send('updater:mac-install-failed', prepared.error, { retry: true })
                return
            }
            await this.swapMacUpdate(prepared)
            return
        }
        const { dmg } = result
        const prepared = await prepareMacInstall({ dmg, appBundle: bundle, version: download.version, pid: process.pid, stagingDir: macUpdatesDir() })
        if ('error' in prepared) {
            // Can't swap it in place: open the disk image so the user can drag the app over.
            await shell.openPath(dmg)
            this.send('updater:mac-install-failed', prepared.error)
            return
        }
        await this.swapMacUpdate(prepared)
    }

    /**
     * Quits for the new version to be swapped in; where that takes an
     * administrator's password, only once macOS got one.
     */
    private async swapMacUpdate (prepared: MacInstall): Promise<void> {
        if (prepared.admin) {
            this.send('updater:mac-installing', 'password')
        }
        const { allowed, ended } = startInstall(prepared)
        if (!await allowed) {
            this.send('updater:mac-installing', 'refused')
            return
        }
        macInstalling = 'quit'
        // Seen only when the quit was cancelled for 10 minutes: Update starts over.
        void ended.then(() => {
            macInstalling = null
        })
        this.send('updater:mac-installing', 'quit')
        app.quit()
    }

    private destroy () {
        this.window = null
        this.closed.next()
        this.visible.complete()
        this.closed.complete()
    }
}
