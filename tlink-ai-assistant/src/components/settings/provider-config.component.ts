import { Component, Input, Output, EventEmitter, OnInit, OnDestroy, ViewEncapsulation } from '@angular/core';
import { Subject } from 'rxjs';
import { takeUntil } from 'rxjs/operators';
import { ConfigProviderService } from '../../services/core/config-provider.service';
import { LoggerService } from '../../services/core/logger.service';
import { TranslateService } from '../../i18n';
import { ChatHistoryService } from '../../services/chat/chat-history.service';
import { UsageAggregatorService, UsageAggregate } from '../../services/core/usage-aggregator.service';
import { formatCost } from '../../utils/cost.utils';
import { AiProviderManagerService } from '../../services/core/ai-provider-manager.service';
import { ToastService } from '../../services/core/toast.service';
import { CircuitBreakerSnapshot } from '../../services/providers/circuit-breaker';

/**
 * Provider-config shell. Iterates the known providers, owns the shared
 * chrome (card header, enable toggle, usage + circuit-breaker badges,
 * online indicator for local providers) and delegates each body to a
 * per-provider child component (see `./providers/*`). The 3000+ line
 * monolith that lived here was split in feature/split-provider-config-components.
 *
 * The shell still owns:
 *  - config load / migration (legacy `tlink-agent` / `tlink-proxy` → `tlink-agentic`);
 *  - per-provider enable/disable + default-provider fallback;
 *  - per-provider lifetime-usage cache (built once, read at render time);
 *  - circuit-breaker snapshot reads for the badge UI;
 *  - local-provider online status (ping on init).
 * Everything else — API-key handling, model refresh, test-connection,
 * Tabby server / model management — lives in the child components.
 */

type CloudProviderKey =
    | 'openai'
    | 'anthropic'
    | 'minimax'
    | 'glm'
    | 'openai-compatible'
    | 'groq'
    | 'ollama-cloud'
    | 'tlink-agentic';

type LocalProviderKey = 'tabby' | 'ollama' | 'vllm';

interface ProviderTemplateStub {
    name: string;
    description: string;
    icon: string;
    defaultURL?: string;
    fields: { key: string; label: string; type: string; default?: any; required?: boolean; placeholder?: string }[];
}

@Component({
    selector: 'app-provider-config',
    templateUrl: './provider-config.component.html',
    styleUrls: ['./provider-config.component.scss'],
    encapsulation: ViewEncapsulation.None,
})
export class ProviderConfigComponent implements OnInit, OnDestroy {
    @Input() providerStatus: any = {};
    @Input() tabbyOnly = false;
    @Output() refreshStatus = new EventEmitter<void>();
    @Output() switchProvider = new EventEmitter<string>();

    Object = Object;

    configs: { [key: string]: any } = {};
    expandedProvider: string = '';
    localStatus: { [key: string]: boolean } = {};

    t: any;
    private destroy$ = new Subject<void>();
    private providerUsageCache: Map<string, UsageAggregate> = new Map();

