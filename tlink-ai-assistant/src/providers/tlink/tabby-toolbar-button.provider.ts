import { Injectable } from '@angular/core';
import { ToolbarButtonProvider, ToolbarButton, AppService, SplitTabComponent } from 'tlink-core';
import { ConfigProviderService } from '../../services/core/config-provider.service';
import { LoggerService } from '../../services/core/logger.service';
import { TabbyStatus, TabbyStatusService } from '../../services/core/tabby-status.service';

/**
 * Two toolbar buttons: "Open Self-hosted AI" (shown in the left dock), and a
 * status dot (green running, amber running but needs/rejects the API token,
 * red stopped, grey checking) in the bottom-right toolbar.
 *
 * The dot follows TabbyStatusService, the same status the Self-hosted AI
 * settings card shows. The toolbar builds its buttons once, so this keeps
 * one button object and updates its title and icon in place (core's
 * Command.fromToolbarButton reads them live).
 *
 * Clicking the dot opens Tabby's web page while Tabby answers, which is also
 * where its API token is; while it's stopped, it opens the Self-hosted AI
 * settings, where Start is.
 *
 * tlink-core's AppRootComponent finds the open button by its label
 * (OPEN_SELF_HOSTED_AI_LABEL): change both together.
 */
export const OPEN_SELF_HOSTED_AI_LABEL = 'Open Self-hosted AI';

@Injectable()
export class TabbyToolbarButtonProvider extends ToolbarButtonProvider {
    private status: TabbyStatus;
    private readonly statusIconClass = 'tlink-tabby-status-icon';
    private readonly openUrlButton: ToolbarButton;
    private readonly statusButton: ToolbarButton;

    constructor(
        private app: AppService,
        private config: ConfigProviderService,
        private logger: LoggerService,
        private tabbyStatus: TabbyStatusService,
    ) {
        super();
        this.status = tabbyStatus.current;
        this.openUrlButton = {
            icon: `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" fill="currentColor" viewBox="0 0 16 16">
                <path d="M10.604 1a.5.5 0 0 1 .5.5v3.396a.5.5 0 0 1-1 0V2.707L5.354 7.457a.5.5 0 1 1-.708-.708l4.75-4.75H7.207a.5.5 0 0 1 0-1h3.397z"/>
                <path d="M13.5 3.5a.5.5 0 0 1 .5.5v8A2.5 2.5 0 0 1 11.5 14h-8A2.5 2.5 0 0 1 1 11.5v-8A2.5 2.5 0 0 1 3.5 1h3a.5.5 0 0 1 0 1h-3A1.5 1.5 0 0 0 2 3.5v8A1.5 1.5 0 0 0 3.5 13h8a1.5 1.5 0 0 0 1.5-1.5v-8a.5.5 0 0 1 .5-.5z"/>
            </svg>`,
            weight: 1,
            title: OPEN_SELF_HOSTED_AI_LABEL,
            touchBarTitle: 'Self-hosted AI',
            click: () => {
                this.openTabbyUrl();
            },
        };
        this.statusButton = {
            icon: this.getStatusIconSvg(),
            weight: 12,
            title: this.getStatusTitle(),
            touchBarTitle: 'Self-hosted AI',
            click: () => {
                this.onStatusClick();
            },
        };
        tabbyStatus.status$.subscribe(status => {
            this.status = status;
            this.statusButton.title = this.getStatusTitle();
            this.statusButton.icon = this.getStatusIconSvg();
            this.applyStatusToToolbarIcon();
        });
    }

    provide(): ToolbarButton[] {
        return [this.openUrlButton, this.statusButton];
    }

    private onStatusClick(): void {
        if (this.status.running) {
            this.openTabbyUrl();
        } else {
            this.openTabbyServerSettings();
        }
        // Re-check either way, so the dot reflects what the user just did.
        this.tabbyStatus.refresh().catch(error => {
            this.logger.warn('Failed to refresh Tabby status from toolbar click', { error: String(error) });
        });
    }

    private get locked(): boolean {
        const state = this.status.health.state;
        return this.status.running && (state === 'auth-required' || state === 'token-rejected');
    }

    private getStatusIconSvg(): string {
        const dotFill = this.getStatusDotColor();
        const ringStroke = this.getStatusRingColor();
        return `<svg class="${this.statusIconClass}" xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16" fill="none">
            <circle cx="8" cy="8" r="6" stroke="${ringStroke}" stroke-width="1.4"></circle>
            <circle class="tlink-tabby-status-dot" cx="8" cy="8" r="3.2" fill="${dotFill}"></circle>
        </svg>`;
    }

