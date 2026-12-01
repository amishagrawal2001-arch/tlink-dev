import { Component, ViewEncapsulation, OnInit } from '@angular/core';
import { BaseProviderConfig } from '../../shared/base-provider-config';
import { describeUpstreamError, ModelOption } from '../../shared/provider-shared.types';

/**
 * OpenAI provider card body. Carries the `/models` refresh (with the
 * allowlist filter that hides embedding / audio / tts ids) plus the
 * API-key-blur auto-refresh and the save-side chat-only guard.
 */
@Component({
    selector: 'app-openai-config',
    templateUrl: './openai-config.component.html',
    encapsulation: ViewEncapsulation.None,
})
export class OpenaiConfigComponent extends BaseProviderConfig implements OnInit {
    openAiModels: ModelOption[] = [];
    openAiModelsLoading = false;
    modelsLoadError = '';

    private readonly allowedChatModels = new Set([
        'gpt-4o',
        'gpt-4o-mini',
        'gpt-4.1',
        'gpt-4.1-mini',
        'gpt-4-turbo',
        'gpt-3.5-turbo',
        'gpt-4',
    ]);

    ngOnInit(): void {
        if (this.config?.apiKey) {
            this.refreshOpenAiModels(true).catch(err => {
                this.logger.warn('OpenAI models preload failed', { error: err?.message || err });
            });
        }
    }

    onApiKeyBlur(): void {
        if (!this.config?.apiKey) { return; }
        this.refreshOpenAiModels(false).catch(() => { /* error already captured */ });
    }

    async refreshOpenAiModels(silent = false): Promise<void> {
        if (!this.config?.apiKey) {
            if (!silent) {
                this.toast.error('Please set OpenAI API key first');
            }
            return;
        }
        const baseURL = (this.config.baseURL || 'https://api.openai.com/v1').replace(/\/$/, '');
        this.openAiModelsLoading = true;
        this.modelsLoadError = '';
        this.logger.info('Refreshing OpenAI models...', { baseURL, silent });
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
            const models: string[] = (data?.data || [])
                .map((m: any) => m?.id as string | undefined)
                .filter((id: string | undefined): id is string => typeof id === 'string' && id.trim().length > 0);
            const unique = Array.from(new Set<string>(models)).sort();
            const filtered = unique.filter(m => this.allowedChatModels.has(m));
            this.openAiModels = filtered.map(id => ({ id }));
            if (!this.config.model && filtered.length > 0) {
                this.config.model = filtered[0];
            }
            this.logger.info('OpenAI models list', { models: unique, filtered });
            if (!silent) {
                this.toast.success(`Loaded ${filtered.length} chat models`);
            }
            this.logger.info('OpenAI models refreshed', { count: filtered.length, silent });
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            if (!silent) {
                this.toast.error(`Failed to refresh models: ${message.substring(0, 200)}`);
            }
            this.modelsLoadError = message.substring(0, 300);
            this.logger.error('OpenAI models refresh failed', { error: message });
        } finally {
            this.openAiModelsLoading = false;
        }
    }

    async testConnection(): Promise<void> {
        const apiKey = this.config?.apiKey;
        const baseURL = (this.config?.baseURL || 'https://api.openai.com/v1').replace(/\/+$/, '');
        if (!apiKey) {
            this.toast.error(this.t?.providers?.apiKey + ': ' + this.t?.providers?.testError);
            this.connectionTestResult = { ok: false, message: 'API key is required' };
            return;
        }
        // Use `/models` as a cheap GET probe rather than consuming RPM/TPM.
        await this.runCloudTestConnection({
            displayName: 'OpenAI',
            endpoint: `${baseURL}/models`,
            method: 'GET',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${apiKey}`,
            },
            body: null,
        });
    }
}
