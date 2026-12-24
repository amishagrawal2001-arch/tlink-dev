import deepClone from 'clone-deep'
import { Injectable, Inject } from '@angular/core'
import { TabRecoveryProvider, RecoveryToken } from '../api/tabRecovery'
import { BaseTabComponent, GetRecoveryTokenOptions } from '../components/baseTab.component'
import { Logger, LogService } from './log.service'
import { ConfigService } from './config.service'
import { restoreProfileSecrets, stripProfileSecrets, withoutProfileSecrets } from '../secrets'
import { NewTabParameters } from './tabs.service'
import { SyncedCodeService } from './syncedCode.service'

/** @hidden */
@Injectable({ providedIn: 'root' })
export class TabRecoveryService {
    logger: Logger
    enabled = false

    // eslint-disable-next-line @typescript-eslint/max-params -- Angular dependency injection
    private constructor (
        @Inject(TabRecoveryProvider) private tabRecoveryProviders: TabRecoveryProvider<BaseTabComponent>[]|null,
        private config: ConfigService,
        private syncedCode: SyncedCodeService,
        log: LogService,
    ) {
        this.logger = log.create('tabRecovery')
        this.config.ready$.subscribe(() => this.dropStoredSecrets())
    }

    async saveTabs (tabs: BaseTabComponent[]): Promise<void> {
        if (!this.enabled || !this.config.store.recoverTabs) {
            return
        }
        window.localStorage.tabsRecovery = JSON.stringify(
            (await Promise.all(
                tabs.map(async tab => this.getFullRecoveryToken(tab, { includeState: true })),
            )).filter(token => !!token),
        )
    }

    /**
     * A tab's saved state, for localStorage (tab restore), workspaces, split
     * layouts and moving or duplicating tabs. Connection secrets (passwords,
     * tokens: `ConfigService.secretProfileOptionKeys`) are left out, because
     * those places aren't encrypted; `recoverTab` puts them back from the
     * stored profile.
     */
    async getFullRecoveryToken (tab: BaseTabComponent, options?: GetRecoveryTokenOptions): Promise<RecoveryToken|null> {
        const live = await tab.getRecoveryToken(options)
        const token: RecoveryToken|null = live ? withoutProfileSecrets(live, this.config.secretProfileOptionKeys) : null
        if (token) {
            token.tabTitle = tab.title
            token.tabCustomTitle = tab.customTitle
            if (tab.icon) {
                token.tabIcon = tab.icon
            }
            if (tab.color) {
                token.tabColor = tab.color
            }
            token.disableDynamicTitle = tab['disableDynamicTitle']
        }
        return token
    }

    async recoverTab (savedToken: RecoveryToken): Promise<NewTabParameters<BaseTabComponent>|null> {
        // Secrets were left out when the tab was saved: take them from the
        // stored profile with the same id (a quick-connect profile that isn't
        // stored asks for its password again).
        const token: RecoveryToken = deepClone(savedToken)
        const stored = this.config.store.profiles ?? []
        restoreProfileSecrets(token, this.config.secretProfileOptionKeys, id => stored.find(profile => profile?.id === id)?.options)
        for (const provider of this.config.enabledServices(this.tabRecoveryProviders ?? [])) {
            try {
                if (!await provider.applicableTo(token)) {
                    continue
                }
                // A workspace or layout from config sync can hold a command that hasn't run here.
                if (!await this.syncedCode.confirm(token, `The tab "${token.tabTitle ?? token.profile?.name ?? token.type}"`)) {
                    return null
                }
                const tab = await provider.recover(token)
                tab.inputs = tab.inputs ?? {}
                tab.inputs.icon = token.tabIcon ?? null
                tab.inputs.color = token.tabColor ?? null
                tab.inputs.title = token.tabTitle || ''
                tab.inputs.customTitle = token.tabCustomTitle || ''
                tab.inputs.disableDynamicTitle = token.disableDynamicTitle
                return tab
            } catch (error) {
                this.logger.warn('Tab recovery crashed:', token, provider, error)
            }
        }
        return null
    }

    /** Up to version 2.1.40 a new tab was saved with its password: drops those copies. */
    private dropStoredSecrets (): void {
        try {
            const saved = window.localStorage.tabsRecovery
            if (saved) {
                const tabs = JSON.parse(saved)
                stripProfileSecrets(tabs, this.config.secretProfileOptionKeys)
                window.localStorage.tabsRecovery = JSON.stringify(tabs)
            }
        } catch (error) {
            this.logger.error('Could not clean the saved tabs:', error)
        }
    }

    async recoverTabs (): Promise<NewTabParameters<BaseTabComponent>[]> {
        if (window.localStorage.tabsRecovery) {
            const tabs: NewTabParameters<BaseTabComponent>[] = []
            for (const token of JSON.parse(window.localStorage.tabsRecovery)) {
                const tab = await this.recoverTab(token)
                if (tab) {
                    tabs.push(tab)
                }
            }
            return tabs
        }
        return []
    }
}
