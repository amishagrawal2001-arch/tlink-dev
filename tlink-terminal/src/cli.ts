import shellQuote from 'shell-quote'
import { Injectable } from '@angular/core'
import {
    CLIHandler as CoreCLIHandler,
    CLIEvent,
    AppService,
    HostWindowService,
    ParsedShareSessionBundleLink,
    ParsedShareSessionLink,
    PlatformService,
    SessionSharingService,
    SplitTabComponent,
    TranslateService,
} from 'tlink-core'
import { BaseTerminalTabComponent } from './api/baseTerminalTab.component'
import { SharedSessionTabComponent } from './components/sharedSessionTab.component'

// Fallback base class to avoid runtime crashes if the core export is undefined
// eslint-disable-next-line @typescript-eslint/no-unnecessary-condition, @typescript-eslint/no-extraneous-class -- the types say the export exists; this guards the runtime case they can't see
const CLIHandlerRuntime = CoreCLIHandler ?? class {}

@Injectable()
export class TerminalCLIHandler extends CLIHandlerRuntime {
    firstMatchOnly = true
    priority = 0

    private readonly shareOpenDedupeWindowMs = 3000
    private recentlyOpenedShares = new Map<string, number>()

    // eslint-disable-next-line @typescript-eslint/max-params -- Angular injection
    constructor (
        private app: AppService,
        private hostWindow: HostWindowService,
        private sessionSharing: SessionSharingService,
        private platform: PlatformService,
        private translate: TranslateService,
    ) {
        super()
    }

    async handle (event: CLIEvent): Promise<boolean> {
        const [op] = event.argv._

        if (op === 'paste') {
            let { text } = event.argv
            if (event.argv.escape) {
                text = shellQuote.quote([text])
            }
            this.handlePaste(text)
            return true
        }

        const shareUrl = this.extractShareUrl(event)
        if (shareUrl) {
            // Pasted into NexTerm's own window: the user chose it. Any website or
            // message can send one from outside (`tlink://share/…`), so ask.
            return this.handleJoinSharedSession(shareUrl, event.secondInstance)
        }

        return false
    }

    private handlePaste (text: string) {
        if (this.app.activeTab instanceof BaseTerminalTabComponent && this.app.activeTab.session) {
            this.app.activeTab.sendInput(text)
            this.hostWindow.bringToFront()
        }
    }

    private extractShareUrl (event: CLIEvent): string | null {
        const args = event.argv?._ ?? []
        const first = String(args[0] ?? '')

        if (first.startsWith('tlink://share/')) {
            return first
        }

        for (const arg of args) {
            const value = String(arg ?? '')
            if (value.startsWith('tlink://share/')) {
                return value
            }
        }

        if (first === 'share' || first === 'join-shared-session') {
            const maybeUrl = String(args[1] ?? '')
            if (maybeUrl.startsWith('tlink://share/')) {
                return maybeUrl
            }
        }

        return null
    }

    private async handleJoinSharedSession (shareUrl: string, askFirst: boolean): Promise<boolean> {
        const normalizedShareUrl = shareUrl.trim()
        const parsedBundle = this.sessionSharing.parseShareBundleUrl(normalizedShareUrl)
        if (parsedBundle) {
            if (askFirst && !await this.confirmJoin(parsedBundle.sessions)) {
                return true
            }
            return this.handleJoinSharedSessionBundle(parsedBundle)
        }

        const parsedLink = this.sessionSharing.parseShareUrl(normalizedShareUrl)
        if (!parsedLink) {
            return false
        }
        if (askFirst && !await this.confirmJoin([parsedLink])) {
            return true
        }
        return this.openSharedSessionTab(normalizedShareUrl, parsedLink, true)
    }