    /**
     * Cloud provider templates — used to seed defaults, render the card
     * header icon / display name, and surface the configured status.
     * The field-level rendering is delegated to the per-provider children.
     */
    readonly cloudProviderTemplates: Record<CloudProviderKey, ProviderTemplateStub> = {
        'openai': {
            name: 'OpenAI',
            description: 'OpenAI GPT Models',
            icon: 'fa-robot',
            fields: [
                { key: 'apiKey', label: 'API Key', type: 'password', required: true },
                { key: 'baseURL', label: 'Base URL', type: 'text', default: 'https://api.openai.com/v1', required: false },
                { key: 'model', label: 'Model', type: 'text', default: 'gpt-4', required: false },
                { key: 'contextWindow', label: 'Context Window', type: 'number', default: 128000, required: false },
            ],
        },
        'anthropic': {
            name: 'Anthropic Claude',
            description: 'Anthropic Claude Models',
            icon: 'fa-comments',
            fields: [
                { key: 'apiKey', label: 'API Key', type: 'password', required: true },
                { key: 'baseURL', label: 'Base URL', type: 'text', default: 'https://api.anthropic.com', required: false },
                { key: 'model', label: 'Model', type: 'text', default: 'claude-3-sonnet-20240229', required: false },
                { key: 'contextWindow', label: 'Context Window', type: 'number', default: 200000, required: false },
            ],
        },
        'minimax': {
            name: 'Deepseek',
            description: 'Deepseek AI Models',
            icon: 'fa-brain',
            fields: [
                { key: 'apiKey', label: 'API Key', type: 'password', required: true },
                { key: 'baseURL', label: 'Base URL', type: 'text', default: 'https://api.deepseek.com', required: false },
                { key: 'model', label: 'Model', type: 'text', default: 'deepseek-chat', required: false },
                { key: 'contextWindow', label: 'Context Window', type: 'number', default: 128000, required: false },
            ],
        },
        'glm': {
            name: 'GLM (ChatGLM)',
            description: 'Zhipu AI ChatGLM Models',
            icon: 'fa-network-wired',
            fields: [
                { key: 'apiKey', label: 'API Key', type: 'password', required: true },
                { key: 'baseURL', label: 'Base URL', type: 'text', default: 'https://open.bigmodel.cn/api/paas/v4', required: false },
                { key: 'model', label: 'Model', type: 'text', default: 'glm-4', required: false },
                { key: 'contextWindow', label: 'Context Window', type: 'number', default: 128000, required: false },
            ],
        },
        'openai-compatible': {
            name: 'OpenAI Compatible',
            description: 'Third-party services supporting OpenAI API format (e.g., DeepSeek, OneAPI, etc.)',
            icon: 'fa-plug',
            fields: [
                { key: 'apiKey', label: 'API Key', type: 'password', required: true },
                { key: 'baseURL', label: 'Base URL', type: 'text', default: '', required: true },
                { key: 'model', label: 'Model', type: 'text', default: '', required: true },
                { key: 'disableStreaming', label: 'Disable Streaming', type: 'checkbox', default: false, required: false },
                { key: 'contextWindow', label: 'Context Window', type: 'number', default: 128000, required: false },
            ],
        },
        'groq': {
            name: 'Groq',
            description: 'Groq API (OpenAI-compatible endpoints)',
            icon: 'fa-microchip',
            fields: [
                { key: 'apiKey', label: 'API Key', type: 'password', required: true },
                { key: 'baseURL', label: 'Base URL', type: 'text', default: 'https://api.groq.com/openai/v1', required: false },
                { key: 'model', label: 'Model', type: 'text', default: 'llama-3.1-8b-instant', required: true },
                { key: 'contextWindow', label: 'Context Window', type: 'number', default: 8192, required: false },
            ],
        },
        'ollama-cloud': {
            name: 'Ollama Cloud',
            description: 'Ollama Cloud API (hosted models)',
            icon: 'fa-cloud',
            fields: [
                { key: 'apiKey', label: 'API Key', type: 'password', required: true },
                { key: 'baseURL', label: 'Base URL', type: 'text', default: 'https://ollama.com/api', required: true },
                { key: 'model', label: 'Model', type: 'text', default: 'gpt-oss:120b', required: true },
                { key: 'disableStreaming', label: 'Disable Streaming', type: 'checkbox', default: true, required: false },
                { key: 'contextWindow', label: 'Context Window', type: 'number', default: 128000, required: false },
            ],
        },
        'tlink-agentic': {
            name: 'Tlink Agentic',
            description: 'Tlink Agentic gateway (no API key required, supports proxy tokens)',
            icon: 'fa-cloud',
            fields: [
                { key: 'apiKey', label: 'API Key (Not needed)', type: 'password', required: false },
                { key: 'baseURL', label: 'Base URL', type: 'text', default: 'http://localhost:3052/v1', required: true },
                { key: 'model', label: 'Model', type: 'text', default: 'auto', required: false },
                { key: 'contextWindow', label: 'Context Window', type: 'number', default: 128000, required: false },
            ],
        },
    };

