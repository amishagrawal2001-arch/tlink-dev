import { Component, ViewEncapsulation } from '@angular/core';
import { BaseProviderConfig } from '../../shared/base-provider-config';

/**
 * Generic OpenAI-API-compatible provider card body (DeepSeek, OneAPI,
 * self-hosted gateways, etc). Config lives under the `openai-compatible`
 * key. The `disableStreaming` checkbox is specific to this provider.
 */
@Component({
    selector: 'app-openai-compatible-config',
    templateUrl: './openai-compatible-config.component.html',
    encapsulation: ViewEncapsulation.None,
})
export class OpenaiCompatibleConfigComponent extends BaseProviderConfig {
    async testConnection(): Promise<void> {
        const apiKey = this.config?.apiKey;
        const baseURL = (this.config?.baseURL || '').replace(/\/+$/, '');
        if (!apiKey) {
            this.toast.error(this.t?.providers?.apiKey + ': ' + this.t?.providers?.testError);
            this.connectionTestResult = { ok: false, message: 'API key is required' };
            return;
        }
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
            displayName: 'OpenAI Compatible',
            endpoint,
            method: 'POST',
            headers,
            body,
        });
    }
}
