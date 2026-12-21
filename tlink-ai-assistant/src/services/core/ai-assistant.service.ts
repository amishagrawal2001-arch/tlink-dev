import { Injectable, Optional } from '@angular/core';
import { AiProviderManagerService } from './ai-provider-manager.service';
import { ConfigProviderService } from './config-provider.service';
import { LoggerService } from './logger.service';
import { BaseAiProvider, ProviderConfigUtils } from '../../types/provider.types';

// Import all provider services
import { OpenAiProviderService } from '../providers/openai-provider.service';
import { AnthropicProviderService } from '../providers/anthropic-provider.service';
import { MinimaxProviderService } from '../providers/minimax-provider.service';
import { GlmProviderService } from '../providers/glm-provider.service';
import { OpenAiCompatibleProviderService } from '../providers/openai-compatible.service';
import { OllamaProviderService } from '../providers/ollama-provider.service';
import { OllamaCloudProviderService } from '../providers/ollama-cloud-provider.service';
import { VllmProviderService } from '../providers/vllm-provider.service';
import { GroqProviderService } from '../providers/groq-provider.service';
import { TlinkProxyProviderService } from '../providers/tlink-proxy.provider';
import { TlinkAgentProviderService } from '../providers/tlink-agent.provider';
import { TabbyProviderService } from '../providers/tabby-provider.service';

@Injectable({ providedIn: 'root' })
export class AiAssistantService {
    // Provider mapping table
    private providerMapping: { [key: string]: BaseAiProvider } = {};

    constructor(
        private providerManager: AiProviderManagerService,
        private config: ConfigProviderService,
        private logger: LoggerService,
        // Inject all provider services
        @Optional() private openaiProvider: OpenAiProviderService,
        @Optional() private anthropicProvider: AnthropicProviderService,
        @Optional() private minimaxProvider: MinimaxProviderService,
        @Optional() private glmProvider: GlmProviderService,
        @Optional() private openaiCompatibleProvider: OpenAiCompatibleProviderService,
        @Optional() private ollamaProvider: OllamaProviderService,
        @Optional() private ollamaCloudProvider: OllamaCloudProviderService,
        @Optional() private vllmProvider: VllmProviderService,
        @Optional() private groqProvider: GroqProviderService,
        @Optional() private tlinkProxyProvider?: TlinkProxyProviderService,
        @Optional() private tlinkAgentProvider?: TlinkAgentProviderService,
        @Optional() private tabbyProvider?: TabbyProviderService
    ) {
        // Build provider mapping table
        this.buildProviderMapping();
    }

    /**
     * Build provider mapping table
     */
    private buildProviderMapping(): void {
        if (this.openaiProvider) {
            this.providerMapping['openai'] = this.openaiProvider;
        }
        if (this.anthropicProvider) {
            this.providerMapping['anthropic'] = this.anthropicProvider;
        }
        if (this.minimaxProvider) {
            this.providerMapping['minimax'] = this.minimaxProvider;
        }
        if (this.glmProvider) {
            this.providerMapping['glm'] = this.glmProvider;
        }
        if (this.openaiCompatibleProvider) {
            this.providerMapping['openai-compatible'] = this.openaiCompatibleProvider;
        }
        // Prefer dedicated instances; keep legacy alias for proxy
        if (this.tlinkProxyProvider) {
            this.providerMapping['tlink-agentic'] = this.tlinkProxyProvider;
            this.providerMapping['tlink-proxy'] = this.tlinkProxyProvider; // legacy alias
        } else if (this.openaiCompatibleProvider) {
            // Fallback: still allow openai-compatible to serve, but mapping will be removed once dedicated provider is present
            this.providerMapping['tlink-agentic'] = this.openaiCompatibleProvider;
            this.providerMapping['tlink-proxy'] = this.openaiCompatibleProvider;
        }
        if (this.tlinkAgentProvider) {
            this.providerMapping['tlink-agent'] = this.tlinkAgentProvider;
        } else if (this.openaiCompatibleProvider) {
            this.providerMapping['tlink-agent'] = this.openaiCompatibleProvider;
        }
        if (this.ollamaProvider) {
            this.providerMapping['ollama'] = this.ollamaProvider;
        }
        if (this.ollamaCloudProvider) {
            this.providerMapping['ollama-cloud'] = this.ollamaCloudProvider;
        }
        if (this.vllmProvider) {
            this.providerMapping['vllm'] = this.vllmProvider;
        }
        if (this.groqProvider) {
            this.providerMapping['groq'] = this.groqProvider;
        }
        if (this.tabbyProvider) {
            this.providerMapping['tabby'] = this.tabbyProvider;
        }
    }

