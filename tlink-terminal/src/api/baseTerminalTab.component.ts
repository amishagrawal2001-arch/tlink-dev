import { Observable, Subject, first, auditTime, debounce, interval } from 'rxjs'
import { Spinner } from 'cli-spinner'
import colors from 'ansi-colors'
import { NgZone, OnInit, OnDestroy, Injector, ViewChild, HostBinding, Input, ElementRef, Component } from '@angular/core'
import { trigger, transition, style, animate, AnimationTriggerMetadata } from '@angular/animations'
import { AppService, ConfigService, BaseTabComponent as CoreBaseTabComponent, HostAppService, HotkeysService, NotificationsService, Platform, LogService, Logger, TabContextMenuItemProvider, SplitTabComponent, SubscriptionContainer, MenuItemOptions, PlatformService, HostWindowService, ResettableTimeout, TranslateService, ThemesService } from 'tlink-core'

import { BaseSession } from '../session'
import { screenForViewer } from '../sharedSessionViewer.session'

import { Frontend } from '../frontends/frontend'
import { XTermFrontend, XTermWebGLFrontend } from '../frontends/xtermFrontend'
import { ResizeEvent, BaseTerminalProfile } from './interfaces'
import { TerminalDecorator } from './decorator'
import { SearchPanelComponent } from '../components/searchPanel.component'
import { MultifocusService } from '../services/multifocus.service'
import { getTerminalBackgroundColor } from '../helpers'
import { applyOutputHighlighting, compileOutputHighlightRules, OutputHighlightRule } from '../outputHighlighting'
import { clipboardPreview, wrapBracketedPaste } from '../clipboardSafety'
import { toEnterKeys, withoutFinalLineBreak } from '../pasteText'
import { typedCommand } from '../scriptCommand'

// Fallback base class to avoid runtime crashes if the core export is undefined
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-assertion, @typescript-eslint/no-unnecessary-condition -- the typings say defined; the fallback is for when the runtime export isn't
const BaseTabComponentRuntime: typeof CoreBaseTabComponent = (CoreBaseTabComponent ?? class extends (Object as any) {}) as typeof CoreBaseTabComponent


