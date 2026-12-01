import { Component, ViewEncapsulation, OnInit } from '@angular/core';
import { BaseProviderConfig } from '../../shared/base-provider-config';
import { describeUpstreamError, ModelOption } from '../../shared/provider-shared.types';

/**
 * Deepseek provider card body. Note the config key is `minimax` — the
 * provider was renamed to Deepseek but the stored config id stayed to
 * preserve existing users' setups.
 */
@Component({
    selector: 'app-deepseek-config',
    templateUrl: './deepseek-config.component.html',
    encapsulation: ViewEncapsulation.None,
})
export class DeepseekConfigComponent extends BaseProviderConfig implements OnInit {
    deepseekModels: ModelOption[] = [];
    deepseekModelsLoading = false;
    modelsLoadError = '';

    ngOnInit(): void {
        if (this.config?.apiKey) {
            this.refreshDeepseekModels(true).catch(err => {
                this.logger.warn('Deepseek models preload failed', { error: err?.message || err });
            });
        }
    }

    onApiKeyBlur(): void {
        if (!this.config?.apiKey) { return; }
        this.refreshDeepseekModels(false).catch(() => { /* error already captured */ });
    }

    async refreshDeepseekModels(silent = false): Promise<void> {
        if (!this.config?.apiKey) {
            if (!silent) { this.toast.error('Please set Deepseek API key first'); }
            return;
        }
        const baseURL = (this.config.baseURL || 'https://api.deepseek.com').replace(/\/$/, '');
        this.deepseekModelsLoading = true;
        this.modelsLoadError = '';
        this.logger.info('Refreshing Deepseek models...', { baseURL, silent });
        try {
            const resp = await fetch(`${baseURL}/v1/models`, {
                method: 'GET',
                headers: {
                    'Authorization': `Bearer ${this.config.apiKey}`,
                    'Content-Type': 'application/json',
                },
            });
            if (!resp.ok) {
                const text = await resp.text();
                throw new Error(describeUpstreamError(resp.status, text));
            }
            const data = await resp.json();
            const models: ModelOption[] = (data?.data || [])
                .map((m: any) => {
                    const id = m?.id as string | undefined;
                    const ownedBy = m?.owned_by as string | undefined;
                    return id && id.trim().length > 0 ? { id, ownedBy } : undefined;
                })
                .filter((m: ModelOption | undefined): m is ModelOption => !!m);
            const seen = new Set<string>();
            const unique: ModelOption[] = [];
            for (const m of models) {
                if (!seen.has(m.id)) { seen.add(m.id); unique.push(m); }
            }
            unique.sort((a, b) => a.id.localeCompare(b.id));
            this.deepseekModels = unique;
            if (!this.config.model && unique.length > 0) {
                this.config.model = unique[0].id;
            }
            this.logger.info('Deepseek models list', { models: unique });
            if (!silent) { this.toast.success(`Loaded ${unique.length} Deepseek models`); }
            this.logger.info('Deepseek models refreshed', { count: unique.length, silent });
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            if (!silent) {
                this.toast.error(`Failed to refresh models: ${message.substring(0, 200)}`);
            }
            this.modelsLoadError = message.substring(0, 300);
            this.logger.error('Deepseek models refresh failed', { error: message });
        } finally {
            this.deepseekModelsLoading = false;
        }
    }

    async testConnection(): Promise<void> {
        const apiKey = this.config?.apiKey;
        const baseURL = (this.config?.baseURL || 'https://api.deepseek.com').replace(/\/+$/, '');
        if (!apiKey) {
            this.toast.error(this.t?.providers?.apiKey + ': ' + this.t?.providers?.testError);
            this.connectionTestResult = { ok: false, message: 'API key is required' };
            return;
        }
        // Mirror the monolith's default endpoint selection: anthropic-compatible paths
        // use `/v1/messages`; everything else uses OpenAI-compatible chat completions.
        const isAnthropic = baseURL.includes('/anthropic');
        const endpoint = isAnthropic
            ? `${baseURL}/v1/messages`
            : (baseURL.endsWith('/v1') ? `${baseURL}/chat/completions` : `${baseURL}/v1/chat/completions`);
        const headers: Record<string, string> = isAnthropic
            ? { 'Content-Type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' }
            : { 'Content-Type': 'application/json', 'Authorization': `Bearer ${apiKey}` };
        const body = isAnthropic
            ? { model: this.config?.model || 'claude-3-sonnet-20240229', max_tokens: 10, messages: [{ role: 'user', content: 'Hi' }] }
            : { model: this.config?.model || 'gpt-3.5-turbo', max_tokens: 1, messages: [{ role: 'user', content: 'Hi' }] };
        await this.runCloudTestConnection({
            displayName: 'Deepseek',
            endpoint,
            method: 'POST',
            headers,
            body,
        });
    }
}