    readonly localProviderTemplates: Record<LocalProviderKey, ProviderTemplateStub> = {
        'tabby': {
            name: 'Tabby (Self-hosted)',
            description: 'Self-hosted AI coding assistant from TabbyML (OpenAI-compatible). Auth optional — leave API Key blank for a stock local install.',
            icon: 'fa-code',
            defaultURL: 'http://localhost:8080',
            fields: [
                { key: 'baseURL', label: 'Base URL', type: 'text', default: 'http://localhost:8080', required: true },
                { key: 'apiKey', label: 'API Key (Optional)', type: 'password', required: false },
                { key: 'model', label: 'Model', type: 'text', default: 'default', required: false },
                { key: 'contextWindow', label: 'Context Window', type: 'number', default: 16384, required: false },
            ],
        },
        'ollama': {
            name: 'Ollama (Local)',
            description: 'Locally running Ollama service, supporting Llama, Qwen and other models',
            icon: 'fa-server',
            defaultURL: 'http://localhost:11434/v1',
            fields: [
                { key: 'baseURL', label: 'Base URL', type: 'text', default: 'http://localhost:11434/v1', required: true },
                { key: 'model', label: 'Model', type: 'text', default: 'qwen2.5-coder:3b', required: false },
                { key: 'contextWindow', label: 'Context Window', type: 'number', default: 8192, required: false },
            ],
        },
        'vllm': {
            name: 'vLLM (Local)',
            description: 'Locally running vLLM service, suitable for production deployment',
            icon: 'fa-database',
            defaultURL: 'http://localhost:8000/v1',
            fields: [
                { key: 'baseURL', label: 'Base URL', type: 'text', default: 'http://localhost:8000/v1', required: true },
                { key: 'apiKey', label: 'API Key (Optional)', type: 'password', required: false },
                { key: 'model', label: 'Model', type: 'text', default: 'meta-llama/Llama-3.1-8B', required: false },
                { key: 'contextWindow', label: 'Context Window', type: 'number', default: 8192, required: false },
            ],
        },
    };

    constructor(
        private config: ConfigProviderService,
        private logger: LoggerService,
        private toast: ToastService,
        private translate: TranslateService,
        private providerManager: AiProviderManagerService,
        private chatHistory: ChatHistoryService,
        private usageAggregator: UsageAggregatorService,
    ) {
        this.t = this.translate.t;
    }

    ngOnInit(): void {
        this.translate.translation$.pipe(takeUntil(this.destroy$))
            .subscribe(translation => { this.t = translation; });

        this.rebuildProviderUsageCache();
        this.loadConfigs();
        this.checkLocalProviderStatus();
    }

    ngOnDestroy(): void {
        this.destroy$.next();
        this.destroy$.complete();
    }

    // ───────────── Config load (with legacy alias migration) ─────────────