    /**
     * Initialize AI assistant
     */
    initialize(): void {
        this.logger.info('Initializing AI Assistant...');

        // Check if enabled
        if (!this.config.isEnabled()) {
            this.logger.info('AI Assistant is disabled in configuration');
            return;
        }

        // Get default provider BEFORE registering (to prevent auto-selection)
        // Normalize legacy default provider id
        const defaultProviderRaw = this.config.getDefaultProvider();
        const defaultProvider = (defaultProviderRaw === 'tlink-proxy' || defaultProviderRaw === 'tlink-agent')
            ? 'tlink-agentic'
            : defaultProviderRaw;
        this.logger.info('Default provider from config', { defaultProvider });

        // Register and configure all providers (don't auto-set first provider as active)
        this.registerAllProviders();

        // Set default provider
        if (defaultProvider && this.providerManager.hasProvider(defaultProvider)) {
            const providerConfig = this.config.getProviderConfig(defaultProvider);
            // Only set as active if provider is enabled
            if (providerConfig?.enabled !== false) {
                const success = this.providerManager.setActiveProvider(defaultProvider);
                if (success) {
                    this.logger.info(`Active provider set to: ${defaultProvider}`);
                } else {
                    this.logger.warn(`Failed to set active provider to: ${defaultProvider}`);
                }
            } else {
                this.logger.warn(`Default provider ${defaultProvider} is disabled, finding alternative`);
                // Fall through to find enabled provider
            }
        }
        
        // If no valid default provider, try to set first enabled provider
        if (!this.providerManager.getActiveProvider()) {
            this.logger.info('No active provider set, finding first enabled provider...');
            const allConfigs = this.config.getAllProviderConfigs();
            for (const [name, providerConfig] of Object.entries(allConfigs)) {
                // Check if provider is enabled and has required config
                const isEnabled = providerConfig?.enabled !== false;
                const hasConfig = providerConfig?.apiKey || ['ollama', 'vllm'].includes(name);
                
                if (isEnabled && hasConfig && this.providerManager.hasProvider(name)) {
                    const success = this.providerManager.setActiveProvider(name);
                    if (success) {
                        this.config.setDefaultProvider(name);
                        this.logger.info(`Auto-selected enabled provider: ${name}`);
                        break;
                    }
                }
            }
        }

        // Log final active provider
        const finalActive = this.providerManager.getActiveProvider();
        this.logger.info('AI Assistant initialized successfully', {
            activeProvider: finalActive?.name || 'none'
        });

        // Listen to config changes and update provider configs
        this.config.onConfigChange().subscribe((change) => {
            // If provider config changed, update the provider
            if (change.key?.startsWith('providers.')) {
                const providerName = change.key.replace('providers.', '');
                const provider = this.providerMapping[providerName];
                if (provider && change.value) {
                    let filledConfig = change.value;
                    try {
                        filledConfig = ProviderConfigUtils.fillDefaults({ ...change.value, name: providerName }, providerName);
                    } catch {
                        // Fallback to raw config if provider is unknown
                    }
                    // Update provider config
                    provider.configure({
                        ...filledConfig,
                        enabled: filledConfig.enabled !== false
                    });
                    this.logger.debug('Provider config updated', { 
                        provider: providerName,
                        model: filledConfig.model 
                    });
                }
            }
        });
    }

    /**
     * Register and configure all providers
     */
    private registerAllProviders(): void {
        this.logger.info('Registering AI providers...');

        const allConfigs = this.config.getAllProviderConfigs();
        let registeredCount = 0;
        const seenProviders = new Set<string>();

        for (const [nameRaw, providerConfig] of Object.entries(allConfigs)) {
            const name = (nameRaw === 'tlink-proxy' || nameRaw === 'tlink-agent') ? 'tlink-agentic' : nameRaw;
            if (seenProviders.has(name)) {
                this.logger.debug('Skipping duplicate provider alias during registration', {
                    provider: nameRaw,
                    canonicalProvider: name
                });
                continue;
            }
            const provider = this.providerMapping[name];
            if (provider) {
                try {
                    // Configure provider (this initializes the client)
                    if (providerConfig) {
                        let filledConfig = providerConfig;
                        try {
                            filledConfig = ProviderConfigUtils.fillDefaults({ ...providerConfig, name }, name);
                        } catch {
                            // Fallback to raw config
                        }
                        provider.configure({
                            ...filledConfig,
                            enabled: filledConfig.enabled !== false
                        });
                        this.logger.info(`Provider ${name} configured`, {
                            hasApiKey: !!providerConfig.apiKey,
                            model: providerConfig.model
                        });
                    }

                    // Register to manager (don't auto-set as active - let initialize() handle it)
                    // Special handling for NexTerm Agentic: register primary id and legacy alias
                    if (name === 'tlink-agentic') {
                        this.providerManager.registerProvider(provider, false);
                        // Also register legacy alias if the internal map is available
                        const providerManagerInternal = this.providerManager as any;
                        if (providerManagerInternal?.providers) {
                            providerManagerInternal.providers.set('tlink-proxy', provider);
                            providerManagerInternal.providers.set('tlink-agent', provider);
                            this.logger.info(`Provider tlink-agentic registered with legacy alias tlink-proxy`);
                            this.logger.info(`Provider tlink-agentic registered with alias tlink-agent`);
                        }
                    } else if (name === 'tlink-proxy') {
                        // Legacy key in config; register as agentic and alias old id
                        this.providerManager.registerProvider(provider, false);
                        const providerManagerInternal = this.providerManager as any;
                        if (providerManagerInternal?.providers) {
                            providerManagerInternal.providers.set('tlink-agentic', provider);
                            providerManagerInternal.providers.set('tlink-proxy', provider);
                        }
                        this.logger.info(`Legacy provider id tlink-proxy registered; aliasing to tlink-agentic`);
                    } else {
                        this.providerManager.registerProvider(provider, false);
                    }
                    seenProviders.add(name);
                    registeredCount++;
                    this.logger.info(`Provider registered: ${name}`);
                } catch (error) {
                    this.logger.error(`Failed to register provider: ${name}`, error);
                }
            } else {
                this.logger.warn(`Provider not found in mapping: ${name}`);
            }
        }

        this.logger.info(`Total providers registered: ${registeredCount}`);
    }

