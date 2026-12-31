/* eslint-disable @typescript-eslint/explicit-module-boundary-types */
import { Component, HostListener, Input } from '@angular/core'
import { ConfigService, AppService, SplitTabComponent, ProfilesService, SelectorService, TabsService, SelectorOption, PartialProfile, Profile } from 'tlink-core'
import { BaseTerminalTabComponent } from '../api/baseTerminalTab.component'

/** @hidden */
@Component({
    standalone: false,
    selector: 'terminal-toolbar',
    templateUrl: './terminalToolbar.component.pug',
    styleUrls: ['./terminalToolbar.component.scss'],
})
export class TerminalToolbarComponent {
    @Input() tab: BaseTerminalTabComponent<any>

    // eslint-disable-next-line @typescript-eslint/no-useless-constructor, @typescript-eslint/max-params -- Angular dependency injection
    constructor (
        private app: AppService,
        private profiles: ProfilesService,
        private selector: SelectorService,
        private tabs: TabsService,
        private config: ConfigService,
    ) { }

    onTabDragStart (): void {
        this.app.emitTabDragStarted(this.tab)
    }

    onTabDragEnd (): void {
        setTimeout(() => {
            this.app.emitTabDragEnded()
            this.app.emitTabsChanged()
        })
    }

    get shouldShowDragHandle (): boolean {
        return this.tab.topmostParent instanceof SplitTabComponent && this.tab.topmostParent.getAllTabs().length > 1
    }

    @HostListener('mouseenter') onMouseEnter () {
        this.tab.showToolbar()
    }

    @HostListener('mouseleave') onMouseLeave () {
        this.tab.hideToolbar()
    }

    async newWithProfile (): Promise<void> {
        if (this.selector.active) {
            return
        }
        const allProfiles = await this.profiles.getProfiles({ includeBuiltin: true })
        const filtered = allProfiles.filter(p => !p.isBuiltin || p.type === 'chatgpt')

        const openProfile = async (profile: PartialProfile<Profile>): Promise<void> => {
            // A profile that keeps one tab per window (AI Chat) moves that tab
            // next to this terminal instead of opening a second one.
            const openTab = this.profiles.findOpenTabForProfile(profile)
            if (openTab) {
                const split = this.tab.topmostParent
                if (
                    split instanceof SplitTabComponent &&
                    openTab.parent instanceof SplitTabComponent &&
                    !split.getAllTabs().includes(openTab)
                ) {
                    await split.addTab(openTab, this.tab, 'r')
                }
                this.app.showTab(openTab)
                return
            }
            const params = await this.profiles.newTabParametersForProfile(profile)
            if (!params) {
                return
            }
            if (this.tab.topmostParent instanceof SplitTabComponent) {
                await this.tab.topmostParent.addTab(this.tabs.create(params), this.tab, 'r')
            } else {
                this.app.openNewTab(params)
            }
        }

        const options: SelectorOption<void>[] = filtered.map(p => ({
            ...this.profiles.selectorOptionForProfile(p),
            result: undefined,
            callback: async () => openProfile(p),
        }))

        // Add quick connect options for each protocol provider
        this.profiles.getProviders().forEach(provider => {
            const quickConnectProvider: any = provider
            if (typeof quickConnectProvider.quickConnect === 'function') {
                options.push({
                    name: `Quick connect (${provider.name.toUpperCase()})`,
                    freeInputPattern: `Connect to "%s"... (${provider.name.toUpperCase()})`,
                    icon: 'fas fa-arrow-right',
                    weight: provider.id === this.config.store.defaultQuickConnectProvider ? 99 : 100,
                    callback: async (query?: string) => {
                        if (!query) {
                            return
                        }
                        const profile = quickConnectProvider.quickConnect(query)
                        if (profile) {
                            await openProfile(profile)
                        }
                    },
                })
            }
        })

        await this.selector.show('New with profile', options).catch(() => null)
    }
}
