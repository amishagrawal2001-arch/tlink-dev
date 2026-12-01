import { Component, ViewEncapsulation, inject } from '@angular/core';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { BaseProviderConfig } from '../../shared/base-provider-config';
import { DocViewerComponent } from '../../../doc-viewer/doc-viewer.component';
import vllmGuideMarkdown from '../../../../../README-vllm.md';

/**
 * vLLM (local, self-hosted) provider card body. Reuses the bundled
 * README markdown for the in-app setup guide so dev and packaged
 * installs both work with no filesystem lookup. The "detect service"
 * probe follows the same localhost-probe shape as every other local
 * provider.
 */
@Component({
    selector: 'app-vllm-config',
    templateUrl: './vllm-config.component.html',
    encapsulation: ViewEncapsulation.None,
})
export class VllmConfigComponent extends BaseProviderConfig {
    private modal = inject(NgbModal);

    openVllmGuide(event?: Event): void {
        if (event) {
            event.preventDefault();
            event.stopPropagation();
        }
        const ref = this.modal.open(DocViewerComponent, { size: 'lg', scrollable: true, centered: true, backdrop: 'static' });
        ref.componentInstance.title = 'vLLM setup guide';
        ref.componentInstance.markdown = vllmGuideMarkdown;
    }

    async testConnection(): Promise<void> {
        const baseURL = (this.config?.baseURL || 'http://localhost:8000/v1').replace(/\/+$/, '');
        if (!baseURL) {
            this.toast.error(this.t?.providers?.baseURL + ': ' + this.t?.providers?.testError);
            this.connectionTestResult = { ok: false, message: 'Base URL is required' };
            return;
        }
        this.connectionTestLoading = true;
        this.connectionTestResult = undefined;
        try {
            const url = baseURL.endsWith('/models') ? baseURL : `${baseURL}/models`;
            const response = await fetch(url, { method: 'GET', signal: AbortSignal.timeout(5000) });
            if (response.ok) {
                this.toast.success(`vLLM: ${this.t?.providers?.testSuccess || 'Connected'}`);
                this.connectionTestResult = { ok: true, message: `Reached vLLM at ${baseURL}` };
            } else {
                this.toast.error(`${this.t?.providers?.testFail}: ${response.status}`);
                this.connectionTestResult = { ok: false, message: `HTTP ${response.status} from ${baseURL}` };
            }
        } catch (error) {
            const errorMessage = error instanceof Error ? error.message : (this.t?.providers?.testError || 'Connection error');
            this.toast.error(`vLLM\n\n${this.t?.providers?.testError || 'Connection error'}\n${errorMessage}`);
            this.connectionTestResult = { ok: false, message: errorMessage };
        } finally {
            this.connectionTestLoading = false;
        }
    }
}