    /**
     * Refresh provider configuration from config service
     */
    private refreshProviderConfig(providerName: string): void {
        const provider = this.providerMapping[providerName];
        if (provider) {
            const providerConfig = this.config.getProviderConfig(providerName);
            if (providerConfig) {
                provider.configure({
                    ...providerConfig,
                    enabled: providerConfig.enabled !== false
                });
                this.logger.debug('Provider config refreshed', { 
                    provider: providerName,
                    model: providerConfig.model 
                });
            }
        }
    }

    /**
     * Public refresh hook for settings UI to apply config changes immediately.
     */
    refreshProvider(providerName: string): void {
        this.refreshProviderConfig(providerName);
    }

    /**
     * 获取提供商状态
     */
    getProviderStatus(): any {
        const activeProvider = this.providerManager.getActiveProvider();
        const allProviders = this.providerManager.getAllProviderInfo();

        return {
            active: activeProvider?.getInfo(),
            all: allProviders,
            count: allProviders.length
        };
    }

    /**
     * 切换提供商
     */
    switchProvider(providerName: string): boolean {
        // If switching to empty, clear active provider
        if (!providerName) {
            this.providerManager.setActiveProvider('');
            this.config.setDefaultProvider('');
            this.logger.info('Provider cleared');
            return true;
        }

        // Ensure we have the latest config before switching
        this.config.reloadConfigFromStorage();
        
        // Check if provider is enabled before switching
        const providerConfig = this.config.getProviderConfig(providerName);
        const providerInstance = this.providerMapping[providerName];
        if (providerConfig?.enabled === false) {
            this.logger.warn(`Cannot switch to disabled provider: ${providerName}`);
            
            // Find another enabled provider
            const allConfigs = this.config.getAllProviderConfigs();
            const enabledProviders = Object.keys(allConfigs).filter(key => {
                const config = allConfigs[key];
                return config && config.enabled !== false && key !== providerName;
            });
            
            if (enabledProviders.length > 0) {
                const fallbackProvider = enabledProviders[0];
                this.logger.info(`Switching to enabled provider instead: ${fallbackProvider}`);
                return this.switchProvider(fallbackProvider);
            } else {
                this.logger.error('No enabled providers available');
                return false;
            }
        }
        
        // Guard: Groq requires an API key before we allow switching
        if (providerName === 'groq' || providerName === 'ollama-cloud') {
            const apiKey = (providerConfig as any)?.apiKey
                || providerInstance?.getConfig?.()?.apiKey;
            if (!apiKey || String(apiKey).trim() === '') {
                this.logger.error(`Cannot switch to ${providerName}: API key is missing`);
                return false;
            }
        }

        // Log available providers for debugging
        const allProviderNames = this.providerManager.getAllProviders().map(p => p.name);
        this.logger.debug('Available providers in manager', { providers: allProviderNames, attempting: providerName });
        
        const success = this.providerManager.setActiveProvider(providerName);
        if (success) {
            this.config.setDefaultProvider(providerName);
            this.logger.info('Provider switched successfully', { provider: providerName });
        } else {
            this.logger.error('Failed to switch provider', { 
                provider: providerName,
                availableProviders: allProviderNames,
                providerConfig: providerConfig?.name || 'none'
            });
        }
        return success;
    }

    /**
     * 获取下一个提供商
     */
    switchToNextProvider(): boolean {
        return this.providerManager.switchToNextProvider();
    }

    /**
     * 获取上一个提供商
     */
    switchToPreviousProvider(): boolean {
        return this.providerManager.switchToPreviousProvider();
    }

    /**
     * 健康检查
     */
    async healthCheck(): Promise<{ provider: string; status: string; latency?: number }[]> {
        this.logger.info('Performing health check on all providers');
        return this.providerManager.checkAllProvidersHealth();
    }

    /**
     * 验证配置
     */
    async validateConfig(): Promise<{ name: string; valid: boolean; errors: string[] }[]> {
        this.logger.info('Validating all provider configurations');
        return this.providerManager.validateAllProviders();
    }
}