    private loadConfigs(): void {
        const allConfigs = this.config.getAllProviderConfigs();
        const savedAgenticConfig = this.config.getProviderConfig('tlink-agentic');
        const savedAgentConfig = this.config.getProviderConfig('tlink-agent');
        const savedProxyConfig = this.config.getProviderConfig('tlink-proxy');
        let migratedAgenticConfig: any | null = null;
        if (savedAgentConfig && !savedAgenticConfig) {
            migratedAgenticConfig = {
                ...(allConfigs['tlink-agentic'] || {}),
                ...savedAgentConfig,
                name: 'tlink-agentic',
                displayName: 'Tlink Agentic',
            };
            allConfigs['tlink-agentic'] = migratedAgenticConfig;
        }
        if (savedProxyConfig && !savedAgenticConfig && !migratedAgenticConfig) {
            migratedAgenticConfig = {
                ...(allConfigs['tlink-agentic'] || {}),
                ...savedProxyConfig,
                name: 'tlink-agentic',
                displayName: 'Tlink Agentic',
            };
            allConfigs['tlink-agentic'] = migratedAgenticConfig;
        }
        if (migratedAgenticConfig) {
            this.config.setProviderConfig('tlink-agentic', migratedAgenticConfig);
        }
        if (savedAgentConfig) this.config.deleteProviderConfig('tlink-agent');
        if (savedProxyConfig) this.config.deleteProviderConfig('tlink-proxy');
        if (allConfigs['tlink-agent']) delete allConfigs['tlink-agent'];
        if (allConfigs['tlink-proxy'] && allConfigs['tlink-agentic']) delete allConfigs['tlink-proxy'];
        const defaultProvider = this.config.getDefaultProvider();
        if (defaultProvider === 'tlink-proxy' || defaultProvider === 'tlink-agent') {
            this.config.setDefaultProvider('tlink-agentic');
        }

        for (const providerName of Object.keys(this.cloudProviderTemplates)) {
            if (!allConfigs[providerName]) {
                const template = this.cloudProviderTemplates[providerName as CloudProviderKey];
                allConfigs[providerName] = {
                    name: providerName,
                    displayName: template.name,
                    enabled: false,
                    ...this.createDefaultConfig(template.fields),
                };
            }
        }
        for (const providerName of Object.keys(this.localProviderTemplates)) {
            if (!allConfigs[providerName]) {
                const template = this.localProviderTemplates[providerName as LocalProviderKey];
                allConfigs[providerName] = {
                    name: providerName,
                    displayName: template.name,
                    enabled: false,
                    ...this.createDefaultConfig(template.fields),
                };
            }
        }
        this.configs = allConfigs;
    }

    private createDefaultConfig(fields: any[]): any {
        const config: any = {};
        fields.forEach(field => {
            if (field.default !== undefined) { config[field.key] = field.default; }
        });
        return config;
    }

    // ───────────── Usage / breaker helpers (rendered in the shell) ─────────────

    private rebuildProviderUsageCache(): void {
        const all = this.chatHistory.getAllMessages();
        const byProvider: Record<string, typeof all> = {};
        for (const m of all) {
            const provider = m.metadata?.['provider'] as string | undefined;
            if (!provider) continue;
            if (!byProvider[provider]) byProvider[provider] = [];
            byProvider[provider].push(m);
        }
        this.providerUsageCache.clear();
        for (const [providerName, messages] of Object.entries(byProvider)) {
            this.providerUsageCache.set(providerName, this.usageAggregator.aggregate(messages));
        }
    }

    getProviderLifetimeUsage(providerName: string): UsageAggregate | null {
        const agg = this.providerUsageCache.get(providerName);
        if (!agg || agg.totalTokens === 0) return null;
        return agg;
    }

    formatProviderCost(providerName: string): string {
        const agg = this.providerUsageCache.get(providerName);
        if (!agg || agg.totalCost <= 0) return '';
        return formatCost(agg.totalCost);
    }

    getBreakerSnapshot(providerName: string): CircuitBreakerSnapshot | null {
        try {
            const provider = this.providerManager.getProvider(providerName);
            if (!provider || typeof (provider as any).getBreakerSnapshot !== 'function') return null;
            return (provider as any).getBreakerSnapshot();
        } catch {
            return null;
        }
    }

    isBreakerOpen(providerName: string): boolean {
        return this.getBreakerSnapshot(providerName)?.state === 'open';
    }

    getBreakerCooldownSec(providerName: string): number {
        const snap = this.getBreakerSnapshot(providerName);
        if (!snap || snap.state !== 'open') return 0;
        return Math.max(0, Math.ceil(snap.remainingCooldownMs / 1000));
    }

    resetBreaker(providerName: string): void {
        try {
            const provider = this.providerManager.getProvider(providerName);
            if (provider && typeof (provider as any).resetBreaker === 'function') {
                (provider as any).resetBreaker();
                this.toast.success(`${providerName}: circuit breaker reset`);
            }
        } catch (e) {
            this.logger.warn('Failed to reset breaker', { provider: providerName, error: e });
        }
    }

