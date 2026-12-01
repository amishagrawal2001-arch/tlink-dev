import { Component, ViewEncapsulation } from '@angular/core';
import { BaseProviderConfig } from '../../shared/base-provider-config';

/**
 * Ollama Cloud (hosted) provider card body. Uses a GET probe against
 * `/api/tags`, matching the monolith's cloud-test specialisation.
 */
@Component({
    selector: 'app-ollama-cloud-config',
    templateUrl: './ollama-cloud-config.component.html',
    encapsulation: ViewEncapsulation.None,
})
export class OllamaCloudConfigComponent extends BaseProviderConfig {
    async testConnection(): Promise<void> {
        const apiKey = this.config?.apiKey;
        const baseURL = (this.config?.baseURL || 'https://ollama.com/api').replace(/\/+$/, '');
        if (!apiKey) {
            this.toast.error(this.t?.providers?.apiKey + ': ' + this.t?.providers?.testError);
            this.connectionTestResult = { ok: false, message: 'API key is required' };
            return;
        }
        const endpoint = baseURL.endsWith('/api')
            ? `${baseURL}/tags`
            : `${baseURL}/api/tags`;
        await this.runCloudTestConnection({
            displayName: 'Ollama Cloud',
            endpoint,
            method: 'GET',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${apiKey}`,
            },
            body: null,
        });
    }
}
