import { NgModule, ModuleWithProviders, LOCALE_ID } from '@angular/core'
import { BrowserAnimationsModule } from '@angular/platform-browser/animations'
import { CommonModule } from '@angular/common'
import { FormsModule } from '@angular/forms'
import { NgbModule, NgbTooltipConfig } from '@ng-bootstrap/ng-bootstrap'
import { DragDropModule } from '@angular/cdk/drag-drop'
import { TranslateModule, TranslateCompiler, TranslateService, MissingTranslationHandler } from '@ngx-translate/core'
import { TranslateMessageFormatCompiler, MESSAGE_FORMAT_CONFIG } from 'ngx-translate-messageformat-compiler'

import '@angular/localize/init'

import { AppRootComponent } from './components/appRoot.component'
import { CheckboxComponent } from './components/checkbox.component'
import { TabBodyComponent } from './components/tabBody.component'
import { PromptModalComponent } from './components/promptModal.component'
import { ColorPickerModalComponent } from './components/colorPickerModal.component'
import { SafeModeModalComponent } from './components/safeModeModal.component'
import { StartPageComponent } from './components/startPage.component'
import { TabHeaderComponent } from './components/tabHeader.component'
import { TitleBarComponent } from './components/titleBar.component'
import { ToggleComponent } from './components/toggle.component'
import { WindowControlsComponent } from './components/windowControls.component'
import { RenameTabModalComponent } from './components/renameTabModal.component'
import { SelectorModalComponent } from './components/selectorModal.component'
import { SplitTabComponent, SplitTabRecoveryProvider } from './components/splitTab.component'
import { SplitTabSpannerComponent } from './components/splitTabSpanner.component'
import { SplitTabDropZoneComponent } from './components/splitTabDropZone.component'
import { SplitTabPaneLabelComponent } from './components/splitTabPaneLabel.component'
import { UnlockVaultModalComponent } from './components/unlockVaultModal.component'
import { WelcomeTabComponent } from './components/welcomeTab.component'
import { TransfersMenuComponent } from './components/transfersMenu.component'
import { ProfileIconComponent } from './components/profileIcon.component'
import { TelemetryChartComponent } from './components/telemetryChart.component'
import { TelemetryViewsComponent } from './components/telemetryViews.component'
import { TelemetryPathComponent } from './components/telemetryPath.component'
import { ShareSessionModalComponent } from './components/shareSessionModal.component'
import { ReportProblemModalComponent } from './components/reportProblemModal.component'
import { installRecentErrorCapture, recentErrors } from './utils/problemReport'

import { AutofocusDirective } from './directives/autofocus.directive'
import { AlwaysVisibleTypeaheadDirective } from './directives/alwaysVisibleTypeahead.directive'
import { FastHtmlBindDirective } from './directives/fastHtmlBind.directive'
import { DropZoneDirective } from './directives/dropZone.directive'
import { CdkAutoDropGroup } from './directives/cdkAutoDropGroup.directive'

import { Theme, CLIHandler, TabContextMenuItemProvider, TabRecoveryProvider, HotkeyProvider, ConfigProvider, PlatformService, FileProvider, ProfilesService, ProfileProvider, QuickConnectProfileProvider, SelectorOption, Profile, SelectorService, CommandProvider, PartialProfileGroup, ProfileGroup, HostAppService } from './api'

import { AppService } from './services/app.service'
import { ConfigService } from './services/config.service'
import { VaultFileProvider } from './services/vault.service'
import { HotkeysService } from './services/hotkeys.service'
import { CustomMissingTranslationHandler, LocaleService, TlinkFormatedDatePipe } from './services/locale.service'
import { CommandService } from './services/commands.service'
import { FilesizePipe } from './pipes/filesize.pipe'

import { NewTheme } from './theme'
import { CoreConfigProvider } from './config'
import { AppHotkeyProvider } from './hotkeys'
import { TaskCompletionContextMenu, CommonOptionsContextMenu, TabManagementContextMenu, ProfilesContextMenu } from './tabContextMenu'
import { LastCLIHandler, ProfileCLIHandler } from './cli'
import { SplitLayoutProfilesService } from './profiles'
import { CoreCommandProvider, BookmarksCommandProvider } from './commands'
import { BookmarksPanelComponent } from './components/bookmarksPanel.component'
import { BookmarkEditModalComponent } from './components/bookmarkEditModal.component'
import { CodeEditorTabComponent } from './components/codeEditorTab.component'
// import { CodeEditorRecoveryProvider } from './codeEditorRecoveryProvider' // Tlink Studio - deactivated
import { TLINK_LICENSE_CONFIG } from '../../tlink-license-client/src/lib/tlink-license.config'
import { licenseSealedItems } from './licenseFile'
import { TlinkLicenseModule } from '../../tlink-license-client/src/lib/tlink-license.module'
import { OFFLINE_PUBLIC_KEY } from './offline-public-key'

