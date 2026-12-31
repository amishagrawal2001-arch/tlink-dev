import { marker as _ } from '@biesbjerg/ngx-translate-extract-marker'

import { Injector, Component } from '@angular/core'

import { Subscription, take } from 'rxjs'

import { ConnectableTerminalProfile } from './interfaces'
import { BaseTerminalTabComponent } from './baseTerminalTab.component'
import { FAILED_LOGIN_MS, MAX_FAILED_LOGINS, MAX_SHORT_SESSIONS, reconnectDelay, STABLE_CONNECTION_MS } from '../reconnectDelay'
import { GetRecoveryTokenOptions, RecoveryToken } from 'tlink-core'


/**
 * A class to base your custom connectable terminal tabs on
 */
@Component({ standalone: false, template: '' })
export abstract class ConnectableTerminalTabComponent<P extends ConnectableTerminalProfile> extends BaseTerminalTabComponent<P> {

    protected reconnectOffered = false
    protected isDisconnectedByHand = false
    protected reconnecting = false

    /** Automatic tries in a row that didn't lead to a lasting connection. */
    private reconnectTries = 0
    /** Sessions in a row that ended soon after their login script ran. */
    private failedLogins = 0
    private plannedReconnect: ReturnType<typeof setTimeout>|null = null
    /** Waits for the key that reconnects. */
    private reconnectKey: Subscription|null = null
    /** When this tab last got connected; null if it never was. */
    private connectedAt: number|null = null
    /** How many sessions in a row ended soon after they connected. */
    private shortSessions = 0

    constructor (protected injector: Injector) {
        super(injector)

        this.subscribeUntilDestroyed(this.hotkeys.hotkey$, hotkey => {
            if (!this.hasFocus) {
                return
            }

            switch (hotkey) {
                case 'reconnect-tab':
                    this.reconnect()
                    this.notifications.notice(this.translate.instant('Reconnect'))
                    break
                case 'disconnect-tab':
                    this.disconnect()
                    this.notifications.notice(this.translate.instant('Disconnect'))
                    break
            }
        })
    }

    ngOnInit (): void {
        this.logger = this.log.create(`${this.profile.type}Tab`)

        super.ngOnInit()
    }

    protected onFrontendReady (): void {
        this.initializeSession().then(() => {
            this.noteConnection()
            this.clearServiceMessagesOnConnect()
        })
        super.onFrontendReady()
    }

    /**
    * Initialize Connectable Session.
    * Set reconnectOffered to false
    */
    async initializeSession (): Promise<void> {
        this.reconnectOffered = false
        this.isDisconnectedByHand = false
    }

    /**
    * Method called when session is destroyed. Handle the tab behavior on session end for connectable tab
    */
    protected onSessionDestroyed (): void {
        const loginSentAt = this.session?.loginSentAt ?? null
        super.onSessionDestroyed()

        if (this.reconnecting) {
            return
        }

        if (this.frontend) {
            if (this.profile.behaviorOnSessionEnd === 'reconnect' && !this.isDisconnectedByHand) {
                this.forgetTriesAfterStableConnection()
                this.countFailedLogin(loginSentAt)
                if (this.failedLogins >= MAX_FAILED_LOGINS) {
                    // Every further try sends the password again
                    this.failedLogins = 0
                    this.write(this.translate.instant(_('Not reconnecting by itself any more: the last {count} sessions ended soon after the login script ran.'), { count: MAX_FAILED_LOGINS }) + '\r\n')
                    this.offerReconnection()
                } else {
                    this.reconnectLater()
                }
            } else if (this.profile.behaviorOnSessionEnd === 'keep' || !this.shouldTabBeDestroyedOnSessionClose()) {
                this.offerReconnection()
            }
        }
    }

    /**
    * For initializeSession() of the tabs that show a failed connection themselves:
    * tries again later, when the tab was connected before and reconnects by itself,
    * or else offers to.
    */
    protected onConnectionFailed (): void {
        if (!this.frontend) {
            // The tab was closed in the meantime
            return
        }
        if (this.reconnectsByItself() && !this.isDisconnectedByHand && this.connectedAt !== null) {
            this.reconnectLater()
        } else {
            this.offerReconnection()
        }
    }

    protected reconnectsByItself (): boolean {
        return this.profile.behaviorOnSessionEnd === 'reconnect'
    }

    /** The next automatic try, after a delay that grows with every one in a row. A key press doesn't wait for it. */
    private reconnectLater (): void {
        const delay = reconnectDelay(this.reconnectTries)
        this.reconnectTries++
        this.write(this.translate.instant(_('Reconnecting in {seconds} s. Press any key to reconnect now.'), { seconds: delay / 1000 }) + '\r\n')
        this.cancelPlannedReconnect()
        this.plannedReconnect = setTimeout(() => this.reconnect(), delay)
        this.onNextKey(() => {
            this.reconnectTries = 0
            this.failedLogins = 0
            this.reconnect()
        })
    }

