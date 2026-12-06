import { Injectable, Inject } from '@angular/core'
import * as mixpanel from 'mixpanel'
import { v4 as uuidv4 } from 'uuid'
import { ConfigService } from './config.service'
import { PlatformService, BOOTSTRAP_DATA, BootstrapData, HostAppService } from '../api'

/** This app's repository: the same one the updater and the help wiki use. */
const PROJECT_REPO_URL = 'https://github.com/amishagrawal2001-arch/tlink-dev'

/**
 * Mixpanel project token for opt-in launch analytics, or null for none.
 * The token this code arrived with (bb4638b0…, from the initial import of
 * the upstream project) belongs to a project this app doesn't own, so
 * analytics were going to someone else's Mixpanel. Set this app's own
 * token here to turn analytics back on; until then nothing is sent and the
 * switch is hidden.
 */
const ANALYTICS_TOKEN: string|null = null

@Injectable({ providedIn: 'root' })
export class HomeBaseService {
    appVersion: string
    mixpanel: any

    /** @hidden */
    // eslint-disable-next-line @typescript-eslint/max-params -- Angular dependency injection
    private constructor (
        private config: ConfigService,
        private platform: PlatformService,
        private hostApp: HostAppService,
        @Inject(BOOTSTRAP_DATA) private bootstrapData: BootstrapData,
    ) {
        this.appVersion = platform.getAppVersion()

        if (this.config.store.enableAnalytics && !this.config.store.enableWelcomeTab) {
            this.enableAnalytics()
        }
    }

    openGitHub (): void {
        // Was github.com/Eugeny/tlink (a rename of upstream's repo), which doesn't exist.
        this.platform.openExternal(PROJECT_REPO_URL)
    }

    openDiscord (): void {
        this.platform.openExternal('https://discord.gg/Vn7BjmzhtF')
    }

    openTranslations (): void {
        this.platform.openExternal('https://translate.tlink.sh/project/tlink')
    }

    reportBug (): void {
        let body = `Version: ${this.appVersion}\n`
        body += `Platform: ${this.hostApp.platform} ${process.arch} ${this.platform.getOSRelease()}\n`
        const plugins = this.bootstrapData.installedPlugins.filter(x => !x.isBuiltin).map(x => x.name)
        body += `Plugins: ${plugins.join(', ') || 'none'}\n`
        body += `Frontend: ${this.config.store.terminal?.frontend}\n\n`
        this.platform.openExternal(`${PROJECT_REPO_URL}/issues/new?body=${encodeURIComponent(body)}`)
    }

    /** Whether there's an analytics project to send to (see ANALYTICS_TOKEN). */
    get analyticsAvailable (): boolean {
        return !!ANALYTICS_TOKEN
    }

    enableAnalytics (): void {
        if (!ANALYTICS_TOKEN) {
            return
        }
        if (!window.localStorage.analyticsUserID) {
            window.localStorage.analyticsUserID = uuidv4()
        }
        this.mixpanel = (mixpanel as any).init(ANALYTICS_TOKEN)
        if (!window.localStorage.installEventSent) {
            this.mixpanel.track('freshInstall', this.getAnalyticsProperties())
            window.localStorage.installEventSent = true
        }
        this.mixpanel.track('launch', this.getAnalyticsProperties())
    }

    getAnalyticsProperties (): Record<string, string> {
        return {
            distinct_id: window.localStorage.analyticsUserID,
            platform: process.platform,
            os: this.platform.getOSRelease(),
            version: this.appVersion,
        }
    }
}
