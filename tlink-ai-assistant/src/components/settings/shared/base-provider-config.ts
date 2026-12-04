import { Directive, EventEmitter, Input, Output, inject } from '@angular/core';
import { ConfigProviderService } from '../../../services/core/config-provider.service';
import { LoggerService } from '../../../services/core/logger.service';
import { ToastService } from '../../../services/core/toast.service';
import { TranslateService } from '../../../i18n';
import { AiAssistantService } from '../../../services/core/ai-assistant.service';
import { TestResult } from './provider-shared.types';

/**
 * Base for the per-provider config card bodies. Centralizes the services
 * every child needs (logger / toast / translations / config / provider
 * refresh) and the connection-test state (ef00c639). Behaviour stays
 * identical to what the monolith used to do — children just reach into
 * `this.saveConfig()` / `this.openExternal()` instead of duplicating.
 *
 * Marked `@Directive` so Angular treats the class as metadata-aware
 * (required for `@Input()` on a base class) while leaving templates /
 * selectors to the concrete subclasses.
 */
@Directive()
export abstract class BaseProviderConfig {
    @Input() providerName = '';
    @Input() config: any = {};
    @Input() t: any = {};

    @Output() switchProvider = new EventEmitter<string>();
    @Output() refreshStatus = new EventEmitter<void>();

    connectionTestLoading = false;
    connectionTestResult?: TestResult;

    protected logger = inject(LoggerService);
    protected toast = inject(ToastService);
    protected translate = inject(TranslateService);
    protected cfgService = inject(ConfigProviderService);
    protected aiService = inject(AiAssistantService);

    /**
     * Save the current config and ask the AI service to swap in the
     * fresh credentials. Mirrors the monolith's `saveConfig()` — same
     * toast, same provider-template fallback for the name.
     */
    saveConfig(displayNameFallback?: string): void {
        if (!this.config || !this.providerName) { return; }
        if (this.providerName === 'openai' && !this.isLikelyChatOpenAiModel(this.config.model)) {
            this.toast.error('Selected model is not supported for chat/completions. Please choose a chat model.');
            this.logger.warn('Blocked saving non-chat OpenAI model', { model: this.config.model });
            return;
        }
        this.cfgService.setProviderConfig(this.providerName, this.config);
        this.aiService.refreshProvider(this.providerName);
        this.logger.info('Provider config saved', { provider: this.providerName });
        const name = displayNameFallback || this.config.displayName || this.providerName;
        this.toast.success(`${name} ${this.t?.providers?.configSaved || 'Configuration saved'}`);
    }

    /**
     * Allowlist copied from the monolith — guards openai save against
     * an unsupported id making it through the dropdown.
     */
    protected isLikelyChatOpenAiModel(model: string | undefined): boolean {
        if (!model) return true;
        const m = model.toLowerCase();
        const forbiddenSubstrings = [
            'embedding',
            'tts',
            'audio',
            'moderation',
            'image',
            'dall-e',
            'realtime',
            'search',
            'transcribe',
            'whisper',
            'codex',
            'completion',
        ];
        if (forbiddenSubstrings.some(s => m.includes(s))) return false;
        if (m.startsWith('text-')) return false;
        return true;
    }

    /**
     * Open an external URL, preferring the electron shell so links open
     * in the OS browser (keeps the monolith's dual-fallback behaviour).
     */
    async openExternal(url: string, event?: Event): Promise<void> {
        if (event) {
            event.preventDefault();
            event.stopPropagation();
        }
        try {
            const win: any = window as any;
            const shell = win?.electron?.shell || win?.require?.('electron')?.shell;
            if (shell?.openExternal) {
                await shell.openExternal(url);
                return;
            }
            window.open(url, '_blank', 'noopener');
        } catch (error) {
            this.logger.error('Failed to open external link', error);
            this.toast.error('Unable to open link. Please open it manually: ' + url);
        }
    }

    /** Tiny async sleep used by the retry loops. */
    protected sleep(ms: number): Promise<void> {
        return new Promise(resolve => setTimeout(resolve, ms));
    }

    /**
     * Shared cloud-provider test-connection flow. Each child builds the
     * endpoint / headers / body the right way for its API shape, then
     * hands them here; the retry-on-429 + banner wiring is identical.
     */
    protected async runCloudTestConnection(opts: {
        displayName: string;
        endpoint: string;
        method: 'GET' | 'POST';
        headers: Record<string, string>;
        body: any;
    }): Promise<void> {
        this.connectionTestLoading = true;
        this.connectionTestResult = undefined;
        this.logger.info(`${this.t?.providers?.testConnection || 'Testing'} ${opts.displayName}...`);
        try {
            const maxAttempts = 3;
            let attempt = 0;
            let response: Response | null = null;
            let lastErrorText = '';
            while (attempt < maxAttempts) {
                attempt++;
                const fetchOptions: RequestInit = {
                    method: opts.method,
                    headers: opts.headers,
                };
                if (opts.method === 'POST') {
                    fetchOptions.body = JSON.stringify(opts.body);
                }
                response = await fetch(opts.endpoint, fetchOptions);
                if (response.status !== 429 || attempt === maxAttempts) {
                    break;
                }
                this.logger.warn('Connection test rate limited, retrying', {
                    provider: this.providerName,
                    status: response.status,
                    attempt,
                });
                lastErrorText = await response.text();
                await this.sleep(500 * attempt);
            }
            if (response && response.ok) {
                this.toast.success(this.t?.providers?.testSuccess || 'Connection successful');
                this.connectionTestResult = { ok: true, message: `Connected to ${opts.displayName}` };
                this.logger.info('Connection test successful', { provider: this.providerName });
            } else if (response) {
                const errorData = lastErrorText || (await response.text());
                const msg = `HTTP ${response.status}: ${errorData.substring(0, 200)}`;
                this.toast.error(`${this.t?.providers?.testFail || 'Connection failed'}\n\nStatus: ${response.status}\n${errorData.substring(0, 200)}`);
                this.connectionTestResult = { ok: false, message: msg };
                this.logger.error('Connection test failed', { provider: this.providerName, status: response.status });
            }
        } catch (error) {
            const errorMessage = error instanceof Error ? error.message : (this.t?.providers?.testError || 'Connection error');
            this.toast.error(`${this.t?.providers?.testFail || 'Connection failed'}\n\n${errorMessage}`);
            this.connectionTestResult = { ok: false, message: errorMessage };
            this.logger.error('Connection test error', { provider: this.providerName, error: errorMessage });
        } finally {
            this.connectionTestLoading = false;
        }
    }
}