    /** Returns whether there was one. */
    private cancelPlannedReconnect (): boolean {
        if (this.plannedReconnect === null) {
            return false
        }
        clearTimeout(this.plannedReconnect)
        this.plannedReconnect = null
        return true
    }

    private onNextKey (handler: () => void): void {
        this.reconnectKey?.unsubscribe()
        this.reconnectKey = this.input$.pipe(take(1)).subscribe(handler)
    }

    /** Overridden by tabs that can be connected without a terminal session (SFTP only). */
    protected isConnected (): boolean {
        return !!this.session?.open
    }

    protected noteConnection (): void {
        if (this.isConnected()) {
            this.connectedAt = Date.now()
        }
    }

    private countFailedLogin (loginSentAt: number|null): void {
        // Without a login (the device is restarting, say) it says nothing about the password
        if (loginSentAt !== null) {
            this.failedLogins = Date.now() - loginSentAt < FAILED_LOGIN_MS ? this.failedLogins + 1 : 0
        }
    }

    /**
    * For tabs whose login is part of connecting (SSH): when session after session ends soon after it
    * (no shell for this account, say, or no free session on the device), a few tries are enough.
    */
    protected reconnectAfterSessionEnd (): void {
        const short = this.connectedAt !== null && Date.now() - this.connectedAt < STABLE_CONNECTION_MS
        this.shortSessions = short ? this.shortSessions + 1 : 0
        if (this.shortSessions >= MAX_SHORT_SESSIONS) {
            this.write(this.translate.instant(_('Not reconnecting by itself any more: the last {count} sessions ended soon after the login.'), { count: MAX_SHORT_SESSIONS }) + '\r\n')
            this.offerReconnection()
        } else {
            this.reconnectLater()
        }
    }

    protected forgetTriesAfterStableConnection (): void {
        if (this.connectedAt !== null && Date.now() - this.connectedAt >= STABLE_CONNECTION_MS) {
            this.reconnectTries = 0
        }
    }

    /**
    * Offering reconnection to the user if it hasn't been done yet.
    * Set reconnectOffered to true
    */
    offerReconnection (): void {
        if (!this.reconnectOffered) {
            this.reconnectOffered = true
            this.write(this.translate.instant(_('Press any key to reconnect')) + '\r\n')
            this.onNextKey(() => {
                if (!this.session?.open && this.reconnectOffered) {
                    this.reconnect()
                }
            })
        }
    }

    /**
     * Return true if tab should be destroyed on session closed.
     */
    protected shouldTabBeDestroyedOnSessionClose (): boolean {
        if (this.isDisconnectedByHand) {
            return false
        }
        return super.shouldTabBeDestroyedOnSessionClose()
    }

    async getRecoveryToken (options?: GetRecoveryTokenOptions): Promise<RecoveryToken> {
        return {
            type: `app:${this.profile.type}-tab`,
            profile: this.profile,
            savedState: options?.includeState && this.frontend?.saveState(),
        }
    }

    async destroy (): Promise<void> {
        this.cancelPlannedReconnect()
        this.reconnectKey?.unsubscribe()
        await super.destroy()
    }

    async disconnect (): Promise<void> {
        const wasWaiting = this.cancelPlannedReconnect()
        this.isDisconnectedByHand = true
        await this.session?.destroy()
        if (wasWaiting) {
            this.offerReconnection()
        }
    }

    async reconnect (): Promise<void> {
        if (this.reconnecting || this.isDestroyed) {
            return
        }
        this.cancelPlannedReconnect()
        this.reconnectKey?.unsubscribe()
        if (this.session?.open) {
            this.forgetTriesAfterStableConnection()
        }
        this.reconnecting = true
        this.reconnectOffered = false
        // Ending the old session here must not close the tab
        this.isDisconnectedByHand = true
        // clearServiceMessagesOnConnect is meant to strip the "Connecting..."
        // service lines at attach time, but xterm.clear() wipes the whole
        // buffer — on reconnect that erases the user's prior scrollback.
        // Snapshot it first, then replay after the clear so only the lines
        // this reconnect produced are discarded.
        const preservedScrollback = this.profile.clearServiceMessagesOnConnect
            ? this.frontend?.saveState()
            : undefined
        try {
            await this.session?.destroy()
            // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- the tab can be closed while waiting
            if (this.isDestroyed) {
                return
            }
            // Connecting again ends a disconnect by hand
            this.isDisconnectedByHand = false
            await this.initializeSession()
            this.noteConnection()
            this.clearServiceMessagesOnConnect()
            // Without a connection nothing was cleared
            if (preservedScrollback && this.session?.open) {
                this.frontend?.restoreState(preservedScrollback)
            }
            this.session?.releaseInitialDataBuffer()
        } finally {
            this.reconnecting = false
        }
    }

    private clearServiceMessagesOnConnect (): void {
        if (this.profile.clearServiceMessagesOnConnect && this.session?.open) {
            this.frontend?.clear()
        }
    }

}
