/* eslint-disable @typescript-eslint/explicit-module-boundary-types */
import { Injectable, Injector } from '@angular/core'
import { TranslateService } from '@ngx-translate/core'

import { HostAppService, Platform } from './api/hostApp'
import { AppService } from './services/app.service'
import { ProfilesService } from './services/profiles.service'
import { ConfigService } from './services/config.service'
import { CommandProvider, Command, CommandLocation } from './api/commands'
import { BookmarksService } from './services/bookmarks.service'
import { HomeBaseService } from './services/homeBase.service'
import { SidePanelService } from './services/sidePanel.service'
import { BookmarksPanelComponent } from './components/bookmarksPanel.component'
import { NotificationsService } from './services/notifications.service'
import { NO_TERMINAL_FOR_BOOKMARK, runBookmarkCommand } from './bookmarkRun'
// import { CodeEditorTabComponent } from './components/codeEditorTab.component' // Tlink Studio - deactivated

/** @hidden */
@Injectable({ providedIn: 'root' })
export class CoreCommandProvider extends CommandProvider {
    // eslint-disable-next-line @typescript-eslint/max-params -- Angular dependency injection
    constructor (
        private hostApp: HostAppService,
        // Tlink Studio is deactivated; AppService stays injected for DI stability.
        _app: AppService,
        private profilesService: ProfilesService,
        private translate: TranslateService,
        private config: ConfigService,
        // HomeBaseService is looked up when the command runs: creating it
        // here, at startup, reads the config before it has loaded.
        private injector: Injector,
    ) {
        super()
    }

    async activate () {
        const profile = await this.profilesService.showProfileSelector().catch(() => null)
        if (profile) {
            this.profilesService.launchProfile(profile)
        }
    }

    async provide (): Promise<Command[]> {
        return [
            {
                id: 'core:profile-selector',
                locations: [CommandLocation.StartPage],
                label: this.translate.instant('Profiles & connections'),
                icon: this.hostApp.platform === Platform.Web
                    ? require('./icons/plus.svg')
                    : require('./icons/profiles.svg'),
                run: async () => this.activate(),
            },
            {
                id: 'core:cycle-color-scheme',
                locations: [CommandLocation.RightToolbar],
                label: this.translate.instant('Switch color scheme'),
                icon: require('./icons/color-scheme.svg'),
                run: async () => this.cycleColorSchemeMode(),
            },
            {
                id: 'core:report-problem',
                label: this.translate.instant('Report a problem'),
                icon: 'fas fa-bug',
                run: async () => this.injector.get(HomeBaseService).reportBug(),
            },
            // Tlink Studio - deactivated
            // {
            //     id: 'core:new-code-editor',
            //     locations: [CommandLocation.StartPage],
            //     label: this.translate.instant('Tlink Studio'),
            //     icon: require('./icons/code.svg'),
            //     run: async () => {
            //         if (this.hostApp.openCodeEditorWindow()) {
            //             return
            //         }
            //         const existing = this.app.tabs.find(tab => tab instanceof CodeEditorTabComponent)
            //         if (existing) {
            //             this.app.selectTab(existing)
            //             return
            //         }
            //         this.app.openNewTab({ type: CodeEditorTabComponent })
            //     },
            // },
            ...this.profilesService.getRecentProfiles().map((profile, index) => ({
                id: `core:recent-profile-${index}`,
                label: profile.name,
                locations: [CommandLocation.StartPage],
                icon: require('./icons/history.svg'),
                run: async () => {
                    const p = (await this.profilesService.getProfiles()).find(x => x.id === profile.id) ?? profile
                    this.profilesService.launchProfile(p)
                },
            })),
        ]
    }

    private cycleColorSchemeMode (): void {
        const order: ('auto'|'dark'|'light')[] = ['auto', 'dark', 'light']
        const current = this.config.store.appearance.colorSchemeMode as 'auto'|'dark'|'light'|undefined
        const currentIndex = Math.max(0, order.indexOf(current ?? 'dark'))
        const next = order[(currentIndex + 1) % order.length]
        this.config.store.appearance.colorSchemeMode = next
        this.config.save()
    }
}

/** @hidden */
@Injectable({ providedIn: 'root' })
export class BookmarksCommandProvider extends CommandProvider {
    private bookmarksPanelReg = {
        id: 'bookmarks',
        component: BookmarksPanelComponent,
        label: 'Bookmarks',
        width: 280,
    }

    // eslint-disable-next-line @typescript-eslint/max-params -- Angular dependency injection
    constructor (
        private bookmarksService: BookmarksService,
        private sidePanel: SidePanelService,
        private translate: TranslateService,
        private app: AppService,
        private notifications: NotificationsService,
    ) {
        super()
        this.sidePanel.register(this.bookmarksPanelReg)
    }

    async provide (): Promise<Command[]> {
        const commands: Command[] = [
            {
                id: 'core:toggle-bookmarks',
                label: this.translate.instant('Toggle bookmarks panel'),
                icon: 'fas fa-bookmark',
                run: async () => {
                    this.sidePanel.toggle(this.bookmarksPanelReg)
                },
            },
        ]

        // Add individual bookmark commands for the palette
        for (const bookmark of this.bookmarksService.getAll()) {
            commands.push({
                id: `core:bookmark-${bookmark.id}`,
                label: bookmark.label,
                sublabel: bookmark.command,
                icon: 'fas fa-bookmark',
                run: async () => {
                    if (!runBookmarkCommand(this.app.activeTab, bookmark.command)) {
                        this.notifications.error(this.translate.instant(NO_TERMINAL_FOR_BOOKMARK))
                    }
                },
            })
        }

        return commands
    }
}