    /** Asks before connecting to the computers a link names, unless their tabs are open already. */
    private async confirmJoin (links: ParsedShareSessionLink[]): Promise<boolean> {
        const unknown = links.filter(link => !this.findOpenSharedSessionTab(link))
        if (!unknown.length) {
            return true
        }
        this.hostWindow.bringToFront()
        const hosts = [...new Set(unknown.map(link => link.wsUrl.replace(/^wss?:\/\/|\/session$/g, '')))].join(', ')
        const detail = [
            this.translate.instant('This link shows you a terminal on another computer. If you can type in it, everything you type goes to that computer, passwords included.'),
            this.translate.instant('Open it only if you know who sent it.'),
        ]
        if (unknown.some(link => link.wsUrl.startsWith('ws:'))) {
            detail.push(this.translate.instant('The connection is not encrypted.'))
        }
        const { response } = await this.platform.showMessageBox({
            type: 'warning',
            message: this.translate.instant('Open a shared session from {host}?', { host: hosts }),
            detail: detail.join('\n\n'),
            buttons: [
                this.translate.instant('Cancel'),
                this.translate.instant('Open'),
            ],
            defaultId: 0,
            cancelId: 0,
        })
        return response === 1
    }

    private handleJoinSharedSessionBundle (bundle: ParsedShareSessionBundleLink): boolean {
        let handled = false
        for (const session of bundle.sessions) {
            if (this.openSharedSessionTab(session.shareUrl, session, false)) {
                handled = true
            }
        }
        if (handled) {
            this.hostWindow.bringToFront()
        }
        return handled
    }

    private openSharedSessionTab (shareUrl: string, parsedLink: ParsedShareSessionLink, focusWindow: boolean): boolean {
        const existing = this.findOpenSharedSessionTab(parsedLink)
        if (existing) {
            this.app.selectTab(existing)
            if (!existing.session?.open) {
                void existing.reconnectSharedSession()
            }
            if (focusWindow) {
                this.hostWindow.bringToFront()
            }
            return true
        }

        const dedupeKey = this.getShareDedupeKey(parsedLink)
        if (this.wasShareRecentlyOpened(dedupeKey)) {
            if (focusWindow) {
                this.hostWindow.bringToFront()
            }
            return true
        }
        this.markShareOpened(dedupeKey)

        const tab = this.app.openNewTabRaw({
            type: SharedSessionTabComponent,
            inputs: {
                shareUrl,
                parsedLink,
            },
        })
        this.app.selectTab(tab)
        if (focusWindow) {
            this.hostWindow.bringToFront()
        }
        return true
    }

    private findOpenSharedSessionTab (parsedLink: ParsedShareSessionLink): SharedSessionTabComponent | null {
        for (const tab of this.getAllTabs()) {
            if (!(tab instanceof SharedSessionTabComponent)) {
                continue
            }
            const openLink = tab.parsedLink ?? this.sessionSharing.parseShareUrl(tab.shareUrl)
            if (!openLink) {
                continue
            }
            if (openLink.sessionId === parsedLink.sessionId && openLink.wsUrl === parsedLink.wsUrl) {
                return tab
            }
        }
        return null
    }

    private getAllTabs (): any[] {
        const allTabs: any[] = []
        for (const topLevelTab of this.app.tabs) {
            if (topLevelTab instanceof SplitTabComponent) {
                allTabs.push(...topLevelTab.getAllTabs())
            } else {
                allTabs.push(topLevelTab)
            }
        }
        return allTabs
    }

    private getShareDedupeKey (parsedLink: ParsedShareSessionLink): string {
        return `${parsedLink.wsUrl}|${parsedLink.sessionId}|${parsedLink.token}`
    }

    private wasShareRecentlyOpened (key: string): boolean {
        this.pruneRecentlyOpenedShares()
        const timestamp = this.recentlyOpenedShares.get(key)
        if (!timestamp) {
            return false
        }
        return Date.now() - timestamp < this.shareOpenDedupeWindowMs
    }

    private markShareOpened (key: string): void {
        this.pruneRecentlyOpenedShares()
        this.recentlyOpenedShares.set(key, Date.now())
    }

    private pruneRecentlyOpenedShares (): void {
        const cutoff = Date.now() - this.shareOpenDedupeWindowMs
        for (const [key, timestamp] of this.recentlyOpenedShares.entries()) {
            if (timestamp < cutoff) {
                this.recentlyOpenedShares.delete(key)
            }
        }
    }
}