// Keep this window's recent errors and warnings for "Report a problem"
// (shown to the user, and only sent if they choose to).
if (typeof window !== 'undefined') {
    installRecentErrorCapture(recentErrors, console, window)
}

export function TranslateMessageFormatCompilerFactory (): TranslateMessageFormatCompiler {
    return new TranslateMessageFormatCompiler()
}

function isCancellationErrorLike (error: unknown, depth = 0): boolean {
    if (!error || depth > 4) {
        return false
    }
    if (typeof error === 'string') {
        const message = error.trim().toLowerCase()
        return message === 'canceled'
            || message === 'cancelled'
            || message === 'canceled: canceled'
            || message === 'cancelled: cancelled'
    }
    if (typeof error !== 'object') {
        return false
    }
    const err = error as any
    const name = typeof err.name === 'string' ? err.name.trim().toLowerCase() : ''
    const message = typeof err.message === 'string' ? err.message.trim().toLowerCase() : ''
    if (
        name === 'canceled'
        || name === 'cancelled'
        || name.includes('cancellation')
        || message === 'canceled'
        || message === 'cancelled'
        || message === 'canceled: canceled'
        || message === 'cancelled: cancelled'
    ) {
        return true
    }
    const nested = err.ngOriginalError ?? err.originalError ?? err.rejection ?? err.reason ?? err.error
    if (!nested || nested === err) {
        return false
    }
    return isCancellationErrorLike(nested, depth + 1)
}

let cancellationRejectionHandlerInstalled = false

function installCancellationRejectionHandler (): void {
    if (cancellationRejectionHandlerInstalled || typeof window === 'undefined' || typeof window.addEventListener !== 'function') {
        return
    }
    cancellationRejectionHandlerInstalled = true
    window.addEventListener('unhandledrejection', event => {
        if (isCancellationErrorLike(event.reason)) {
            event.preventDefault()
        }
    })
}

// License server used until the user saves one in Settings › License.
// TLINK_LICENSE_SERVER_URL overrides it; dev builds (TLINK_DEV) default to a
// locally running tyllink-be, release builds to the production Tyllink API
// (the "/dev" stage name is historical: this gateway is production).
const PRODUCTION_LICENSE_SERVER_URL = 'https://b8yf8qingg.execute-api.us-west-1.amazonaws.com/dev/api/v1'
const LICENSE_SERVER_URL_OVERRIDE = process.env.TLINK_LICENSE_SERVER_URL?.trim()
const DEFAULT_LICENSE_SERVER_URL = LICENSE_SERVER_URL_OVERRIDE
    ? LICENSE_SERVER_URL_OVERRIDE
    : process.env.TLINK_DEV ? 'http://127.0.0.1:8000/api/v1' : PRODUCTION_LICENSE_SERVER_URL

const LICENSE_CONFIG = {
    productCode: 'tyllink_terminal',
    appName: 'NexTerm',
    appLogoUrl: require('../../build/icons/256x256.png'),
    serverUrl: DEFAULT_LICENSE_SERVER_URL,
    purchaseUrl: 'https://www.tyllink.net/',
    splashDurationMs: 2000,
    gracePeriodHours: 48,
    offlinePublicKey: OFFLINE_PUBLIC_KEY,
}

const PROVIDERS = [
    { provide: HotkeyProvider, useClass: AppHotkeyProvider, multi: true },
    { provide: Theme, useClass: NewTheme, multi: true },
    { provide: ConfigProvider, useClass: CoreConfigProvider, multi: true },
    { provide: TabContextMenuItemProvider, useClass: CommonOptionsContextMenu, multi: true },
    { provide: TabContextMenuItemProvider, useClass: TabManagementContextMenu, multi: true },
    { provide: TabContextMenuItemProvider, useClass: TaskCompletionContextMenu, multi: true },
    { provide: TabContextMenuItemProvider, useClass: ProfilesContextMenu, multi: true },
    { provide: TabRecoveryProvider, useExisting: SplitTabRecoveryProvider, multi: true },
    // { provide: TabRecoveryProvider, useClass: CodeEditorRecoveryProvider, multi: true }, // Tlink Studio - deactivated
    { provide: CLIHandler, useClass: ProfileCLIHandler, multi: true },
    { provide: CLIHandler, useClass: LastCLIHandler, multi: true },
    { provide: FileProvider, useClass: VaultFileProvider, multi: true },
    { provide: ProfileProvider, useExisting: SplitLayoutProfilesService, multi: true },
    { provide: CommandProvider, useExisting: CoreCommandProvider, multi: true },
    { provide: CommandProvider, useExisting: BookmarksCommandProvider, multi: true },
    {
        provide: LOCALE_ID,
        deps: [LocaleService],
        useFactory: locale => locale.getLocale(),
    },
    {
        // The version is shown on the start screen and sent to the license server.
        provide: TLINK_LICENSE_CONFIG,
        deps: [PlatformService],
        useFactory: (platform: PlatformService) => ({ ...LICENSE_CONFIG, appVersion: platform.getAppVersion(), sealedItems: licenseSealedItems(platform, process.platform) }),
    },
    {
        provide: MESSAGE_FORMAT_CONFIG,
        useValue: LocaleService.allLanguages.map(x => x.code),
    },
]

