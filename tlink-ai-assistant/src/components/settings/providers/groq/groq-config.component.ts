import { Component, ViewEncapsulation, OnInit } from '@angular/core';
import { BaseProviderConfig } from '../../shared/base-provider-config';
import { describeUpstreamError, ModelOption } from '../../shared/provider-shared.types';

/**
 * Groq provider card body (OpenAI-compatible wire format). Groq's
 * `/models` endpoint is fetched on-demand and after API-key blur.
 */
@Component({
    selector: 'app-groq-config',
    templateUrl: './groq-config.component.html',
    encapsulation: ViewEncapsulation.None,
})
export class GroqConfigComponent extends BaseProviderConfig implements OnInit {
    groqModels: ModelOption[] = [];
    groqModelsLoading = false;
    modelsLoadError = '';

    ngOnInit(): void {
        if (this.config?.apiKey) {
            this.refreshGroqModels(true).catch(err => {
                this.logger.warn('Groq models preload failed', { error: err?.message || err });
            });
        }
    }

    onApiKeyBlur(): void {
        if (!this.config?.apiKey) { return; }
        this.refreshGroqModels(false).catch(() => { /* error already captured */ });
    }

    async refreshGroqModels(silent = false): Promise<void> {
        if (!this.config?.apiKey) {
            if (!silent) { this.toast.error('Please set Groq API key first'); }
            return;
        }
        const baseURL = (this.config.baseURL || 'https://api.groq.com/openai/v1').replace(/\/$/, '');
        this.groqModelsLoading = true;
        this.modelsLoadError = '';
        this.logger.info('Refreshing Groq models...', { baseURL, silent });
        try {
            const resp = await fetch(`${baseURL}/models`, {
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
            this.groqModels = unique;
            if (!this.config.model && unique.length > 0) {
                this.config.model = unique[0].id;
            }
            this.logger.info('Groq models list', { models: unique });
            if (!silent) { this.toast.success(`Loaded ${unique.length} Groq models`); }
            this.logger.info('Groq models refreshed', { count: unique.length, silent });
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            if (!silent) {
                this.toast.error(`Failed to refresh models: ${message.substring(0, 200)}`);
            }
            this.modelsLoadError = message.substring(0, 300);
            this.logger.error('Groq models refresh failed', { error: message });
        } finally {
            this.groqModelsLoading = false;
        }
    }

    async testConnection(): Promise<void> {
        const apiKey = this.config?.apiKey;
        const baseURL = (this.config?.baseURL || 'https://api.groq.com/openai/v1').replace(/\/+$/, '');
        if (!apiKey) {
            this.toast.error(this.t?.providers?.apiKey + ': ' + this.t?.providers?.testError);
            this.connectionTestResult = { ok: false, message: 'API key is required' };
            return;
        }
        const endpoint = baseURL.endsWith('/v1')
            ? `${baseURL}/chat/completions`
            : `${baseURL}/v1/chat/completions`;
        await this.runCloudTestConnection({
            displayName: 'Groq',
            endpoint,
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${apiKey}`,
            },
            body: {
                model: this.config?.model || 'gpt-3.5-turbo',
                max_tokens: 1,
                messages: [{ role: 'user', content: 'Hi' }],
            },
        });
    }
}
