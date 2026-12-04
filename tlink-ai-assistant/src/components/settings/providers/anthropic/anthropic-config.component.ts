import { Component, ViewEncapsulation } from '@angular/core';
import { BaseProviderConfig } from '../../shared/base-provider-config';

/**
 * Anthropic Claude provider card body. No `/models` endpoint upstream,
 * so there is no refresh button — users pick a model id by hand. Test
 * connection posts `/v1/messages` with the `x-api-key` header.
 */
@Component({
    selector: 'app-anthropic-config',
    templateUrl: './anthropic-config.component.html',
    encapsulation: ViewEncapsulation.None,
})
export class AnthropicConfigComponent extends BaseProviderConfig {
    async testConnection(): Promise<void> {
        const apiKey = this.config?.apiKey;
        const baseURL = (this.config?.baseURL || 'https://api.anthropic.com').replace(/\/+$/, '');
        if (!apiKey) {
            this.toast.error(this.t?.providers?.apiKey + ': ' + this.t?.providers?.testError);
            this.connectionTestResult = { ok: false, message: 'API key is required' };
            return;
        }
        await this.runCloudTestConnection({
            displayName: 'Anthropic Claude',
            endpoint: `${baseURL}/v1/messages`,
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'x-api-key': apiKey,
                'anthropic-version': '2023-06-01',
            },
            body: {
                model: this.config?.model || 'claude-3-sonnet-20240229',
                max_tokens: 10,
                messages: [{ role: 'user', content: 'Hi' }],
            },
        });
    }
}