/** @hidden */
@NgModule({
    imports: [
        BrowserAnimationsModule,
        CommonModule,
        FormsModule,
        NgbModule,
        DragDropModule,
        TlinkLicenseModule.forRoot(),
        TranslateModule.forRoot({
            defaultLanguage: 'en',
            compiler: {
                provide: TranslateCompiler,
                useFactory: TranslateMessageFormatCompilerFactory,
            },
            missingTranslationHandler: {
                provide: MissingTranslationHandler,
                useClass: CustomMissingTranslationHandler,
            },
        }),
    ],
    declarations: [
        AppRootComponent,
        CheckboxComponent,
        PromptModalComponent,
        ColorPickerModalComponent,
        StartPageComponent,
        TabBodyComponent,
        TabHeaderComponent,
        TitleBarComponent,
        ToggleComponent,
        WindowControlsComponent,
        RenameTabModalComponent,
        SafeModeModalComponent,
        CodeEditorTabComponent,
        AutofocusDirective,
        FastHtmlBindDirective,
        AlwaysVisibleTypeaheadDirective,
        SelectorModalComponent,
        SplitTabComponent,
        SplitTabSpannerComponent,
        SplitTabDropZoneComponent,
        SplitTabPaneLabelComponent,
        UnlockVaultModalComponent,
        WelcomeTabComponent,
        TransfersMenuComponent,
        ShareSessionModalComponent,
        ReportProblemModalComponent,
        BookmarksPanelComponent,
        BookmarkEditModalComponent,
        DropZoneDirective,
        CdkAutoDropGroup,
        ProfileIconComponent,
        TlinkFormatedDatePipe,
        FilesizePipe,
        TelemetryChartComponent,
        TelemetryViewsComponent,
        TelemetryPathComponent,
    ],
    exports: [
        AppRootComponent,
        CheckboxComponent,
        ToggleComponent,
        PromptModalComponent,
        ColorPickerModalComponent,
        AutofocusDirective,
        DropZoneDirective,
        FastHtmlBindDirective,
        AlwaysVisibleTypeaheadDirective,
        DragDropModule,
        TranslateModule,
        CdkAutoDropGroup,
        ProfileIconComponent,
        TlinkFormatedDatePipe,
        FilesizePipe,
        CodeEditorTabComponent,
        TelemetryChartComponent,
        TelemetryViewsComponent,
        TelemetryPathComponent,
    ],
})
export default class AppModule { // eslint-disable-line @typescript-eslint/no-extraneous-class
    // Angular injects each service as its own constructor parameter.
    // eslint-disable-next-line @typescript-eslint/max-params
    constructor (
        app: AppService,
        config: ConfigService,
        platform: PlatformService,
        hotkeys: HotkeysService,
        commands: CommandService,
        hostApp: HostAppService,
        ngbTooltipConfig: NgbTooltipConfig,
        public locale: LocaleService,
        private translate: TranslateService,
        private profilesService: ProfilesService,
        private selector: SelectorService,
    ) {
        installCancellationRejectionHandler()

        app.ready$.subscribe(() => {
            config.ready$.toPromise().then(() => {
                if (config.store.enableWelcomeTab) {
                    app.openNewTabRaw({ type: WelcomeTabComponent })
                }
            })
        })

        platform.setErrorHandler(err => {
            if (isCancellationErrorLike(err)) {
                return
            }
            console.error('Unhandled exception:', err)
        })

        hotkeys.hotkey$.subscribe(async hotkey => {
            if (hotkey.startsWith('profile.')) {
                const id = hotkey.substring(hotkey.indexOf('.') + 1)
                const profiles = await profilesService.getProfiles()
                const profile = profiles.find(x => ProfilesService.getProfileHotkeyName(x) === id)
                if (profile) {
                    profilesService.openNewTabForProfile(profile)
                }
            } else if (hotkey.startsWith('profile-selectors.')) {
                const id = hotkey.substring(hotkey.indexOf('.') + 1)
                const provider = profilesService.getProviders().find(x => x.id === id)
                if (!provider) {
                    return
                }
                this.showSelector(provider).catch(() => null)
            } else if (hotkey.startsWith('group-selectors.')) {
                const id = hotkey.substring(hotkey.indexOf('.') + 1)
                const groups = await this.profilesService.getProfileGroups({ includeProfiles: true })
                const group = groups.find(x => x.id === id)
                if (!group) {
                    return
                }
                this.showGroupSelector(group).catch(() => null)
            } else if (hotkey === 'command-palette') {
                commands.showPalette().catch(() => null)
            } else if (hotkey === 'command-selector') {
                commands.showSelector().catch(() => null)
            } else if (hotkey === 'profile-selector') {
                commands.run('core:profile-selector', {})
            } else if (hotkey === 'toggle-bookmarks') {
                commands.run('core:toggle-bookmarks', {})
            }
        })

        // Menu bar events
        hostApp.commandPaletteRequest$.subscribe(() => {
            commands.showPalette().catch(() => null)
        })
        hostApp.toggleBookmarksRequest$.subscribe(() => {
            commands.run('core:toggle-bookmarks', {})
        })
        hostApp.toggleRecordingRequest$.subscribe(() => {
            commands.run('terminal:toggle-recording', {})
        })
        hostApp.openRecordingRequest$.subscribe(() => {
            commands.run('terminal:open-recording', {})
        })
        hostApp.reportProblemRequest$.subscribe(() => {
            commands.run('core:report-problem', {})
        })

        ngbTooltipConfig.openDelay = 750
        ngbTooltipConfig.placement = 'top bottom auto'
        ngbTooltipConfig.container = 'body'
    }

