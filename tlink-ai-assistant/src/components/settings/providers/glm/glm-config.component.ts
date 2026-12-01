import { Component, ViewEncapsulation } from '@angular/core';
import { BaseProviderConfig } from '../../shared/base-provider-config';

/**
 * Zhipu AI (GLM / ChatGLM) provider card body. Uses the OpenAI-shaped
 * `/chat/completions` endpoint for the test probe.
 */
@Component({
    selector: 'app-glm-config',
    templateUrl: './glm-config.component.html',
    encapsulation: ViewEncapsulation.None,
})
export class GlmConfigComponent extends BaseProviderConfig {
    async testConnection(): Promise<void> {
        const apiKey = this.config?.apiKey;
        const baseURL = (this.config?.baseURL || 'https://open.bigmodel.cn/api/paas/v4').replace(/\/+$/, '');
        if (!apiKey) {
            this.toast.error(this.t?.providers?.apiKey + ': ' + this.t?.providers?.testError);
            this.connectionTestResult = { ok: false, message: 'API key is required' };
            return;
        }
        await this.runCloudTestConnection({
            displayName: 'GLM (ChatGLM)',
            endpoint: `${baseURL}/chat/completions`,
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