    private getStatusTitle(): string {
        if (!this.status.checked) {
            return 'Self-hosted AI: checking... (click for Self-hosted AI settings)';
        }
        // Keep "AI Assistant", "SSH" and "Open Self-hosted AI" out of this
        // text: the toolbar finds and filters its commands by those labels.
        const open = ` (click to open ${this.status.root || 'the Tabby page'})`;
        if (this.locked) {
            return this.status.health.state === 'token-rejected'
                ? `Self-hosted AI: running, API token rejected (update it under Settings → Providers → Tabby)${open}`
                : `Self-hosted AI: running, needs an API token (copy it from the Tabby page)${open}`;
        }
        if (this.status.running) {
            const chatModel = this.status.health.chatModel;
            return `Self-hosted AI: running${chatModel ? `, chat model ${chatModel}` : ''}${open}`;
        }
        return 'Self-hosted AI: stopped (click for Self-hosted AI settings)';
    }

    private getStatusDotColor(): string {
        if (!this.status.checked) {
            return '#9aa0a6';
        }
        if (this.locked) {
            return '#f59f00';
        }
        return this.status.running ? '#2fb344' : '#e03131';
    }

    private getStatusRingColor(): string {
        if (!this.status.checked) {
            return '#9aa0a6';
        }
        if (this.locked) {
            return '#f59f00';
        }
        return this.status.running ? '#2fb344' : '#a0a4aa';
    }

    private applyStatusToToolbarIcon(): void {
        if (typeof document === 'undefined') {
            return;
        }
        document.querySelectorAll(`svg.${this.statusIconClass}`).forEach(root => {
            const ring = root.querySelector('circle:first-of-type') as SVGCircleElement | null;
            const dot = root.querySelector('.tlink-tabby-status-dot') as SVGCircleElement | null;
            if (ring) {
                ring.setAttribute('stroke', this.getStatusRingColor());
            }
            if (dot) {
                dot.setAttribute('fill', this.getStatusDotColor());
            }
        });
    }

    /** Settings → Self-hosted AI (reuses an open Settings tab). */
    private openTabbyServerSettings(): void {
        try {
            const nodeRequire = (window as any).nodeRequire;
            if (!nodeRequire) {
                return;
            }
            const { SettingsTabComponent } = nodeRequire('tlink-settings');
            for (const tab of this.app.tabs) {
                // Only split tabs hold other tabs (AI Chat also has a getAllTabs()).
                const inner = tab instanceof SplitTabComponent ? tab.getAllTabs() : [tab];
                const settings = inner.find((t: any) => t instanceof SettingsTabComponent);
                if (settings) {
                    this.app.selectTab(tab);
                    if (tab instanceof SplitTabComponent) {
                        tab.focus(settings);
                    }
                    settings.activeTab = 'tabby-server';
                    return;
                }
            }
            this.app.openNewTabRaw({ type: SettingsTabComponent, inputs: { activeTab: 'tabby-server' } });
        } catch (error) {
            this.logger.error('Failed to open Self-hosted AI settings from toolbar', error);
        }
    }

    private async openTabbyUrl(): Promise<void> {
        try {
            const base = this.getTabbyBaseUrl();
            const url = this.getTabbyWebUrl(base);
            const win: any = window as any;
            const shell = win?.electron?.shell || win?.require?.('electron')?.shell;

            if (shell?.openExternal) {
                await shell.openExternal(url);
                return;
            }

            window.open(url, '_blank', 'noopener');
        } catch (error) {
            this.logger.error('Failed to open the Tabby web page from toolbar', error);
        }
    }

    private getTabbyBaseUrl(): string {
        const base = this.config.getProviderConfig('tabby')?.baseURL || 'http://localhost:8080';
        return String(base).trim().replace(/\/+$/, '');
    }

    private getTabbyWebUrl(baseURL: string): string {
        const trimmed = String(baseURL || '').trim().replace(/\/+$/, '');
        if (!trimmed) {
            return 'http://localhost:8080';
        }

        // Convert API endpoints to web root: /v1, /v1beta, /models
        return trimmed
            .replace(/\/(v1beta|v1)\/models$/i, '')
            .replace(/\/(v1beta|v1)$/i, '')
            .replace(/\/models$/i, '');
    }
}