    async showSelector (provider: ProfileProvider<Profile>): Promise<void> {
        if (this.selector.active) {
            return
        }

        let profiles = await this.profilesService.getProfiles()

        profiles = profiles.filter(x => !x.isTemplate && x.type === provider.id)

        const options: SelectorOption<void>[] = profiles.map(p => ({
            ...this.profilesService.selectorOptionForProfile(p),
            callback: () => this.profilesService.openNewTabForProfile(p),
        }))

        if (provider instanceof QuickConnectProfileProvider) {
            options.push({
                name: this.translate.instant('Quick connect'),
                freeInputPattern: this.translate.instant('Connect to "%s"...'),
                icon: 'fas fa-arrow-right',
                description: `(${provider.name.toUpperCase()})`,
                callback: query => {
                    const p = provider.quickConnect(query)
                    if (p) {
                        this.profilesService.openNewTabForProfile(p)
                    }
                },
            })
        }

        await this.selector.show(this.translate.instant('Select profile'), options)
    }

    async showGroupSelector (group: PartialProfileGroup<ProfileGroup>): Promise<void> {
        if (this.selector.active) {
            return
        }

        const profiles = group.profiles ?? []

        const options: SelectorOption<void>[] = profiles.map(p => ({
            ...this.profilesService.selectorOptionForProfile(p),
            callback: () => this.profilesService.openNewTabForProfile(p),
        }))

        await this.selector.show(this.translate.instant('Select profile'), options)
    }

    static forRoot (): ModuleWithProviders<AppModule> {
        return {
            ngModule: AppModule,
            providers: [
                ...PROVIDERS,
            ],
        }
    }
}

export { AppRootComponent as bootstrap }
export * from './api'
export { AppHotkeyProvider }
export { ColorPickerModalComponent } from './components/colorPickerModal.component'
export { ShareSessionModalComponent } from './components/shareSessionModal.component'
// WorkspaceService, Workspace, SplitLayout and TabLayout come from './api'
// (api/index.ts re-exports them); the services below via their export *.
export { SessionSharingService, ParsedShareSessionLink, ParsedShareSessionBundleLink } from './services/sessionSharing.service'
export { BackupService, Backup, BackupConfig } from './services/backup.service'
export { CodeEditorTabComponent } from './components/codeEditorTab.component'
export * from './services/terminalContext.service'
export * from './services/terminalOutputAnalyzer.service'
export * from './services/commandSuggestionEngine.service'
export * from './services/scriptGenerator.service'

// Deprecations
export { ToolbarButton as IToolbarButton } from './api'
export { HotkeyDescription as IHotkeyDescription } from './api'
