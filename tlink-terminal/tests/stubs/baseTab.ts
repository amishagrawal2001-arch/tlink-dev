import { Subject } from 'rxjs'
import { SubscriptionContainer } from '../../../tlink-core/src/components/base.component'

/**
 * The part of BaseTerminalTabComponent that deals with sessions, as it is there,
 * with a terminal that only keeps the text.
 */
export class BaseTerminalTabComponent {
    static template = ''
    static styles = []
    static animations = []

    profile: any
    frontend: any = { clear: () => { this.cleared++ }, saveState: () => 'scrollback', restoreState: () => { this.restored++ } }
    size = { columns: 80, rows: 24 }
    session: any = null
    enableToolbar = false
    hotkeys = { hotkey$: new Subject<string>() }
    translate = { instant: (text: string, params: any = {}) => text.replace(/\{(\w+)\}/g, (_, key) => params[key]) }
    logger: any = { info () {}, debug () {}, warn () {}, error () {} }
    input$ = new Subject<Buffer>()
    sessionChanged$ = new Subject<any>()

    text = ''
    cleared = 0
    restored = 0
    closedTab = false

    protected isDestroyed = false
    protected recentInputs = ''
    private sessionHandlers = new SubscriptionContainer()

    constructor (protected injector: any) { }

    ngOnInit () {}
    protected subscribeUntilDestroyed () {}
    protected onFrontendReady () {}
    protected startSpinner () {}
    protected stopSpinner () {}

    write (text: string) {
        if (!this.isDestroyed) {
            this.text += text
        }
    }

    async destroy () {
        this.isDestroyed = true
        this.closedTab = true
        this.frontend = undefined
        if (this.session?.open) {
            await this.session.destroy()
        }
    }

    setSession (session: any) {
        this.sessionHandlers.cancelAll()
        this.session = session
        if (session) {
            this.attachSessionHandlers()
            session.releaseInitialDataBuffer()
        }
        this.sessionChanged$.next(session)
    }

    protected attachSessionHandler (observable: any, handler: any) {
        this.sessionHandlers.subscribe(observable, handler)
    }

    protected attachSessionHandlers () {
        this.attachSessionHandler(this.session.output$, (data: string) => this.write(data))
        this.attachSessionHandler(this.session.closed$, () => this.onSessionClosed())
        this.attachSessionHandler(this.session.destroyed$, () => this.onSessionDestroyed())
    }

    protected onSessionClosed () {
        if (this.shouldTabBeDestroyedOnSessionClose()) {
            void this.destroy()
        }
    }

    protected shouldTabBeDestroyedOnSessionClose () {
        const behavior = this.profile.behaviorOnSessionEnd
        return behavior === 'close' || behavior === 'auto' && this.isSessionExplicitlyTerminated()
    }

    protected onSessionDestroyed () {
        this.setSession(null)
    }

    protected isSessionExplicitlyTerminated () {
        return false
    }
}
