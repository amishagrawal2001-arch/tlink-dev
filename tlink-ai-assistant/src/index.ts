/// <reference path="./types/assets.d.ts" />

import { NgModule, ModuleWithProviders } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { NgbModule } from '@ng-bootstrap/ng-bootstrap';

// Global styles
import './styles/ai-assistant.scss';

// i18n Services
import { TranslateService } from './i18n';

// Tlink modules
import TlinkCorePlugin, { AppService, ConfigService, ToolbarButtonProvider, ConfigProvider, CLIHandler } from 'tlink-core';
import TlinkTerminalPlugin from 'tlink-terminal';
import { SettingsTabProvider } from 'tlink-settings';

// Core Services
import { AiAssistantService } from './services/core/ai-assistant.service';
import { AiProviderManagerService } from './services/core/ai-provider-manager.service';
import { ConfigProviderService } from './services/core/config-provider.service';
import { LoggerService } from './services/core/logger.service';
import { RequestLogService } from './services/core/request-log.service';

// Providers
import { OpenAiProviderService } from './services/providers/openai-provider.service';
import { AnthropicProviderService } from './services/providers/anthropic-provider.service';
import { MinimaxProviderService } from './services/providers/minimax-provider.service';
import { GlmProviderService } from './services/providers/glm-provider.service';
import { OpenAiCompatibleProviderService } from './services/providers/openai-compatible.service';
import { OllamaProviderService } from './services/providers/ollama-provider.service';
import { OllamaCloudProviderService } from './services/providers/ollama-cloud-provider.service';
import { VllmProviderService } from './services/providers/vllm-provider.service';
import { GroqProviderService } from './services/providers/groq-provider.service';
import { TlinkProxyProviderService } from './services/providers/tlink-proxy.provider';
import { TlinkAgentProviderService } from './services/providers/tlink-agent.provider';
import { TabbyProviderService } from './services/providers/tabby-provider.service';

// Security Services
import { ConsentManagerService } from './services/security/consent-manager.service';

// Chat Services
import { ChatHistoryService } from './services/chat/chat-history.service';

// Terminal Services
import { TerminalManagerService } from './services/terminal/terminal-manager.service';

// Ollama Services
import { OllamaModelService } from './services/ollama/ollama-model.service';

// Context Engineering Services
import { ContextManager } from './services/context/manager';
import { Memory } from './services/context/memory';

// Core Services
import { CheckpointManager } from './services/core/checkpoint.service';
import { ToastService } from './services/core/toast.service';
import { FileStorageService } from './services/core/file-storage.service';

// Components. The chat itself is AI Chat (tlink-chatgpt); ChatSettingsComponent
// is the Chat tab of these settings.
import { ChatSettingsComponent } from './components/chat/chat-settings.component';

import { AiSettingsTabComponent } from './components/settings/ai-settings-tab.component';
import { ProviderConfigComponent } from './components/settings/provider-config.component';
import { SecuritySettingsComponent } from './components/settings/security-settings.component';
import { GeneralSettingsComponent } from './components/settings/general-settings.component';
import { ContextSettingsComponent } from './components/settings/context-settings.component';
import { DataSettingsComponent } from './components/settings/data-settings.component';
import { TabbyServerSettingsTabComponent } from './components/settings/tabby-server-settings-tab.component';
import { RemoteTabbyInstallComponent } from './components/settings/remote-tabby-install.component';

import { DocViewerComponent } from './components/doc-viewer/doc-viewer.component';

// Tlink Integration Providers (enabled for proper integration)
import { TabbyToolbarButtonProvider } from './providers/tlink/tabby-toolbar-button.provider';
import { AiSettingsTabProvider } from './providers/tlink/ai-settings-tab.provider';
import { TabbyServerSettingsTabProvider } from './providers/tlink/tabby-server-settings-tab.provider';
import { AiConfigProvider } from './providers/tlink/ai-config.provider';
import { AiAssistantCLIHandler } from './cli';

@NgModule({
    imports: [
        CommonModule,
        FormsModule,
        TlinkCorePlugin,
        TlinkTerminalPlugin,
        NgbModule
    ],
    providers: [
        // Core Services
        AiAssistantService,
        AiProviderManagerService,
        ConfigProviderService,
        LoggerService,
        RequestLogService,

        // i18n Services
        TranslateService,

        // AI Providers
        OpenAiProviderService,
        AnthropicProviderService,
        MinimaxProviderService,
        GlmProviderService,
        OpenAiCompatibleProviderService,
        OllamaProviderService,
        OllamaCloudProviderService,
        VllmProviderService,
        GroqProviderService,
        TlinkProxyProviderService,
        TlinkAgentProviderService,
        TabbyProviderService,

        // Security Services
        ConsentManagerService,

        // Chat Services
        ChatHistoryService,

        // Terminal Services
        TerminalManagerService,

        // Ollama Services
        OllamaModelService,

        // Context Engineering Services
        ContextManager,
        Memory,

        // Core Services
        CheckpointManager,

        // Toast Service
        ToastService,

        // File Storage Service
        FileStorageService,

        // Tlink Integration Providers. The chat itself is AI Chat (tlink-chatgpt),
        // which also owns the AI hotkeys; this plugin keeps the AI settings,
        // the Tabby Server page and the Tabby status dot.
        { provide: ToolbarButtonProvider, useClass: TabbyToolbarButtonProvider, multi: true },
        { provide: SettingsTabProvider, useClass: AiSettingsTabProvider, multi: true },
        { provide: SettingsTabProvider, useClass: TabbyServerSettingsTabProvider, multi: true },
        { provide: ConfigProvider, useClass: AiConfigProvider, multi: true },
        { provide: CLIHandler, useClass: AiAssistantCLIHandler, multi: true },
    ],
    declarations: [
        // Chat Components
        ChatSettingsComponent,

        // Settings Components
        AiSettingsTabComponent,
        ProviderConfigComponent,
        SecuritySettingsComponent,
        GeneralSettingsComponent,
        ContextSettingsComponent,
        DataSettingsComponent,
        TabbyServerSettingsTabComponent,
        RemoteTabbyInstallComponent,

        // Bundled-doc viewer (vLLM setup guide, etc.)
        DocViewerComponent
    ],
    entryComponents: [
        DocViewerComponent
    ]
})
export default class AiAssistantModule {
    constructor(
        private app: AppService,
        private config: ConfigService,
        private aiService: AiAssistantService
    ) {
        console.log('[AiAssistantModule] Module initialized');

        // Wait for app to be ready before initializing
        this.app.ready$.subscribe(() => {
            this.config.ready$.toPromise().then(() => {
                // Initialize AI service
                this.aiService.initialize();
            });
        });
    }

    static forRoot(): ModuleWithProviders<AiAssistantModule> {
        return {
            ngModule: AiAssistantModule,
            providers: []
        };
    }
}

export const forRoot = (): ModuleWithProviders<AiAssistantModule> => AiAssistantModule.forRoot();

declare const module: any;
if (typeof module !== 'undefined' && module.exports) {
    module.exports.forRoot = forRoot;
    module.exports.default = AiAssistantModule;
}
