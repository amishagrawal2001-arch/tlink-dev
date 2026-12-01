import { Component, ViewEncapsulation, OnInit, Input } from '@angular/core';
import { BaseProviderConfig } from '../../shared/base-provider-config';
import { describeUpstreamError, ModelOption } from '../../shared/provider-shared.types';

/**
 * Tlink Agentic gateway. Handles the legacy alias migration: both
 * `tlink-agent` and `tlink-proxy` configs are rolled into `tlink-agentic`
 * at load time in the shell, so this child only has to deal with one
 * active config object regardless of the historic key.
 *
 * The `auto` model mode (where the proxy picks) is a toggle beside the
 * model picker; flipping it preserves the user's last manual selection
 * so toggling off isn't destructive.
 */
@Component({
    selector: 'app-tlink-agentic-config',
    templateUrl: './tlink-agentic-config.component.html',
    encapsulation: ViewEncapsulation.None,
})
export class TlinkAgenticConfigComponent extends BaseProviderConfig implements OnInit {
    /** Passed in by the shell so this child knows which stored key holds
     *  the config object (usually `tlink-agentic`, but legacy installs
     *  may still see `tlink-agent` or `tlink-proxy`). */
    @Input() activeKey = 'tlink-agentic';

    proxyModels: ModelOption[] = [];
    proxyModelsLoading = false;
    modelsLoadError = '';

    private lastManualModel?: string;

    ngOnInit(): void {
        if (this.config?.baseURL) {
            // Mirror the monolith's preload behavior: fire-and-forget on init.
            this.refreshTlinkProxyModels(true).catch(err => {
                this.logger.warn('Tlink Agentic models preload failed', { error: err?.message || err });
            });
        }
    }

    onApiKeyBlur(): void {
        // The proxy doesn't require an API key, but when one is set a blur
        // still triggers a refresh for parity with the other cloud providers.
        if (!this.config) { return; }
        this.refreshTlinkProxyModels(false).catch(() => { /* error already captured */ });
    }

    isProxyModelKnown(id: string | undefined): boolean {
        if (!id) { return false; }
        return this.proxyModels.some(m => m.id === id);
    }

    isProxyModelAuto(): boolean {
        const current = this.config?.model;
        return typeof current === 'string' && current.toLowerCase() === 'auto';
    }

    setProxyAutoMode(enabled: boolean): void {
        if (!this.config) { return; }
        if (enabled) {
            if (this.config.model && !this.isProxyModelAuto()) {
                this.lastManualModel = this.config.model;
            }
            this.config.model = 'auto';
        } else {
            const fallback = this.lastManualModel || this.proxyModels[0]?.id;
            if (fallback) {
                this.config.model = fallback;
            }
        }
    }

    async refreshTlinkProxyModels(silent = false): Promise<void> {
        if (!this.config?.baseURL) {
            if (!silent) { this.toast.error('Please set Tlink Agentic Base URL first'); }
            return;
        }
        const baseURL = (this.config.baseURL || '').replace(/\/$/, '');
        this.proxyModelsLoading = true;
        this.modelsLoadError = '';
        this.logger.info('Refreshing Tlink Agentic models...', { baseURL, silent });
        try {
            const headers: Record<string, string> = { 'Content-Type': 'application/json' };
            if (this.config.apiKey) {
                headers['Authorization'] = `Bearer ${this.config.apiKey}`;
            }
            const resp = await fetch(`${baseURL}/models`, { method: 'GET', headers });
            if (!resp.ok) {
                const text = await resp.text();
                throw new Error(describeUpstreamError(resp.status, text));
            }
            const data = await resp.json();
            const models: ModelOption[] = (data?.data || [])
                .map((m: any) => {
                    const id = m?.id as string | undefined;
                    if (!id || !id.trim()) return undefined;
                    const ownedBy = m?.owned_by as string | undefined;
                    const provider = m?.provider as string | undefined;
                    return { id, ownedBy, provider };
                })
                .filter((m: ModelOption | undefined): m is ModelOption => !!m);
            const seen = new Set<string>();
            const unique: ModelOption[] = [];
            for (const m of models) {
                if (!seen.has(m.id)) { seen.add(m.id); unique.push(m); }
            }
            unique.sort((a, b) => a.id.localeCompare(b.id));
            this.proxyModels = unique;
            if (!this.config.model && unique.length > 0) {
                this.config.model = unique[0].id;
            }
            this.logger.info('Tlink Agentic models list', { models: unique });
            if (!silent) { this.toast.success(`Loaded ${unique.length} models`); }
            this.logger.info('Tlink Agentic models refreshed', { count: unique.length, silent });
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            if (!silent) {
                this.toast.error(`Failed to refresh models: ${message.substring(0, 200)}`);
            }
            this.modelsLoadError = message.substring(0, 300);
            this.logger.error('Tlink Agentic models refresh failed', { error: message });
        } finally {
            this.proxyModelsLoading = false;
        }
    }

    async testConnection(): Promise<void> {
        const baseURL = (this.config?.baseURL || '').replace(/\/+$/, '');
        if (!baseURL) {
            this.toast.error('Please set Base URL first');
            this.connectionTestResult = { ok: false, message: 'Base URL is required' };
            return;
        }
        const endpoint = baseURL.endsWith('/v1')
            ? `${baseURL}/chat/completions`
            : `${baseURL}/v1/chat/completions`;
        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        if (this.config?.apiKey) {
            headers['Authorization'] = `Bearer ${this.config.apiKey}`;
        }
        await this.runCloudTestConnection({
            displayName: 'Tlink Agentic',
            endpoint,
            method: 'POST',
            headers,
            body: {
                model: this.config?.model || 'auto',
                max_tokens: 1,
                messages: [{ role: 'user', content: 'Hi' }],
            },
        });
    }
}