const INACTIVE_TAB_UNLOAD_DELAY = 1000 * 30
const OSC_FOCUS_IN = Buffer.from('\x1b[I')
const OSC_FOCUS_OUT = Buffer.from('\x1b[O')
const ALT_SCREEN_SEQUENCES = [
    '\x1b[?1049h',
    '\x1b[?1049l',
    '\x1b[?1047h',
    '\x1b[?1047l',
    '\x1b[?47h',
    '\x1b[?47l',
]
const ALT_SCREEN_SEQUENCE_REGEX = new RegExp(ALT_SCREEN_SEQUENCES.map(x => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'g')
const ALT_SCREEN_SEQUENCE_PREFIXES = new Set<string>(
    ALT_SCREEN_SEQUENCES.flatMap(seq => {
        const prefixes: string[] = []
        for (let i = 1; i < seq.length; i++) {
            prefixes.push(seq.slice(0, i))
        }
        return prefixes
    }),
)
const ALT_SCREEN_SEQUENCE_MAX_LENGTH = Math.max(...ALT_SCREEN_SEQUENCES.map(seq => seq.length))
const ANSI_SEQUENCE_REGEX = /(?:\x1b\[[0-?]*[ -/]*[@-~])|(?:\x1b\][^\x07\x1b]*(?:\x07|\x1b\\))|(?:\x9b[0-?]*[ -/]*[@-~])/g

/**
 * A class to base your custom terminal tabs on
 */
@Component({ standalone: false, template: '' })
export class BaseTerminalTabComponent<P extends BaseTerminalProfile> extends BaseTabComponentRuntime implements OnInit, OnDestroy {
    static template: string = require<string>('../components/baseTerminalTab.component.pug')
    static styles: string[] = [require<string>('../components/baseTerminalTab.component.scss')]
    static animations: AnimationTriggerMetadata[] = [
        trigger('toolbarSlide', [
            transition(':enter', [
                style({
                    transform: 'translateY(-25%)',
                    opacity: '0',
                }),
                animate('100ms ease-out', style({
                    transform: 'translateY(0%)',
                    opacity: '1',
                })),
            ]),
            transition(':leave', [
                animate('100ms ease-out', style({
                    transform: 'translateY(-25%)',
                    opacity: '0',
                })),
            ]),
        ]),
        trigger('panelSlide', [
            transition(':enter', [
                style({
                    transform: 'translateY(25%)',
                    opacity: '0',
                }),
                animate('100ms ease-out', style({
                    transform: 'translateY(0%)',
                    opacity: '1',
                })),
            ]),
            transition(':leave', [
                animate('100ms ease-out', style({
                    transform: 'translateY(25%)',
                    opacity: '0',
                })),
            ]),
        ]),
    ]

    session: BaseSession|null = null
    savedState?: any
    savedStateIsLive = false

    @Input() zoom = 0

    @Input() showSearchPanel = false

    /** @hidden */
    @ViewChild('content') content

    /** @hidden */
    @HostBinding('style.background-color') backgroundColor: string|null = null

    /** @hidden */
    @HostBinding('class.toolbar-enabled') enableToolbar = false

    /** @hidden */
    @HostBinding('class.toolbar-pinned') pinToolbar = false

    /** @hidden */
    @HostBinding('class.toolbar-revealed') revealToolbar = false

    get showPaneClose (): boolean {
        // Used by the split-pane header/toolbar close button.
        return this.parent instanceof SplitTabComponent && this.parent.getAllTabs().length > 1
    }

    /**
     * Used by the terminal content itself (top-right) for special panes like the code-editor run terminal.
     */
    get showInPaneClose (): boolean {
        // Avoid duplicate close buttons: if the split-pane toolbar already shows a close action,
        // hide the in-pane close for run terminals.
        return !!(this as any).__tlinkRunTerminal && !this.showPaneClose
    }

    frontend?: Frontend

    /** @hidden */
    frontendIsReady = false

    frontendReady = new Subject<void>()
    size: ResizeEvent

    profile: P

    /**
     * Enables normal passthrough from session output to terminal input
     */
    enablePassthrough = true

    /**
     * Disables display of dynamic window/tab title provided by the shell
     */
    disableDynamicTitle = false

    alternateScreenActive = false

    /**
     * True while a program in this tab is on the alternate screen: an editor
     * (vim, nano), a pager (less, man), a monitor (top), or tmux / screen.
     * With "Disable alternate screen" on (the default) those switches are
     * stripped before xterm sees them, so `alternateScreenActive` stays false
     * and the program draws over the normal screen; this remembers the last
     * switch either way. Code that types into the tab checks it first:
     * keystrokes there go to the program, not to the shell.
     */
    get fullScreenProgramActive (): boolean {
        return this.alternateScreenActive || this.strippedAlternateScreen
    }

    @ViewChild(SearchPanelComponent, { 'static': false }) searchPanel?: SearchPanelComponent

    // Deps start
    config: ConfigService
    element: ElementRef
    protected zone: NgZone
    protected app: AppService
    protected hostApp: HostAppService
    protected hotkeys: HotkeysService
    protected platform: PlatformService
    protected notifications: NotificationsService
    protected log: LogService
    protected decorators: TerminalDecorator[] = []
    protected contextMenuProviders: TabContextMenuItemProvider[]
    protected hostWindow: HostWindowService
    protected translate: TranslateService
    protected multifocus: MultifocusService
    protected themes: ThemesService
    // Deps end

    protected logger: Logger
    protected output = new Subject<string>()
    protected binaryOutput = new Subject<Buffer>()
    protected sessionChanged = new Subject<BaseSession|null>()
    protected recentInputs = ''
    private bellPlayer: HTMLAudioElement
    private termContainerSubscriptions = new SubscriptionContainer()
    private sessionHandlers = new SubscriptionContainer()
    private altScreenSequenceBuffer = ''
    /** The last alternate-screen switch that was stripped: on (…h) or off (…l). */
    private strippedAlternateScreen = false
    private spinner = new Spinner({
        stream: {
            write: x => {
                try {
                    if (!this.frontend) {
                        return
                    }
                    this.writeRaw(x)
                } catch {
                    this.spinner.stop()
                }
            },
        },
    })

    private spinnerActive = false
    private spinnerPaused = false
    private toolbarRevealTimeout = new ResettableTimeout(() => {
        this.revealToolbar = false
    }, 1000)

    private frontendWriteLock = Promise.resolve()
    // Coalesce high-volume output to avoid UI stalls during bursty sessions.
    private pendingOutput = ''
    private pendingOutputFrame?: number
    // A hidden or covered window gets no animation frames: this timer flushes then, so the
    // screen (which AI Chat reads prompts from) doesn't fall behind while the user is elsewhere.
    private pendingOutputTimer?: number
    private pendingOutputMax = 1024 * 256
    private outputHighlightingKey: string|null = null
    private outputHighlightingRules: OutputHighlightRule[] = []
    protected isDestroyed = false
    /** "Allow for this tab" answer for server clipboard writes (OSC 52). Never saved. */
    private serverClipboardAllowed = false
    /** A clipboard question is on screen: drop further requests instead of stacking dialogs. */
    private serverClipboardQuestionOpen = false

    get input$ (): Observable<Buffer> {
        if (!this.frontend) {
            throw new Error('Frontend not ready')
        }
        return this.frontend.input$
    }

    get output$ (): Observable<string> { return this.output }
    get binaryOutput$ (): Observable<Buffer> { return this.binaryOutput }

    get resize$ (): Observable<ResizeEvent> {
        if (!this.frontend) {
            throw new Error('Frontend not ready')
        }
        return this.frontend.resize$
    }

    get alternateScreenActive$ (): Observable<boolean> {
        if (!this.frontend) {
            throw new Error('Frontend not ready')
        }
        return this.frontend.alternateScreenActive$
    }

    get frontendReady$ (): Observable<void> { return this.frontendReady }

    get sessionChanged$ (): Observable<BaseSession|null> { return this.sessionChanged }

    constructor (protected injector: Injector) {
        super(injector)

        this.config = injector.get(ConfigService)
        this.element = injector.get(ElementRef)
        this.zone = injector.get(NgZone)
        this.app = injector.get(AppService)
        this.hostApp = injector.get(HostAppService)
        this.hotkeys = injector.get(HotkeysService)
        this.platform = injector.get(PlatformService)
        this.notifications = injector.get(NotificationsService)
        this.log = injector.get(LogService)
        this.decorators = injector.get<any>(TerminalDecorator, null, { optional: true }) as TerminalDecorator[]
        this.contextMenuProviders = injector.get<any>(TabContextMenuItemProvider, null, { optional: true }) as TabContextMenuItemProvider[]
        this.hostWindow = injector.get(HostWindowService)
        this.translate = injector.get(TranslateService)
        this.multifocus = injector.get(MultifocusService)
        this.themes = injector.get(ThemesService)

        this.logger = this.log.create('baseTerminalTab')
        this.setTitle(this.translate.instant('Terminal'))

        this.subscribeUntilDestroyed(this.hotkeys.unfilteredHotkey$, async hotkey => {
            if (!this.hasFocus) {
                return
            }
            if (hotkey === 'search') {
                this.showSearchPanel = true
                setImmediate(() => {
                    const input = this.element.nativeElement.querySelector('.search-input')
                    const selectedText = (this.frontend?.getSelection() ?? '').trim()
                    if (input && selectedText.length) {
                        input.value = selectedText
                    }

                    input?.focus()
                    input?.select()
                })
            }
        })

        this.subscribeUntilDestroyed(this.hotkeys.hotkey$, async hotkey => {
            if (!this.hasFocus) {
                return
            }
            switch (hotkey) {
                case 'ctrl-c':
                    if (this.frontend?.getSelection()) {
                        this.frontend.copySelection()
                        this.frontend.clearSelection()
                        this.notifications.notice(this.translate.instant('Copied'))
                    } else {
                        this.forEachFocusedTerminalPane(tab => tab.sendInput('\x03'))
                    }
                    break
                case 'copy':
                    this.frontend?.copySelection()
                    this.frontend?.clearSelection()
                    this.notifications.notice(this.translate.instant('Copied'))
                    break
                case 'paste':
                    this.forEachFocusedTerminalPane(tab => tab.paste())
                    break
                case 'select-all':
                    this.frontend?.selectAll()
                    break
                case 'clear':
                    this.forEachFocusedTerminalPane(tab => tab.frontend?.clear())
                    break
                case 'zoom-in':
                    this.forEachFocusedTerminalPane(tab => tab.zoomIn())
                    break
                case 'zoom-out':
                    this.forEachFocusedTerminalPane(tab => tab.zoomOut())
                    break
                case 'reset-zoom':
                    this.forEachFocusedTerminalPane(tab => tab.resetZoom())
                    break
                case 'previous-word':
                    this.forEachFocusedTerminalPane(tab => {
                        tab.sendInput({
                            [Platform.Windows]: '\x1b[1;5D',
                            [Platform.macOS]: '\x1bb',
                            [Platform.Linux]: '\x1bb',
                        }[this.hostApp.platform])
                    })
                    break
                case 'next-word':
                    this.forEachFocusedTerminalPane(tab => {
                        tab.sendInput({
                            [Platform.Windows]: '\x1b[1;5C',
                            [Platform.macOS]: '\x1bf',
                            [Platform.Linux]: '\x1bf',
                        }[this.hostApp.platform])
                    })
                    break
                case 'delete-line':
                    this.forEachFocusedTerminalPane(tab => {
                        tab.sendInput('\x1bw')
                    })
                    break
                case 'delete-previous-word':
                    this.forEachFocusedTerminalPane(tab => {
                        tab.sendInput('\u0017')
                    })
                    break
                case 'delete-next-word':
                    this.forEachFocusedTerminalPane(tab => {
                        tab.sendInput({
                            [Platform.Windows]: '\x1bd\x1b[3;5~',
                            [Platform.macOS]: '\x1bd',
                            [Platform.Linux]: '\x1bd',
                        }[this.hostApp.platform])
                    })
                    break
                case 'copy-current-path':
                    this.copyCurrentPath()
                    break
                case 'scroll-to-top':
                    this.frontend?.scrollToTop()
                    break
                case 'scroll-page-up':
                    this.frontend?.scrollPages(-1)
                    break
                case 'scroll-up':
                    this.frontend?.scrollLines(-1)
                    break
                case 'scroll-down':
                    this.frontend?.scrollLines(1)
                    break
                case 'scroll-page-down':
                    this.frontend?.scrollPages(1)
                    break
                case 'scroll-to-bottom':
                    this.frontend?.scrollToBottom()
                    break
            }
        })

        this.bellPlayer = document.createElement('audio')
        this.bellPlayer.src = require<string>('../bell.ogg')
        this.bellPlayer.load()

        this.contextMenuProviders.sort((a, b) => a.weight - b.weight)
    }

    /** @hidden */
    ngOnInit (): void {
        this.pinToolbar = this.enableToolbar && (window.localStorage.pinTerminalToolbar ?? 'true') === 'true'

        this.focused$.subscribe(() => {
            this.configure()
            setTimeout(() => {
                if (!this.hasFocus || this.shouldSkipFrontendFocus()) {
                    return
                }
                this.frontend?.focus()
            }, 0)
        })

        this.subscribeUntilDestroyed(this.platform.themeChanged$, () => {
            this.configure()
        })

        this.subscribeUntilDestroyed(this.config.changed$, () => {
            if (this.frontend) {
                // Force full re-configure including color scheme
                (this.frontend as any).configuredTheme = null
                this.frontend.configure(this.profile)
            }
        })

        // Check if the the WebGL renderer is compatible with xterm.js:
        // - https://github.com/Eugeny/tlink/issues/8884
        // - https://github.com/microsoft/vscode/issues/190195
        // - https://github.com/xtermjs/xterm.js/issues/4665
        // - https://bugs.chromium.org/p/chromium/issues/detail?id=1476475
        //
        // Inspired by https://github.com/microsoft/vscode/pull/191795

        let enable8884Workarround = false
        const checkCanvas = document.createElement('canvas')
        const checkGl = checkCanvas.getContext('webgl2')
        const debugInfo = checkGl?.getExtension('WEBGL_debug_renderer_info')
        if (checkGl && debugInfo) {
            const renderer = checkGl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL)
            if (renderer.startsWith('ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)')) {
                enable8884Workarround = true
            }
        }

        const cls: new (..._) => Frontend = enable8884Workarround ? XTermFrontend : {
            xterm: XTermFrontend,
            'xterm-webgl': XTermWebGLFrontend,
        }[this.config.store.terminal.frontend] ?? XTermFrontend
        this.frontend = new cls(this.injector)

        this.frontendReady$.pipe(first()).subscribe(() => {
            this.onFrontendReady()
        })

        this.frontend.resize$.pipe(first()).subscribe(async ({ columns, rows }) => {
            this.size = { columns, rows }
            this.frontendReady.next()
            this.frontendReady.complete()

            this.config.enabledServices(this.decorators).forEach(decorator => {
                try {
                    decorator.attach(this)
                } catch (e) {
                    this.logger.warn('Decorator attach() throws', e)
                }
            })

            // Once more for a session that wasn't ready yet, with the size
            // the terminal has by then: panels may have opened meanwhile.
            setTimeout(() => {
                this.session?.resize(this.size.columns, this.size.rows)
            }, 1000)

            this.session?.releaseInitialDataBuffer()
            this.sessionChanged$.subscribe(() => {
                this.session?.releaseInitialDataBuffer()
            })
        })

        this.alternateScreenActive$.subscribe(x => {
            this.alternateScreenActive = x
        })

        setImmediate(async () => {
            if (this.hasFocus) {
                await this.frontend?.attach(this.content.nativeElement, this.profile)
                this.frontend?.configure(this.profile)
            } else {
                this.focused$.pipe(first()).subscribe(async () => {
                    await this.frontend?.attach(this.content.nativeElement, this.profile)
                    this.frontend?.configure(this.profile)
                })
            }
        })

        this.attachTermContainerHandlers()

        this.configure()

        setTimeout(() => {
            this.binaryOutput$.subscribe(() => {
                this.displayActivity()
            })
        }, 1000)

        this.frontend.bell$.subscribe(() => {
            if (this.config.store.terminal.bell === 'visual') {
                this.frontend?.visualBell()
            }
            if (this.config.store.terminal.bell === 'audible') {
                this.bellPlayer.play()
            }
        })

        this.frontend.focus()

        this.blurred$.subscribe(() => {
            this.multifocus.cancel()
        })

        this.visibility$
            .pipe(debounce(visibility => interval(visibility ? 0 : INACTIVE_TAB_UNLOAD_DELAY)))
            .subscribe(visibility => {
                // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- xterm is typed non-null but may not exist yet while the frontend starts
                if (this.frontendIsReady && this.frontend instanceof XTermFrontend && this.frontend?.xterm) {
                    if (visibility) {
                        // this.frontend.resizeHandler()
                        const term = this.frontend.xterm as any
                        if (term?._core?._renderService && typeof term._core._renderService.clear === 'function') {
                            try {
                                term._core._renderService.clear()
                                if (typeof term._core._renderService.handleResize === 'function' && term.cols && term.rows) {
                                    term._core._renderService.handleResize(term.cols, term.rows)
                                }
                            } catch (error) {
                                // Ignore errors if render service is not fully initialized
                                console.warn('Failed to clear/resize terminal render service:', error)
                            }
                        }
                    } else {
                        this.frontend.xterm.element?.querySelectorAll('canvas').forEach(c => {
                            c.height = c.width = 0
                            c.style.height = c.style.width = '0px'
                        })
                    }
                }
            })
    }

    protected onFrontendReady (): void {
        this.frontendIsReady = true
        if (this.savedState) {
            this.frontend!.restoreState(this.savedState)
            if (!this.savedStateIsLive) {
                this.frontend!.write('\r\n\r\n')
                this.frontend!.write(colors.bgWhite.black(' * ') + colors.bgBlackBright.white(' History restored '))
                this.frontend!.write('\r\n\r\n')
            }
        }

        this.input$.subscribe(data => {
            this.recentInputs += data
            this.recentInputs = this.recentInputs.substring(this.recentInputs.length - 32)
        })
    }

    async buildContextMenu (): Promise<MenuItemOptions[]> {
        let items: MenuItemOptions[] = []
        for (const section of await Promise.all(this.contextMenuProviders.map(x => x.getItems(this)))) {
            items = items.concat(section)
            items.push({ type: 'separator' })
        }
        items.splice(items.length - 1, 1)
        return items
    }

    /**
     * Feeds input into the active session
     */
    sendInput (data: string|Buffer): void {
        if (!(data instanceof Buffer)) {
            data = Buffer.from(data as string, 'utf-8')
        }
        this.session?.feedFromTerminal(data)
        if (this.config.store.terminal.scrollOnInput && !data.equals(OSC_FOCUS_IN) && !data.equals(OSC_FOCUS_OUT)) {
            this.frontend?.scrollToBottom()
        }
    }

    /**
     * Feeds input into the terminal frontend
     */
    async write (data: string): Promise<void> {
        this.frontendWriteLock = this.frontendWriteLock.then(() =>
            this.withSpinnerPaused(() => this.writeRaw(data)))
        await this.frontendWriteLock
    }

    /**
     * What the terminal shows, for someone joining the shared session: all
     * output received before the call, none received after it.
     */
    async currentScreen (): Promise<string> {
        this.flushPendingOutput()
        const screen = this.frontendWriteLock.then(async () => this.frontendIsReady ? screenForViewer(await this.frontend!.readScreen()) : '')
        // What comes meanwhile is written after the screen was read
        this.frontendWriteLock = screen.then(() => undefined)
        return screen
    }

    private queueOutput (data: string): void {
        this.pendingOutput += data
        if (this.pendingOutput.length >= this.pendingOutputMax) {
            this.flushPendingOutput()
            return
        }
        if (this.pendingOutputFrame === undefined) {
            this.pendingOutputFrame = window.requestAnimationFrame(() => {
                this.pendingOutputFrame = undefined
                this.flushPendingOutput()
            })
            this.pendingOutputTimer = window.setTimeout(() => {
                this.pendingOutputTimer = undefined
                this.flushPendingOutput()
            }, 100)
        }
    }

    private flushPendingOutput (): void {
        if (this.pendingOutputFrame !== undefined) {
            window.cancelAnimationFrame(this.pendingOutputFrame)
            this.pendingOutputFrame = undefined
        }
        if (this.pendingOutputTimer !== undefined) {
            window.clearTimeout(this.pendingOutputTimer)
            this.pendingOutputTimer = undefined
        }
        if (!this.pendingOutput) {
            return
        }
        if (this.isDestroyed) {
            this.pendingOutput = ''
            return
        }
        const data = this.pendingOutput
        this.pendingOutput = ''
        this.write(data)
    }

    protected async writeRaw (data: string): Promise<void> {
        if (!this.frontend) {
            if (this.isDestroyed) {
                return
            }
            throw new Error('Frontend not ready')
        }

        if (this.config.store.terminal.detectProgress) {
            const percentageMatch = /(^|[^\d])(\d+(\.\d+)?)%([^\d]|$)/.exec(data)
            if (!this.alternateScreenActive && percentageMatch) {
                const percentage = percentageMatch[3] ? parseFloat(percentageMatch[2]) : parseInt(percentageMatch[2])
                if (percentage > 0 && percentage <= 100) {
                    this.setProgress(percentage)
                }
            } else {
                this.setProgress(null)
            }
        }

        await this.frontend.write(data)
    }

    async paste (): Promise<void> {
        let data = this.platform.readClipboard()
        data = this.stripAnsiSequences(data)
        data = toEnterKeys(data, this.hostApp.platform === Platform.Windows)

        if (!this.alternateScreenActive) {
            if (this.config.store.terminal.trimWhitespaceOnPaste) {
                data = withoutFinalLineBreak(data)
            }
            if ((data.includes('\r') || data.includes('\n')) && this.config.store.terminal.warnOnMultilinePaste) {
                const buttons = [
                    this.translate.instant('Paste'),
                    this.translate.instant('Cancel'),
                ]
                // Enter on this dialog must not run the lines: Cancel is the default
                const result = (await this.platform.showMessageBox(
                    {
                        type: 'warning',
                        detail: data.slice(0, 1000),
                        message: this.translate.instant('Paste multiple lines?'),
                        buttons,
                        defaultId: 1,
                        cancelId: 1,
                    },
                )).response
                if (result === 1) {
                    return
                }
            } else {
                if (this.config.store.terminal.trimWhitespaceOnPaste) {
                    data = data.trimEnd()
                    if (!data.includes('\r')) {
                        data = data.trimStart()
                    }
                }
            }
        }

        if (this.takesBracketedPaste()) {
            data = wrapBracketedPaste(data)
        }

        this.frontend?.clearSelection()
        this.sendInput(data)
    }

    /** Types a command, which can have several lines, and runs it. */
    runCommand (command: string): void {
        this.sendInput(typedCommand(command, this.takesBracketedPaste()))
    }

    /** Only when the running program asked for it (mode 2004); otherwise the markers would be typed as text. */
    private takesBracketedPaste (): boolean {
        return !!this.config.store.terminal.bracketedPaste && !!this.frontend?.supportsBracketedPaste()
    }

    /**
     * Applies the user settings to the terminal
     */
    configure (): void {
        this.frontend?.configure(this.profile)

        this.backgroundColor = getTerminalBackgroundColor(this.config, this.themes, this.profile.terminalColorScheme)
    }

    zoomIn (): void {
        this.zoom++
        this.frontend?.setZoom(this.zoom)
    }

    zoomOut (): void {
        this.zoom--
        this.frontend?.setZoom(this.zoom)
    }

    resetZoom (): void {
        this.zoom = 0
        this.frontend?.setZoom(this.zoom)
    }

    async copyCurrentPath (): Promise<void> {
        let cwd: string|null = null
        if (this.session?.supportsWorkingDirectory()) {
            cwd = await this.session.getWorkingDirectory()
        }
        if (cwd) {
            this.platform.setClipboard({ text: cwd })
            this.notifications.notice(this.translate.instant('Copied'))
        } else {
            this.notifications.error(this.translate.instant('Shell does not support current path detection'))
        }
    }

    /** @hidden */
    ngOnDestroy (): void {
        super.ngOnDestroy()
        this.isDestroyed = true
        this.stopSpinner()
        if (this.pendingOutputFrame !== undefined) {
            window.cancelAnimationFrame(this.pendingOutputFrame)
            this.pendingOutputFrame = undefined
        }
        if (this.pendingOutputTimer !== undefined) {
            window.clearTimeout(this.pendingOutputTimer)
            this.pendingOutputTimer = undefined
        }
        this.pendingOutput = ''
    }

    async destroy (): Promise<void> {
        this.isDestroyed = true
        this.frontend?.detach(this.content.nativeElement)
        this.frontend?.destroy()
        this.frontend = undefined
        this.content.nativeElement.remove()
        this.detachTermContainerHandlers()
        this.config.enabledServices(this.decorators).forEach(decorator => {
            try {
                decorator.detach(this)
            } catch (e) {
                this.logger.warn('Decorator attach() throws', e)
            }
        })
        this.output.complete()
        this.binaryOutput.complete()
        this.frontendReady.complete()

        super.destroy()
        if (this.session?.open) {
            await this.session.destroy()
        }
    }

    protected detachTermContainerHandlers (): void {
        this.termContainerSubscriptions.cancelAll()
    }

    private rightMouseDownTime = 0

    protected async handleRightMouseDown (event: MouseEvent): Promise<void> {
        event.preventDefault()
        event.stopPropagation()
        this.rightMouseDownTime = Date.now()
        if (this.config.store.terminal.rightClick === 'menu') {
            this.platform.popupContextMenu(await this.buildContextMenu(), event)
        }
    }

    protected async handleRightMouseUp (event: MouseEvent): Promise<void> {
        event.preventDefault()
        event.stopPropagation()
        if (this.config.store.terminal.rightClick === 'paste'
            || this.config.store.terminal.rightClick === 'clipboard') {
            const duration = Date.now() - this.rightMouseDownTime
            if (duration < 250) {
                if (this.config.store.terminal.rightClick === 'paste') {
                    this.paste()
                } else if (this.config.store.terminal.rightClick === 'clipboard') {
                    if (this.frontend?.getSelection()) {
                        this.frontend.copySelection()
                        this.frontend.clearSelection()
                    } else {
                        this.paste()
                    }
                }
            } else {
                this.platform.popupContextMenu(await this.buildContextMenu(), event)
            }
        }
    }

    protected attachTermContainerHandlers (): void {
        this.detachTermContainerHandlers()

        if (!this.frontend) {
            throw new Error('Frontend not ready')
        }

        const maybeConfigure = () => {
            if (this.hasFocus) {
                setTimeout(() => this.configure(), 250)
            }
        }

        this.termContainerSubscriptions.subscribe(this.frontend.title$, title => this.zone.run(() => {
            if (!this.disableDynamicTitle) {
                this.setTitle(title)
            }
        }))

        this.termContainerSubscriptions.subscribe(this.focused$, () => this.frontend && (this.frontend.enableResizing = true))
        this.termContainerSubscriptions.subscribe(this.blurred$, () => this.frontend && (this.frontend.enableResizing = false))

        this.termContainerSubscriptions.subscribe(this.frontend.mouseEvent$, event => {
            if (event.type === 'mousedown') {
                if (event.which === 1) {
                    this.multifocus.cancel()
                }
                if (event.which === 2) {
                    if (this.config.store.terminal.pasteOnMiddleClick) {
                        this.paste()
                    }
                    event.preventDefault()
                    event.stopPropagation()
                    return
                }
                if (event.which === 3 || event.which === 1 && event.ctrlKey) {
                    this.handleRightMouseDown(event)
                    return
                }
            }
            if (event.type === 'mouseup') {
                if (event.which === 3 || event.which === 1 && event.ctrlKey) {
                    this.handleRightMouseUp(event)
                    return
                }
            }
            if (event.type === 'mousewheel') {
                let wheelDeltaY = 0

                if ('wheelDeltaY' in event) {
                    // eslint-disable-next-line @typescript-eslint/prefer-destructuring -- wheelDeltaY is non-standard and missing from WheelEvent's typings
                    wheelDeltaY = (event as unknown as WheelEvent)['wheelDeltaY']
                } else {
                    wheelDeltaY = (event as unknown as WheelEvent).deltaY
                }

                if (event.altKey) {
                    event.preventDefault()
                    const delta = Math.round(wheelDeltaY / 50)
                    this.sendInput((delta > 0 ? '\u001bOA' : '\u001bOB').repeat(Math.abs(delta)))
                }
            }
        })

        this.termContainerSubscriptions.subscribe(this.frontend.input$, data => {
            this.sendInput(data)
        })

        this.termContainerSubscriptions.subscribe(this.frontend.resize$.pipe(auditTime(100)), ({ columns, rows }) => {
            this.logger.debug(`Resizing to ${columns}x${rows}`)
            this.size = { columns, rows }
            this.zone.run(() => {
                if (this.session?.open) {
                    this.session.resize(columns, rows)
                }
            })
        })

        this.termContainerSubscriptions.subscribe(this.platform.displayMetricsChanged$, maybeConfigure)
        this.termContainerSubscriptions.subscribe(this.hostWindow.windowMoved$, maybeConfigure)
    }

    setSession (session: BaseSession|null, destroyOnSessionClose = false): void {
        if (session) {
            if (this.session) {
                this.setSession(null)
            }
            this.detachSessionHandlers()
            this.session = session
            this.attachSessionHandlers(destroyOnSessionClose)
        } else {
            this.detachSessionHandlers()
            this.session = null
        }
        this.sessionChanged.next(session)
    }

    showToolbar (): void {
        this.revealToolbar = true
        this.toolbarRevealTimeout.clear()
    }

    hideToolbar (): void {
        this.toolbarRevealTimeout.set()
    }

    togglePinToolbar (): void {
        this.pinToolbar = !this.pinToolbar
        window.localStorage.pinTerminalToolbar = this.pinToolbar
    }

    async closePane (): Promise<void> {
        if (!(this.parent instanceof SplitTabComponent)) {
            return
        }
        if (this.parent.getAllTabs().length < 2) {
            return
        }
        if (!await this.canClose()) {
            return
        }
        this.destroy()
    }

    @HostBinding('class.with-title-inset') get hasTitleInset (): boolean {
        return this.hostApp.platform === Platform.macOS && this.config.store.appearance.tabsLocation !== 'top' && this.config.store.appearance.frame === 'thin'
    }

    protected attachSessionHandler <T> (observable: Observable<T>, handler: (v: T) => void): void {
        this.sessionHandlers.subscribe(observable, handler)
    }

    protected attachSessionHandlers (destroyOnSessionClose = false): void {
        if (!this.session) {
            throw new Error('Session not set')
        }
        // A new session starts at its shell, whatever the last one was showing.
        this.strippedAlternateScreen = false
        this.altScreenSequenceBuffer = ''

        // this.session.output$.bufferTime(10).subscribe((datas) => {
        this.attachSessionHandler(this.session.output$, data => {
            if (this.enablePassthrough) {
                if (this.config.store.terminal.disableAlternateScreen) {
                    data = this.stripAlternateScreenSequences(data)
                    if (!data) {
                        return
                    }
                }
                data = this.applyOutputHighlightingToData(data)
                this.output.next(data)
                this.queueOutput(data)
            }
        })

        this.attachSessionHandler(this.session.binaryOutput$, data => {
            if (this.enablePassthrough) {
                this.binaryOutput.next(data)
            }
        })

        this.attachSessionHandler(this.session.activity$, () => {
            if (!this.hasFocus) {
                this.displayActivity()
            }
        })

        this.attachSessionHandler(this.session.closed$, () => {
            this.onSessionClosed(destroyOnSessionClose)
        })

        this.attachSessionHandler(this.session.destroyed$, () => {
            this.onSessionDestroyed()
        })

        this.attachSessionHandler(this.session.oscProcessor.copyRequested$, content => {
            this.handleServerClipboardWrite(content)
        })
    }

    /** OSC 52: the remote side wants to set the clipboard. Ask, since the next paste would run it. */
    private async handleServerClipboardWrite (content: string): Promise<void> {
        if (!this.serverClipboardAllowed) {
            if (this.serverClipboardQuestionOpen) {
                return
            }
            this.serverClipboardQuestionOpen = true
            try {
                const { response } = await this.platform.showMessageBox({
                    type: 'warning',
                    message: this.translate.instant('Let the server set your clipboard?'),
                    detail: clipboardPreview(content),
                    buttons: [
                        this.translate.instant('Don\'t allow'),
                        this.translate.instant('Allow'),
                        this.translate.instant('Allow for this tab'),
                    ],
                    defaultId: 0,
                    cancelId: 0,
                })
                if (response === 0) {
                    return
                }
                if (response === 2) {
                    this.serverClipboardAllowed = true
                }
            } finally {
                this.serverClipboardQuestionOpen = false
            }
        }
        this.platform.setClipboard({ text: content })
        this.notifications.notice(this.translate.instant('Copied'))
    }

    private shouldSkipFrontendFocus (): boolean {
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- defensive: called from focus handlers that can run during teardown
        const root = this.element?.nativeElement as HTMLElement | undefined
        if (!root) {
            return false
        }
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- defensive, like the line above
        const active = root.ownerDocument?.activeElement as HTMLElement | null
        if (!active) {
            return false
        }
        if (!root.contains(active)) {
            return false
        }
        if (active.matches('input, textarea, select')) {
            return true
        }
        if (active.isContentEditable) {
            return true
        }
        if (active.closest('[contenteditable="true"], [data-no-terminal-focus], .no-terminal-focus')) {
            return true
        }
        return false
    }

    private applyOutputHighlightingToData (data: string): string {
        const config = this.config.store.terminal.outputHighlighting
        if (!config?.enabled) {
            return data
        }

        const key = JSON.stringify(config)
        if (this.outputHighlightingKey !== key) {
            this.outputHighlightingRules = compileOutputHighlightRules(config)
            this.outputHighlightingKey = key
        }

        return applyOutputHighlighting(
            data,
            this.outputHighlightingRules,
            config.skipIfAnsiPresent,
        )
    }

    private stripAlternateScreenSequences (data: string): string {
        const combined = this.altScreenSequenceBuffer + data
        this.altScreenSequenceBuffer = ''
        for (const sequence of combined.match(ALT_SCREEN_SEQUENCE_REGEX) ?? []) {
            this.strippedAlternateScreen = sequence.endsWith('h')
        }
        let stripped = combined.replace(ALT_SCREEN_SEQUENCE_REGEX, '')
        const maxSuffixLength = Math.min(ALT_SCREEN_SEQUENCE_MAX_LENGTH - 1, stripped.length)
        for (let i = maxSuffixLength; i > 0; i--) {
            const suffix = stripped.slice(-i)
            if (ALT_SCREEN_SEQUENCE_PREFIXES.has(suffix)) {
                this.altScreenSequenceBuffer = suffix
                stripped = stripped.slice(0, -i)
                break
            }
        }
        return stripped
    }

    private stripAnsiSequences (data: string): string {
        if (!data.includes('\x1b') && !data.includes('\x9b')) {
            return data
        }
        return data.replace(ANSI_SEQUENCE_REGEX, '')
    }

    /**
     * Method called when session is closed.
     */
    protected onSessionClosed (destroyOnSessionClose = false): void {
        if (destroyOnSessionClose || this.shouldTabBeDestroyedOnSessionClose()) {
            this.destroy()
        }
    }

    /**
     * Return true if tab should be destroyed on session closed.
     */
    protected shouldTabBeDestroyedOnSessionClose (): boolean {
        const behavior = this.profile.behaviorOnSessionEnd
        return behavior === 'close' || behavior === 'auto' && this.isSessionExplicitlyTerminated()
    }

    /**
     * Method called when session is destroyed. Set the session to null
     */
    protected onSessionDestroyed (): void {
        this.setSession(null)
    }

    protected detachSessionHandlers (): void {
        this.sessionHandlers.cancelAll()
    }

    protected startSpinner (text?: string): void {
        if (this.spinnerActive || this.spinnerPaused) {
            return
        }
        if (text) {
            this.spinner.text = text
        }
        this.spinner.setSpinnerString(6)
        this.spinnerActive = true
        this.zone.runOutsideAngular(() => {
            this.spinner.start()
        })
    }

    protected stopSpinner (): void {
        if (!this.spinnerActive) {
            return
        }
        this.spinner.stop(true)
        this.spinnerActive = false
    }

    protected async withSpinnerPaused (work: () => any): Promise<void> {
        this.spinnerPaused = true
        if (this.spinnerActive) {
            this.spinner.stop(true)
        }
        try {
            await work()
        } finally {
            this.spinnerPaused = false
            if (this.spinnerActive) {
                this.zone.runOutsideAngular(() => {
                    this.spinner.start()
                })
            }
        }
    }

    protected forEachFocusedTerminalPane (cb: (tab: BaseTerminalTabComponent<any>) => void): void {
        if (this.parent && this.parent instanceof SplitTabComponent && this.parent._allFocusMode) {
            for (const tab of this.parent.getAllTabs()) {
                if (tab instanceof BaseTerminalTabComponent) {
                    cb(tab)
                }
            }
        } else {
            cb(this)
        }
    }

    /**
     * Return true if the user explicitly exit the session
     */
    protected isSessionExplicitlyTerminated (): boolean {
        return false
    }
}