    // ───────────── Card + status helpers ─────────────

    toggleExpand(providerName: string): void {
        this.expandedProvider = this.expandedProvider === providerName ? '' : providerName;
    }

    isLocalProvider(providerName: string): boolean {
        return providerName in this.localProviderTemplates;
    }

    hasConfig(providerName: string): boolean {
        return !!this.configs[providerName];
    }

    getProviderTemplate(providerName: string): ProviderTemplateStub | undefined {
        return (this.cloudProviderTemplates as Record<string, ProviderTemplateStub>)[providerName]
            || (this.localProviderTemplates as Record<string, ProviderTemplateStub>)[providerName];
    }

    getProviderIcon(providerName: string): string {
        const template = this.getProviderTemplate(providerName);
        return template?.icon || 'fa-cog';
    }

    getLocalStatus(providerName: string): { text: string; color: string; icon: string } {
        const isOnline = this.localStatus[providerName];
        return isOnline
            ? { text: 'Online', color: '#4caf50', icon: 'fa-check-circle' }
            : { text: 'Offline', color: '#f44336', icon: 'fa-times-circle' };
    }

    toggleProviderEnabled(providerName: string): void {
        if (!this.configs[providerName]) return;
        const wasEnabled = this.configs[providerName].enabled !== false;
        this.configs[providerName].enabled = !this.configs[providerName].enabled;
        const isNowEnabled = this.configs[providerName].enabled !== false;
        this.config.setProviderConfig(providerName, this.configs[providerName]);
        this.logger.info('Provider enabled state toggled', { provider: providerName, enabled: isNowEnabled });
        if (!isNowEnabled && wasEnabled) {
            const currentDefault = this.config.getDefaultProvider();
            if (currentDefault === providerName) {
                const enabled = Object.keys(this.configs).filter(key => {
                    const config = this.configs[key];
                    return config && config.enabled !== false && key !== providerName;
                });
                if (enabled.length > 0) {
                    const newProvider = enabled[0];
                    this.config.setDefaultProvider(newProvider);
                    this.switchProvider.emit(newProvider);
                    this.logger.info('Switched to another provider after disabling current', {
                        disabled: providerName, switchedTo: newProvider,
                    });
                } else {
                    this.config.setDefaultProvider('');
                    this.switchProvider.emit('');
                    this.logger.warn('No enabled providers available after disabling', { disabled: providerName });
                }
            }
        }
    }

    /** Re-check local-provider reachability from a child request. */
    onChildRefreshStatus(): void {
        this.checkLocalProviderStatus();
        this.refreshStatus.emit();
    }

    private async checkLocalProviderStatus(): Promise<void> {
        for (const name of Object.keys(this.localProviderTemplates)) {
            try {
                const controller = new AbortController();
                const timeoutId = setTimeout(() => controller.abort(), 2000);
                const cfg = this.configs[name];
                const base = cfg?.baseURL || this.localProviderTemplates[name as LocalProviderKey]?.defaultURL;
                if (!base) { this.localStatus[name] = false; continue; }
                const trimmedBase = base.replace(/\/+$/, '');
                let url = trimmedBase;
                if (name === 'ollama') {
                    if (/\/v1(\/|$)/.test(trimmedBase) || trimmedBase.endsWith('/models')) {
                        url = trimmedBase.endsWith('/models') ? trimmedBase : `${trimmedBase}/models`;
                    } else {
                        url = `${trimmedBase}/api/tags`;
                    }
                } else if (name === 'tabby') {
                    // Tabby's /v1/health is public and lightweight; using /models 404s and
                    // left the UI permanently Offline on stock installs.
                    url = `${trimmedBase}/v1/health`;
                } else {
                    url = trimmedBase.endsWith('/models') ? trimmedBase : `${trimmedBase}/models`;
                }
                const response = await fetch(url, { signal: controller.signal });
                clearTimeout(timeoutId);
                this.localStatus[name] = response.ok;
            } catch {
                this.localStatus[name] = false;
            }
        }
    }
}
