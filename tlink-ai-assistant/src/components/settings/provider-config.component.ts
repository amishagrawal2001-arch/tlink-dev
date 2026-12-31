import { Component, Input, Output, EventEmitter, NgZone, OnInit, OnDestroy, ViewEncapsulation } from '@angular/core';
import { Subject } from 'rxjs';
import { takeUntil } from 'rxjs/operators';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { AppService, ConfigService as CoreConfigService, isEncryptedSecret, PlatformService } from 'tlink-core';
import { ConfigProviderService } from '../../services/core/config-provider.service';
import { LoggerService } from '../../services/core/logger.service';
import { ToastService } from '../../services/core/toast.service';
import { TranslateService } from '../../i18n';
import { AiAssistantService } from '../../services/core/ai-assistant.service';
import { AiProviderManagerService } from '../../services/core/ai-provider-manager.service';
import { ChatHistoryService } from '../../services/chat/chat-history.service';
import { UsageAggregatorService, UsageAggregate } from '../../services/core/usage-aggregator.service';
import { formatCost, getProviderPricing, ModelPricing, calculateCost } from '../../utils/cost.utils';
import { OllamaModelService, OllamaModel, ModelPullProgress } from '../../services/ollama/ollama-model.service';
import { CircuitBreakerSnapshot } from '../../services/providers/circuit-breaker';
import { DocViewerComponent } from '../doc-viewer/doc-viewer.component';
import { describeTabbyHealth, displayModelName, identifyTabby, isTabbyUp, probeTabbyHealth, TabbyHealth, tabbyRootUrl } from '../../utils/tabby-health.utils';
import { TabbyStatus, TabbyStatusService } from '../../services/core/tabby-status.service';
import {
    createTabbyAccount,
    createTabbyPost,
    getTabbyAccount,
    getTabbyServerInfo,
    getTabbySeats,
    inviteToTabby,
    parseTabbyInvitation,
    replaceTabbyToken,
    signInToTabby,
    TabbyAuthError,
    TabbyInvitation,
    TabbySeats,
    withTabbyTokenInChatProfiles,
} from '../../utils/tabby-auth.utils';
import { openSelfHostedAiSettings } from '../../providers/tlink/tabby-toolbar-button.provider';
// Bundled vLLM setup guide — webpack `asset/source` rule imports it as a
// raw string. Shipping the text inside the plugin bundle means the in-app
// viewer works in both dev and packaged installs with no filesystem lookup.
import vllmGuideMarkdown from '../../../README-vllm.md';
import {
    dockerDesktopInstallCommand,
    dockerDesktopStartCommand,
    dockerFailureHint,
    dockerInfoProbeCommand,
    HOMEBREW_TABBY_SERVICE_MARKER,
    isDockerCliMissing,
    isMacBrewServiceStartFailure,
    isWindowsTabbyMissing,
    TABBY_DOCKER_MARKER,
    tabbyDockerRunCommand,
    tabbyDownloadCommand,
    TabbyInstallSystem,
    tabbyInstallSystemFor,
    tabbyLinuxInstallCommand,
    tabbyLinuxStartCommand,
    tabbyMacStartCommand,
    tabbyRestartCommand,
    TabbyServeOptions,
    tabbyStartCommand,
    tabbyStopCommand,
    tabbyWindowsInstallCommand,
    tabbyWindowsInstallScript,
    tailOutput,
} from '../../utils/tabby-commands.utils';
import { withToolPaths } from '../../utils/shell-env.utils';
import { settleTabbyFolder, tabbyDataFolder, tabbyDataFolderLabel } from '../../utils/tlink-ai-folder.utils';
import {
    isTabbyModelPath,
    isValidTabbyModelId,
    TabbyModelFileState,
    tabbyModelFileState,
    normalizeTabbyChatServerEndpoint,
    parseTabbyChatServer,
    parseTabbyModelConfigToml,
    removeTabbyModelSections,
    renderTabbyModelSections,
    TabbyChatServer,
    tabbyChatServerProblem,
    TabbyModelConfigSelection,
    TabbyModelKind,
    tabbyModelKind,
} from '../../utils/tabby-model-config.utils';
import {
    TABBY_MODEL_CATALOG,
    TABBY_ROLE_NOTES,
    TabbyComputer,
    TabbyModelRoles,
    formatGb,
    recommendedTabbyModel,
    sortTabbyModelsBySize,
    tabbyModelDownloadGb,
    tabbyModelFolderToRemove,
    tabbyModelOptionLabel,
    tabbyModelRemovalBlocker,
    tabbyServerMemoryGb,
} from '../../utils/tabby-model-guide.utils';

interface TabbyInstalledModel {
    id: string;
    vendor: string;
    path: string;
    fileState: TabbyModelFileState;
}

@Component({
    standalone: false,
    selector: 'app-provider-config',
    templateUrl: './provider-config.component.html',
    styleUrls: ['./provider-config.component.scss'],
    encapsulation: ViewEncapsulation.None
})
export class ProviderConfigComponent implements OnInit, OnDestroy {
    @Input() providerStatus: any = {};
    @Input() tabbyOnly = false;
    @Output() refreshStatus = new EventEmitter<void>();
    @Output() switchProvider = new EventEmitter<string>();

    // 暴露 Object 给模板使用
    Object = Object;

    selectedProvider = '';
    configs: { [key: string]: any } = {};
    expandedProvider: string = '';
    localStatus: { [key: string]: boolean } = {};
    /** Last Tabby health probe: says why a running Tabby can't be used (token). */
    tabbyHealth: TabbyHealth | null = null;
    /** Shared Tabby status (TabbyStatusService), shown on the Self-hosted AI card. */
    tabbyServerStatus: TabbyStatus | null = null;
    /**
     * "checked 10s ago". Stored and updated on a timer: computing it from
     * the clock during change detection made dev builds throw NG0100 when a
     * second passed between the check and its verification pass.
     */
    tabbyCheckedAgo = '';
    /** Inline edit of the Tabby URL on the Self-hosted AI card. */
    editingTabbyUrl = false;
    tabbyUrlDraft = '';
    /**
     * Sign-in on the Self-hosted AI card: the app gets the API token itself
     * (Tabby's GraphQL API), so nobody needs the server's web page. The form
     * shows while the server needs a token, or when asked for.
     */
    tabbySignInOpen = false;
    /** 'create' while the server has no account yet (the first one becomes its admin). */
    tabbySignInMode: 'sign-in' | 'create' = 'sign-in';
    tabbySsoOnly = false;
    tabbySignInBusy = false;
    tabbySignInError = '';
    tabbySignInName = '';
    tabbySignInEmail = '';
    tabbySignInPassword = '';
    tabbySignInConfirm = '';
    /** The form replaces the API token (New token) instead of signing in. */
    tabbyReplacingToken = false;
    /** The form creates an account with an admin's invitation instead of signing in. */
    tabbyJoining = false;
    /** The invitation code (or the pasted invite link) while joining. */
    tabbySignInCode = '';
    /** Email of the account the saved token belongs to, when the server says. */
    tabbyAccountEmail = '';
    /** Whether that account is the server's admin (it can invite people). */
    tabbyIsAdmin = false;
    private tabbyAccountKey = '';
    /** Invite someone (admins): the form, the invitation it made, and the license's seats. */
    tabbyInviteOpen = false;
    tabbyInviteEmail = '';
    tabbyInvitePassword = '';
    tabbyInviteBusy = false;
    tabbyInviteError = '';
    tabbyInvitation: TabbyInvitation | null = null;
    tabbySeats: TabbySeats | null = null;
    /** The server's own password rule (Tabby checks it when an account is created). */
    readonly tabbyPasswordRule = 'Password: 8 to 20 characters, with a lowercase letter, an uppercase letter, a digit and a symbol.';
    /** Server and status the mode above was read for (re-read when either changes). */
    private tabbyServerInfoKey = '';
    private readonly tabbyPost = createTabbyPost();
    private checkedAgoTimer?: ReturnType<typeof setInterval>;
    passwordVisibility: { [key: string]: { [fieldKey: string]: boolean } } = {};

    // First-run empty-state banner. Kept in-session only — if the
    // user dismisses it, clearing every provider later in the same
    // session won't resurrect it, but the banner reappears on a
    // fresh settings mount (Angular re-creates the component),
    // which is the behaviour the design brief asked for.
    bannerDismissed = false;

    // Ollama model management
    ollamaModels: OllamaModel[] = [];
    ollamaModelLoading = false;
    ollamaModelPulling: { [modelName: string]: boolean } = {};
    ollamaModelProgress: { [modelName: string]: ModelPullProgress } = {};
    newModelName = '';
    showModelManager = false;

    // Curated short-list of models worth suggesting for terminal + code
    // tasks on typical dev laptops. Sizes are approximate — meant to help
    // users pick without opening a browser. Intentionally short: adding
    // more degrades the signal; the free-text pull field below covers
    // anything else.
    readonly recommendedOllamaModels: { name: string; size: string; description: string }[] = [
        { name: 'qwen2.5-coder:3b',  size: '~2 GB',  description: 'Small code/terminal assistant. App default — fast, good at shell commands.' },
        { name: 'qwen2.5-coder:7b',  size: '~4.7 GB', description: 'Stronger reasoning. Still runs on 16 GB RAM machines.' },
        { name: 'llama3.1:8b',       size: '~4.7 GB', description: 'General-purpose, strong at explanation. Good second model.' },
        { name: 'mistral:7b',        size: '~4.1 GB', description: 'Balanced general model, popular baseline.' },
        { name: 'phi3.5:3.8b',       size: '~2.2 GB', description: 'Tiny but sharp at Q&A and short-form tasks.' },
    ];

    // OpenAI models cache
    openAiModels: string[] = [];
    openAiModelsLoading = false;

    // Groq models cache
    groqModels: { id: string; ownedBy?: string }[] = [];
    groqModelsLoading = false;

    // Deepseek models cache (legacy key: minimax)
    deepseekModels: { id: string; ownedBy?: string }[] = [];
    deepseekModelsLoading = false;

    // Tabby models cache
    tabbyModels: { id: string; ownedBy?: string }[] = [];
    tabbyModelsLoading = false;
    tabbyInstalledModels: TabbyInstalledModel[] = [];
    tabbyInstalledModelsLoading = false;
    tabbyModelInstallInProgress = false;
    /** Which Install button started the running model download, so only that one spins. */
    tabbyModelInstallSource: TabbyModelKind | null = null;
    /** The AI server's data folder as the page names it: ~/.tlinkAI, or ~/.tabby until it has moved. */
    tabbyFolderLabel = '~/.tlinkAI';
    /** "Both folders exist" is said once per page. */
    private tabbyFolderBothNoted = false;
    tabbyModelConfigLoading = false;
    tabbyModelConfigSaving = false;
    tabbyModelConfigPath = '';
    tabbyActiveModels: TabbyModelConfigSelection = {
        completion: 'StarCoder-1B',
        chat: 'Qwen2-1.5B-Instruct',
        embedding: 'Nomic-Embed-Text'
    };
    /** Chat from one of the server's own models, or passed on to your own model server. */
    tabbyChatSource: 'model' | 'server' = 'model';
    tabbyChatServer: TabbyChatServer = { endpoint: 'http://localhost:11434/v1', model: '' };
    /** The chat server in config.toml as last read or written: Start server then leaves out --chat-model. */
    private tabbyConfigChatServer: TabbyChatServer | undefined;
    /** The server's models, with download sizes. */
    readonly tabbyCatalogModels = TABBY_MODEL_CATALOG;
    /** What each role (Completion, Chat, Embedding) is for, shown under it. */
    readonly tabbyRoleNotes = TABBY_ROLE_NOTES;
    /** The installed model being removed (vendor/id), for its spinner. */
    tabbyRemovingModel: string | null = null;
    /** The models config.toml gives a role, as last read or written: removing one would make the server download it again. */
    private tabbySavedRoles: TabbyModelRoles | null = null;
    private tabbyComputerInfo: TabbyComputer | null = null;

    // NexTerm Agentic models cache
    proxyModels: { id: string; ownedBy?: string; provider?: string }[] = [];
    proxyModelsLoading = false;
    private lastProxyManualModel?: string;

    // Per-provider model-refresh error. Surfaces inline below the model
    // field so a failed preload isn't silent — the top complaint users
    // have hit is "I typed my key, closed the pane, and the model
    // dropdown stayed empty with no explanation." Empty / absent = no
    // error; a non-empty string renders as a validation-feedback banner.
    modelsLoadError: { [providerName: string]: string } = {};

    // Per-provider connection-test state. The persistent banner replaces
    // the disappearing toast so the user can edit the config while still
    // seeing whether the last probe succeeded or failed.
    connectionTestLoading: { [providerName: string]: boolean } = {};
    connectionTestResult: { [providerName: string]: { ok: boolean; message: string } } = {};

    // 翻译对象
    t: any;

    readonly tabbyInstallCommands = {
        brew: 'brew install tabbyml/tabby/tabby && brew services start tabby',
        brewInstallOnly: 'brew install tabbyml/tabby/tabby',
    };
    /** Install by hand: whose commands show. Starts on this computer's system; the others are for a server on another computer. */
    readonly tabbyInstallSystems: { id: TabbyInstallSystem; label: string }[] = [
        { id: 'mac', label: 'macOS' },
        { id: 'linux', label: 'Linux' },
        { id: 'windows', label: 'Windows' },
    ];
    tabbyManualSystem: TabbyInstallSystem = this.thisTabbySystem();
    /**
     * Linux: the computer has an NVIDIA graphics card: the CUDA download and
     * Docker with the GPU (Install by hand, Install via NexTerm), and Start
     * server runs on it.
     */
    tabbyManualNvidia = false;
    /** The output of the last Start/Restart: whether Docker or the Homebrew service runs the server (where its log is). */
    private lastTabbyStartOutput = '';
    tabbyInstallInProgress = false;
    tabbyInstallMethod: 'native' | 'docker' | null = null;
    tabbyStartInProgress = false;
    tabbyRestartInProgress = false;
    tabbyStopInProgress = false;
    private readonly tabbyServerCommandTimeoutMs = 45_000;
    private readonly tabbyReachabilityRequestTimeoutMs = 3_000;

    /**
     * Clean provider-brand labels used in the auto-generated profile name
     * (`<Provider> · <model>`). Deliberately shorter than the full cloud/
     * local template name — the template name says "Ollama (Local)" because
     * it has to disambiguate from "Ollama Cloud" in the provider picker,
     * but once you're inside a profile pointing at one Ollama instance,
     * "Ollama · llama3.1:8b" reads better than "Ollama (Local) · llama3.1:8b".
     */
    private readonly PROVIDER_PRETTY_NAMES: { [key: string]: string } = {
        'openai': 'OpenAI',
        'anthropic': 'Anthropic',
        'minimax': 'Deepseek',
        'glm': 'GLM',
        'openai-compatible': 'OpenAI Compatible',
        'groq': 'Groq',
        'ollama': 'Ollama',
        'ollama-cloud': 'Ollama Cloud',
        'vllm': 'vLLM',
        'tabby': 'Self-hosted AI',
        'tlink-agentic': 'NexTerm Agentic',
        'tlink-agent': 'NexTerm Agentic',
        'tlink-proxy': 'NexTerm Agentic',
    };

    // API Key 格式校验规则
    private apiKeyPatterns: { [key: string]: RegExp } = {
        // OpenAI keys include formats like sk-xxxxx, sk-proj-xxxxx; allow hyphens and varying lengths
        'openai': /^sk-[a-zA-Z0-9-]{20,}$/,
        'anthropic': /^sk-ant-[a-zA-Z0-9-]+$/,
        'minimax': /^[a-zA-Z0-9]{32,}$/,
        'glm': /^[a-zA-Z0-9._-]+$/
    };

    private destroy$ = new Subject<void>();

    private isAgentic(name: string): boolean {
        return name === 'tlink-agentic' || name === 'tlink-proxy' || name === 'tlink-agent';
    }

    isOllamaModelKnown(name: string | undefined): boolean {
        if (!name) return false;
        return this.ollamaModels.some(model => model.name === name);
    }

    private getAgenticConfig() {
        return this.configs['tlink-agentic'] || this.configs['tlink-agent'] || this.configs['tlink-proxy'];
    }

    private getAgenticKey(): 'tlink-agentic' | 'tlink-proxy' | 'tlink-agent' | undefined {
        if (this.configs['tlink-agentic']) return 'tlink-agentic';
        if (this.configs['tlink-agent']) return 'tlink-agent';
        if (this.configs['tlink-proxy']) return 'tlink-proxy';
        return undefined;
    }

    // 云端提供商模板
    cloudProviderTemplates = {
        'openai': {
            name: 'OpenAI',
            description: 'OpenAI GPT Models',
            icon: 'fa-robot',
            fields: [
                { key: 'apiKey', label: 'API Key', type: 'password', required: true, placeholder: 'sk-proj-... or sk-...' },
                { key: 'baseURL', label: 'Base URL', type: 'text', default: 'https://api.openai.com/v1', required: false, placeholder: 'https://api.openai.com/v1' },
                { key: 'model', label: 'Model', type: 'text', default: 'gpt-4', required: false, placeholder: 'gpt-4o, gpt-4o-mini' },
                { key: 'contextWindow', label: 'Context Window', type: 'number', default: 128000, required: false, placeholder: 'GPT-4: 128000, GPT-3.5: 16385' }
            ]
        },
        'anthropic': {
            name: 'Anthropic Claude',
            description: 'Anthropic Claude Models',
            icon: 'fa-comments',
            fields: [
                { key: 'apiKey', label: 'API Key', type: 'password', required: true, placeholder: 'sk-ant-api03-...' },
                { key: 'baseURL', label: 'Base URL', type: 'text', default: 'https://api.anthropic.com', required: false, placeholder: 'https://api.anthropic.com' },
                { key: 'model', label: 'Model', type: 'text', default: 'claude-opus-5-5', required: false, placeholder: 'claude-opus-5-5, claude-sonnet-5-5, claude-haiku-5-5' },
                { key: 'contextWindow', label: 'Context Window', type: 'number', default: 200000, required: false, placeholder: '200000 (current Claude models take up to 1000000)' }
            ]
        },
        'minimax': {
            name: 'Deepseek',
            description: 'Deepseek AI Models',
            icon: 'fa-brain',
            fields: [
                { key: 'apiKey', label: 'API Key', type: 'password', required: true, placeholder: 'sk-...' },
                { key: 'baseURL', label: 'Base URL', type: 'text', default: 'https://api.deepseek.com', required: false, placeholder: 'https://api.deepseek.com' },
                { key: 'model', label: 'Model', type: 'text', default: 'deepseek-chat', required: false, placeholder: 'deepseek-chat, deepseek-coder' },
                { key: 'contextWindow', label: 'Context Window', type: 'number', default: 128000, required: false, placeholder: 'Deepseek: 128000' }
            ]
        },
        'glm': {
            name: 'GLM (ChatGLM)',
            description: 'Zhipu AI ChatGLM Models',
            icon: 'fa-network-wired',
            fields: [
                { key: 'apiKey', label: 'API Key', type: 'password', required: true, placeholder: '<id>.<secret>' },
                { key: 'baseURL', label: 'Base URL', type: 'text', default: 'https://open.bigmodel.cn/api/paas/v4', required: false, placeholder: 'https://open.bigmodel.cn/api/paas/v4' },
                { key: 'model', label: 'Model', type: 'text', default: 'glm-4', required: false, placeholder: 'glm-4, glm-4-air, glm-4-flash' },
                { key: 'contextWindow', label: 'Context Window', type: 'number', default: 128000, required: false, placeholder: 'GLM-4: 128000' }
            ]
        },
        'openai-compatible': {
            name: 'OpenAI Compatible',
            description: 'Third-party services supporting OpenAI API format (e.g., DeepSeek, OneAPI, etc.)',
            icon: 'fa-plug',
            fields: [
                { key: 'apiKey', label: 'API Key', type: 'password', required: true, placeholder: 'sk-... or custom' },
                { key: 'baseURL', label: 'Base URL', type: 'text', default: '', required: true, placeholder: 'https://api.example.com/v1' },
                { key: 'model', label: 'Model', type: 'text', default: '', required: true, placeholder: 'provider-specific model id' },
                { key: 'disableStreaming', label: 'Disable Streaming', type: 'checkbox', default: false, required: false, placeholder: 'Check this if the service does not support streaming responses' },
                { key: 'contextWindow', label: 'Context Window', type: 'number', default: 128000, required: false, placeholder: 'Set according to model' }
            ]
        },
        'groq': {
            name: 'Groq',
            description: 'Groq API (OpenAI-compatible endpoints)',
            icon: 'fa-microchip',
            fields: [
                { key: 'apiKey', label: 'API Key', type: 'password', required: true, placeholder: 'gsk_...' },
                { key: 'baseURL', label: 'Base URL', type: 'text', default: 'https://api.groq.com/openai/v1', required: false, placeholder: 'https://api.groq.com/openai/v1' },
                { key: 'model', label: 'Model', type: 'text', default: 'llama-3.1-8b-instant', required: true, placeholder: 'e.g. llama-3.1-8b-instant, llama-3.3-70b-versatile' },
                { key: 'contextWindow', label: 'Context Window', type: 'number', default: 8192, required: false, placeholder: 'Set according to model' }
            ]
        },
        'ollama-cloud': {
            name: 'Ollama Cloud',
            description: 'Ollama Cloud API (hosted models)',
            icon: 'fa-cloud',
            fields: [
                { key: 'apiKey', label: 'API Key', type: 'password', required: true, placeholder: '<key from ollama.com/settings/keys>' },
                { key: 'baseURL', label: 'Base URL', type: 'text', default: 'https://ollama.com/api', required: true, placeholder: 'https://ollama.com/api' },
                { key: 'model', label: 'Model', type: 'text', default: 'gpt-oss:120b', required: true, placeholder: 'e.g. gpt-oss:120b, gpt-oss:20b' },
                { key: 'disableStreaming', label: 'Disable Streaming', type: 'checkbox', default: true, required: false, placeholder: 'Recommended for Ollama Cloud' },
                { key: 'contextWindow', label: 'Context Window', type: 'number', default: 128000, required: false, placeholder: 'Set according to model' }
            ]
        },
        'tlink-agentic': {
            name: 'NexTerm Agentic',
            description: 'NexTerm Agentic gateway (no API key required, supports proxy tokens)',
            icon: 'fa-cloud',
            fields: [
                { key: 'apiKey', label: 'API Key (Not needed)', type: 'password', required: false, placeholder: 'Only if your gateway asks for a proxy token' },
                { key: 'baseURL', label: 'Base URL', type: 'text', default: 'http://localhost:3052/v1', required: true, placeholder: 'http://localhost:3052/v1' },
                { key: 'model', label: 'Model', type: 'text', default: 'auto', required: false, placeholder: 'auto' },
                { key: 'contextWindow', label: 'Context Window', type: 'number', default: 128000, required: false, placeholder: 'Default: 128000' }
            ]
        },
    };

    // 本地提供商模板（不需要 API Key）
    localProviderTemplates = {
        'tabby': {
            name: 'Self-hosted AI',
            description: 'Your own AI server, on this computer or a server you run (OpenAI-compatible). Once the server has an account, every request needs its API token: sign in under Settings → Self-hosted AI and it is filled in here.',
            icon: 'fa-code',
            defaultURL: 'http://localhost:8080',
            fields: [
                { key: 'baseURL', label: 'Base URL', type: 'text', default: 'http://localhost:8080', required: true, placeholder: 'http://localhost:8080' },
                { key: 'apiKey', label: 'API Token', type: 'password', required: false, placeholder: 'Filled in when you sign in under Settings → Self-hosted AI' },
                { key: 'model', label: 'Model', type: 'text', default: 'default', required: false, placeholder: 'default (or specific model name, e.g. Qwen2-1.5B-Instruct)' },
                { key: 'contextWindow', label: 'Context Window', type: 'number', default: 16384, required: false, placeholder: 'Default: 16384' }
            ]
        },
        'ollama': {
            name: 'Ollama (Local)',
            description: 'Locally running Ollama service, supporting Llama, Qwen and other models',
            icon: 'fa-server',
            defaultURL: 'http://localhost:11434/v1',
            fields: [
                { key: 'baseURL', label: 'Base URL', type: 'text', default: 'http://localhost:11434/v1', required: true, placeholder: 'http://localhost:11434/v1' },
                { key: 'model', label: 'Model', type: 'text', default: 'qwen2.5-coder:3b', required: false, placeholder: 'e.g. qwen2.5-coder:3b, llama3.1:8b, mistral:7b' },
                { key: 'contextWindow', label: 'Context Window', type: 'number', default: 8192, required: false, placeholder: 'Qwen2.5-coder: 8192' }
            ]
        },
        'vllm': {
            name: 'vLLM (Local)',
            description: 'Locally running vLLM service, suitable for production deployment',
            icon: 'fa-database',
            defaultURL: 'http://localhost:8000/v1',
            fields: [
                { key: 'baseURL', label: 'Base URL', type: 'text', default: 'http://localhost:8000/v1', required: true, placeholder: 'http://localhost:8000/v1' },
                { key: 'apiKey', label: 'API Key (Optional)', type: 'password', required: false, placeholder: '<optional auth token>' },
                { key: 'model', label: 'Model', type: 'text', default: 'meta-llama/Llama-3.1-8B', required: false, placeholder: 'HuggingFace model path' },
                { key: 'contextWindow', label: 'Context Window', type: 'number', default: 8192, required: false, placeholder: 'Set according to actual model configuration' }
            ]
        }
    };

    // One-click presets that prefill a full provider config. The flat
    // list keeps the picker readable; the ordering mirrors the common
    // on-ramp (free → paid → local). `baseURL: undefined` means "use
    // whatever the provider template defaults to", so changes to the
    // template flow through without a preset edit. Claude presets use
    // 200000 for the context window like the Anthropic template: the
    // models take more, but every extra token of history is billed.
    readonly quickStartPresets: ReadonlyArray<{
        id: string;
        label: string;
        provider: string;
        model: string;
        baseURL?: string;
        contextWindow?: number;
        note: string;
        needsApiKey: boolean;
    }> = [
        { id: 'groq-70b',        label: 'Groq — Llama 3.3 70B',               provider: 'groq',      model: 'llama-3.3-70b-versatile', contextWindow: 8192,   note: 'free tier',               needsApiKey: true  },
        { id: 'groq-8b',         label: 'Groq — Llama 3.1 8B',                provider: 'groq',      model: 'llama-3.1-8b-instant',    contextWindow: 8192,   note: 'free tier, fastest',      needsApiKey: true  },
        { id: 'claude-opus',     label: 'Anthropic Claude Opus 5.5',          provider: 'anthropic', model: 'claude-opus-5-5',         contextWindow: 200000, note: 'most capable Claude',     needsApiKey: true  },
        { id: 'claude-sonnet',   label: 'Anthropic Claude Sonnet 5.5',        provider: 'anthropic', model: 'claude-sonnet-5-5',       contextWindow: 200000, note: 'half the price of Opus',  needsApiKey: true  },
        { id: 'claude-haiku',    label: 'Anthropic Claude Haiku 5.5',         provider: 'anthropic', model: 'claude-haiku-5-5',        contextWindow: 200000, note: 'cheapest Claude',         needsApiKey: true  },
        { id: 'openai-4o',       label: 'OpenAI GPT-4o',                      provider: 'openai',    model: 'gpt-4o',                  contextWindow: 128000, note: 'general purpose',         needsApiKey: true  },
        { id: 'openai-4o-mini',  label: 'OpenAI GPT-4o mini',                 provider: 'openai',    model: 'gpt-4o-mini',             contextWindow: 128000, note: 'cheapest OpenAI chat',    needsApiKey: true  },
        { id: 'deepseek-chat',   label: 'Deepseek Chat',                      provider: 'minimax',   model: 'deepseek-chat',           contextWindow: 128000, note: 'low cost',                needsApiKey: true  },
        { id: 'ollama-coder-3b', label: 'Local Ollama (qwen2.5-coder:3b)',    provider: 'ollama',    model: 'qwen2.5-coder:3b',        contextWindow: 32768,  note: 'free, runs on this computer', needsApiKey: false },
        { id: 'ollama-llama-8b', label: 'Local Ollama (llama3.1:8b)',         provider: 'ollama',    model: 'llama3.1:8b',             contextWindow: 32768,  note: 'free, stronger reasoning',    needsApiKey: false },
        { id: 'vllm-local',      label: 'Local vLLM',                         provider: 'vllm',      model: '',                        note: 'self-hosted (fill in the model)',                   needsApiKey: false },
    ];

    // Bound to the preset dropdown in the template. We clear it right
    // after applyPreset() so the dropdown falls back to the placeholder
    // option, and re-picking the same preset still fires (change).
    selectedPreset: string = '';

    constructor(
        private config: ConfigProviderService,
        private logger: LoggerService,
        private toast: ToastService,
        private translate: TranslateService,
        private ollamaModelService: OllamaModelService,
        private aiService: AiAssistantService,
        private modal: NgbModal,
        private providerManager: AiProviderManagerService,
        private chatHistory: ChatHistoryService,
        private usageAggregator: UsageAggregatorService,
        private tabbyStatus: TabbyStatusService,
        private zone: NgZone,
        private app: AppService,
        private coreConfig: CoreConfigService,
        private platform: PlatformService,
    ) {
        this.t = this.translate.t;
    }

    /**
     * Per-provider lifetime usage cache. Built once per ngOnInit by
     * walking the entire chat history; pricing is computed via the
     * usage aggregator's per-message provider+model stamping. Reading
     * a provider's value during render is O(1) — the work happens
     * upfront, not per CD pass.
     */
    private providerUsageCache: Map<string, UsageAggregate> = new Map();

    /**
     * Build the lifetime-usage cache from the saved chat sessions.
     * Called from ngOnInit. Cheap (~1ms even for hundreds of
     * sessions) because all messages are already in memory.
     */
    private rebuildProviderUsageCache(): void {
        const all = this.chatHistory.getAllMessages();
        // Group messages by provider name, then aggregate each bucket.
        const byProvider: Record<string, typeof all> = {};
        for (const m of all) {
            const provider = m.metadata?.['provider'] as string | undefined;
            if (!provider) {continue;}
            if (!byProvider[provider]) {byProvider[provider] = [];}
            byProvider[provider].push(m);
        }
        this.providerUsageCache.clear();
        for (const [providerName, messages] of Object.entries(byProvider)) {
            this.providerUsageCache.set(providerName, this.usageAggregator.aggregate(messages));
        }
    }

    /**
     * Lifetime usage for a single provider. Returns null when there's
     * no recorded usage so the template can `*ngIf` the footer out
     * entirely (avoids a misleading "0 tokens · $0.00" badge).
     */
    getProviderLifetimeUsage(providerName: string): UsageAggregate | null {
        const agg = this.providerUsageCache.get(providerName);
        if (!agg || agg.totalTokens === 0) {return null;}
        return agg;
    }

    /** Pretty-format the lifetime cost string ("$1.23") for the
     *  template. Empty when zero (self-hosted providers). */
    formatProviderCost(providerName: string): string {
        const agg = this.providerUsageCache.get(providerName);
        if (!agg || agg.totalCost <= 0) {return '';}
        return formatCost(agg.totalCost);
    }

    /**
     * Read the per-provider circuit-breaker snapshot for UI badges.
     * Returns null for providers that aren't registered yet (the manager
     * only knows about providers wired through `registerProvider`).
     */
    getBreakerSnapshot(providerName: string): CircuitBreakerSnapshot | null {
        try {
            const provider = this.providerManager.getProvider(providerName);
            if (!provider || typeof (provider as any).getBreakerSnapshot !== 'function') {
                return null;
            }
            return (provider as any).getBreakerSnapshot();
        } catch {
            return null;
        }
    }

    /** True when a provider's breaker is OPEN — caller renders the badge. */
    isBreakerOpen(providerName: string): boolean {
        return this.getBreakerSnapshot(providerName)?.state === 'open';
    }

    /**
     * Approximate cooldown remaining in seconds. Cached fields would
     * require a 1Hz ticker; the snapshot read is cheap so we just
     * refresh on every render. Floors to the nearest second so the
     * badge text doesn't flicker every CD pass.
     */
    getBreakerCooldownSec(providerName: string): number {
        const snap = this.getBreakerSnapshot(providerName);
        if (!snap || snap.state !== 'open') {return 0;}
        return Math.max(0, Math.ceil(snap.remainingCooldownMs / 1000));
    }

    /**
     * Cost preview under the Model field. One of:
     *   - 'priced'       — the selected model has a real DEFAULT_PRICING entry
     *                      (rates + example + pricing link)
     *   - 'local'        — self-hosted provider; chat is free
     *   - 'agentic-auto' — tlink-agentic in auto mode; the gateway picks
     *   - 'none'         — unknown model / nothing worth showing
     *
     * The template renders each kind differently; caller passes the
     * currently-typed model so the kind updates live as the user edits.
     */
    getCostPreviewKind(providerName: string, modelId: string | undefined): 'priced' | 'local' | 'agentic-auto' | 'none' {
        if (!providerName) {return 'none';}
        if (this.isSelfHostedProvider(providerName)) {return 'local';}
        if (this.isAgentic(providerName)) {
            const model = String(modelId || '').trim().toLowerCase();
            if (!model || model === 'auto') {return 'agentic-auto';}
            return 'none';
        }
        if (!modelId) {return 'none';}
        return getProviderPricing(providerName, modelId) ? 'priced' : 'none';
    }

    getProviderPricingInfo(providerName: string, modelId: string | undefined): ModelPricing | null {
        if (!providerName || !modelId) {return null;}
        return getProviderPricing(providerName, modelId);
    }

    /**
     * The example line reads "Example: 50k tokens in, 5k out ≈ $0.30".
     * 50k in / 5k out approximates a terminal-heavy turn with a short
     * reply — the kind of thing a user burns through often enough that
     * the math matters at configuration time. Whole cents above a cent;
     * two significant digits below (Haiku's example is $0.0075).
     */
    readonly costPreviewExampleInputTokens = 50_000;
    readonly costPreviewExampleOutputTokens = 5_000;

    getCostPreviewExample(pricing: ModelPricing): string {
        const { totalCost } = calculateCost(pricing.provider, pricing.model, {
            inputTokens: this.costPreviewExampleInputTokens,
            outputTokens: this.costPreviewExampleOutputTokens
        });
        return totalCost >= 0.01 ? `$${totalCost.toFixed(2)}` : `$${totalCost.toPrecision(2)}`;
    }

    formatPerMillion(rate: number): string {
        // Rates are already in dollars-per-million, so just a direct
        // 2-decimal format — no routing through formatCost, which scales
        // tiny numbers up. "$0.59 per 1M tokens" reads cleanly.
        return `$${rate.toFixed(2)}`;
    }

    private readonly providerPricingUrls: Record<string, string> = {
        'openai': 'https://openai.com/api/pricing/',
        'anthropic': 'https://www.anthropic.com/pricing',
        'groq': 'https://groq.com/pricing/',
        'minimax': 'https://api-docs.deepseek.com/quick_start/pricing',
        'glm': 'https://open.bigmodel.cn/pricing',
        'ollama-cloud': 'https://ollama.com/pricing'
    };

    getProviderPricingUrl(providerName: string): string | null {
        return this.providerPricingUrls[providerName] || null;
    }

    private isSelfHostedProvider(providerName: string): boolean {
        return providerName === 'ollama' || providerName === 'vllm' || providerName === 'tabby';
    }

    /** Manual reset hook — for the "Retry now" button next to the badge. */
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

    /**
     * Opens the vLLM setup guide in an in-app modal. Uses the markdown that
     * was bundled via webpack at build time — no filesystem access, works
     * identically in dev and packaged installs.
     */
    openVllmGuide(event?: Event): void {
        if (event) {
            event.preventDefault();
            event.stopPropagation();
        }
        // backdrop: 'static' disables the click-outside-to-dismiss behaviour —
        // users must use the explicit Close button or Escape. Prevents
        // accidental dismissal while scrolling a long setup guide.
        const ref = this.modal.open(DocViewerComponent, { size: 'lg', scrollable: true, centered: true, backdrop: 'static' });
        ref.componentInstance.title = 'vLLM setup guide';
        ref.componentInstance.markdown = vllmGuideMarkdown;
    }

    /**
     * Turn a non-2xx response from an AI-provider models endpoint into a
     * human-readable error message. Corporate proxies (Zscaler, Squid,
     * generic gateways) commonly reply with a full HTML error page even when
     * the client asked for JSON — dumping 200 chars of that HTML into a
     * toast is useless and historically broke the toast component. Instead
     * we detect the HTML payload, hint at the likely cause, and fall back to
     * a plain-text slice only when the body is genuinely short-text.
     */
    private describeUpstreamError(status: number, body: string): string {
        const trimmed = (body ?? '').trim();
        const looksHtml = trimmed.startsWith('<') || trimmed.toLowerCase().includes('<!doctype');
        const zscaler = /zscaler/i.test(trimmed);
        if (looksHtml) {
            if (zscaler) {
                return `Status ${status}: blocked by Zscaler proxy. Ask IT to allow the provider's domain, or use a different network.`;
            }
            if (status === 407) return `Status ${status}: proxy authentication required.`;
            if (status === 504 || status === 502 || status === 503) {
                return `Status ${status}: gateway / proxy timeout. The request didn't reach the provider — likely a corporate firewall.`;
            }
            return `Status ${status}: upstream returned an HTML error page (likely a proxy / firewall block).`;
        }
        return `Status ${status}: ${trimmed.substring(0, 200)}`;
    }

    ngOnInit(): void {
        // 监听语言变化
        this.translate.translation$.pipe(
            takeUntil(this.destroy$)
        ).subscribe(translation => {
            this.t = translation;
        });

        // Same status the toolbar dot shows; check now so the card is current.
        // (The token hint follows Test Connection, which uses the token as
        // typed; this follows the saved settings.)
        this.tabbyStatus.status$.pipe(takeUntil(this.destroy$)).subscribe(status => {
            this.tabbyServerStatus = status;
            this.tabbyCheckedAgo = this.describeCheckedAgo();
            if (this.tabbyOnly && status.running && `${status.root} ${status.health.state}` !== this.tabbyServerInfoKey) {
                void this.loadTabbyServerInfo(status);
            }
            if (this.tabbyOnly && status.health.state === 'ok') {
                void this.loadTabbyAccount(status.root);
            }
        });
        this.zone.runOutsideAngular(() => {
            this.checkedAgoTimer = setInterval(() => {
                const next = this.describeCheckedAgo();
                if (next !== this.tabbyCheckedAgo) {
                    this.zone.run(() => { this.tabbyCheckedAgo = next; });
                }
            }, 5000);
        });

        // The remote installer ("Use this server for Tabby") changes the Tabby
        // settings from outside this form. Follow it, so Start/Stop act on the
        // new URL and a later Save here doesn't write the old values back.
        this.config.onConfigChange().pipe(takeUntil(this.destroy$)).subscribe(change => {
            if (change.key !== 'providers.tabby' || !change.value) {
                return;
            }
            const current = this.configs['tabby'];
            if (current?.baseURL !== change.value.baseURL || current?.apiKey !== change.value.apiKey) {
                this.configs['tabby'] = { ...change.value };
                delete this.connectionTestResult['tabby'];
                this.tabbyHealth = null;
            }
        });
        void this.tabbyStatus.refresh();

        this.rebuildProviderUsageCache();
        this.loadConfigs();
        // Preload cloud model lists when keys are present
        this.preloadOpenAiModels();
        this.preloadGroqModels();
        this.preloadDeepseekModels();
        this.preloadTabbyModels();
        this.refreshInstalledTabbyModels(undefined, true);
        this.loadTabbyModelConfig(undefined, true);
        // 检测本地供应商状态
        this.checkLocalProviderStatus();
        // Load Ollama models if Ollama is configured
        this.loadOllamaModels();
    }

    async openExternal(url: string, event?: Event): Promise<void> {
        if (event) {
            event.preventDefault();
            event.stopPropagation();
        }

        try {
            const target = this.resolveExternalUrl(url);
            const win: any = window as any;
            const shell = win?.electron?.shell || win?.require?.('electron')?.shell;
            const fs = win?.require?.('fs');

            if (shell) {
                if (target.isFile && target.filePath && shell.openPath) {
                    if (fs?.existsSync && !fs.existsSync(target.filePath)) {
                        this.logger.warn('Doc path not found, falling back to openExternal', { path: target.filePath });
                    } else {
                        const result = await shell.openPath(target.filePath);
                        if (!result) {
                            return;
                        }
                        this.logger.warn('Failed to open path, falling back to openExternal', { error: result });
                    }
                }
                if (shell.openExternal) {
                    await shell.openExternal(target.url);
                    return;
                }
            }

            window.open(target.url, '_blank', 'noopener');
        } catch (error) {
            this.logger.error('Failed to open external link', error);
            this.toast.error('Unable to open link. Please open it manually: ' + url);
            try {
                const fallback = this.resolveExternalUrl(url);
                window.open(fallback.url, '_blank', 'noopener');
            } catch (fallbackError) {
                this.logger.warn('Failed to open fallback URL', fallbackError);
            }
        }
    }

    copyCommand(command: string, label: string, event?: Event): void {
        if (event) {
            event.preventDefault();
            event.stopPropagation();
        }

        const successMessage = `${label} command copied`;
        const failMessage = 'Unable to copy command automatically. Please copy it manually.';

        if (!command?.trim()) {
            this.toast.error(failMessage);
            return;
        }

        const fallbackCopy = () => {
            try {
                const textarea = document.createElement('textarea');
                textarea.value = command;
                textarea.style.position = 'fixed';
                textarea.style.opacity = '0';
                document.body.appendChild(textarea);
                textarea.focus();
                textarea.select();
                const copied = document.execCommand('copy');
                document.body.removeChild(textarea);
                if (copied) {
                    this.toast.success(successMessage);
                } else {
                    this.toast.error(failMessage);
                }
            } catch {
                this.toast.error(failMessage);
            }
        };

        try {
            if (navigator?.clipboard?.writeText) {
                navigator.clipboard.writeText(command)
                    .then(() => this.toast.success(successMessage))
                    .catch(() => fallbackCopy());
                return;
            }
        } catch {
            // no-op, fallback below
        }

        fallbackCopy();
    }

    isInstallingTabby(method: 'native' | 'docker'): boolean {
        return this.tabbyInstallInProgress && this.tabbyInstallMethod === method;
    }

    isWindowsPlatform(): boolean {
        return this.getPlatform() === 'win32';
    }

    isMacPlatform(): boolean {
        return this.getPlatform() === 'darwin';
    }

    isNativeTabbyInstallSupported(): boolean {
        return this.isWindowsPlatform() || (this.isMacPlatform() && this.isArm64Arch());
    }

    /** An Intel Mac: the AI server has no build for it (its Homebrew formula is Apple silicon only). */
    isIntelMac(): boolean {
        return this.isMacPlatform() && !this.isArm64Arch();
    }

    getTabbyPrimaryInstallLabel(): string {
        if (!this.isNativeTabbyInstallSupported()) {
            return 'Direct install unsupported on this OS';
        }
        if (this.isWindowsPlatform()) {
            return this.isInstallingTabby('native')
                ? 'Installing via NexTerm...'
                : 'Install via NexTerm (Windows package)';
        }
        return this.isInstallingTabby('native')
            ? 'Installing via NexTerm...'
            : 'Install via NexTerm (Homebrew)';
    }

    getTabbyPrimaryInstallIcon(): string {
        return this.isInstallingTabby('native')
            ? 'fa-spinner fa-spin'
            : (this.isWindowsPlatform() ? 'fa-windows' : 'fa-download');
    }

    isStartingTabby(): boolean {
        return this.tabbyStartInProgress;
    }

    isRestartingTabby(): boolean {
        return this.tabbyRestartInProgress;
    }

    isStoppingTabby(): boolean {
        return this.tabbyStopInProgress;
    }

    getTabbyBaseUrl(): string {
        const rawBase = this.configs['tabby']?.baseURL || 'http://localhost:8080';
        return String(rawBase).trim().replace(/\/+$/, '');
    }

    private getTabbyServiceBaseUrl(): string {
        const base = this.getTabbyBaseUrl();
        return base
            .replace(/\/(v1beta|v1)$/i, '')
            .replace(/\/models$/i, '');
    }

    private getPreferredTabbyCompletionModel(): string {
        const completion = String(this.tabbyActiveModels?.completion || '').trim();
        // A folder of your own: its kind is the section it was picked for, not a guess from its name.
        if (completion && (isTabbyModelPath(completion) || this.getTabbyModelKind(completion) === 'completion')) {
            return completion;
        }

        const providerModel = String(this.configs['tabby']?.model || '').trim();
        if (providerModel && providerModel.toLowerCase() !== 'default' && this.getTabbyModelKind(providerModel) === 'completion') {
            return providerModel;
        }

        return this.getDefaultTabbyModelForKind('completion');
    }

    private getPreferredTabbyChatModel(): string {
        const chat = String(this.tabbyActiveModels?.chat || '').trim();
        if (chat && (isTabbyModelPath(chat) || this.getTabbyModelKind(chat) === 'chat')) {
            return chat;
        }

        const providerModel = String(this.configs['tabby']?.model || '').trim();
        if (providerModel && providerModel.toLowerCase() !== 'default' && this.getTabbyModelKind(providerModel) === 'chat') {
            return providerModel;
        }

        return this.getDefaultTabbyModelForKind('chat');
    }

    private runTabbyStartModelPrecheck(silent = false): void {
        if (silent) {
            return;
        }

        const selectedCompletion = String(this.tabbyActiveModels?.completion || '').trim();
        const selectedChat = String(this.tabbyActiveModels?.chat || '').trim();
        const resolvedCompletion = this.getPreferredTabbyCompletionModel();
        const resolvedChat = this.getPreferredTabbyChatModel();

        const warnings: string[] = [];
        if (selectedCompletion && selectedCompletion !== resolvedCompletion) {
            warnings.push(`Completion "${selectedCompletion}" is not a completion model.`);
        }
        if (selectedChat && selectedChat !== resolvedChat && !this.tabbyConfigChatServer) {
            warnings.push(`Chat "${selectedChat}" is not a chat model.`);
        }

        if (!warnings.length) {
            return;
        }

        const message =
            `Model pre-check: ${warnings.join(' ')} ` +
            `Using completion "${resolvedCompletion}" and chat "${resolvedChat}" for startup.`;
        this.toast.warning(message, 9000);
        this.logger.warn('Tabby model pre-check adjusted startup model selection', {
            selectedCompletion,
            selectedChat,
            resolvedCompletion,
            resolvedChat
        });
    }

    async startTabbyServer(event?: Event, silent = false): Promise<boolean> {
        if (event) {
            event.preventDefault();
            event.stopPropagation();
        }

        if (!this.isLocallyManagedTabby()) {
            if (!silent) {
                this.toast.info(this.remoteTabbyNotice(), 9000);
            }
            return false;
        }

        if (this.tabbyStartInProgress) {
            if (!silent) {
                this.toast.info('Server start is already in progress.');
            }
            return false;
        }
        if (this.tabbyRestartInProgress) {
            if (!silent) {
                this.toast.info('Server restart is already in progress.');
            }
            return false;
        }
        if (this.tabbyStopInProgress) {
            if (!silent) {
                this.toast.info('Server stop is already in progress.');
            }
            return false;
        }
        if (this.tabbyInstallInProgress) {
            if (!silent) {
                this.toast.info('Server install is in progress. Start after it completes.');
            }
            return false;
        }

        // Busy from here: the reachability check below can take seconds, and a
        // second Start (or a Stop) clicked meanwhile must see it in progress.
        this.tabbyStartInProgress = true;

        // Already answering (a 401 counts): starting again would kill it or
        // race it for the port. Restart is the explicit way to relaunch.
        let alreadyRunning = false;
        try {
            alreadyRunning = await this.checkTabbyReachability(true);
        } catch {
            alreadyRunning = false;
        }
        if (alreadyRunning) {
            this.tabbyStartInProgress = false;
            const root = tabbyRootUrl(this.getTabbyServiceBaseUrl());
            // Something answers there; Tabby could only start on a free port.
            if (await identifyTabby(root, 3000) === 'other') {
                if (!silent) {
                    this.toast.error(`Another service, not the AI server, is answering at ${root}, so the AI server can't start on that port. Stop it, or change the server URL and port.`, 9000);
                }
                return false;
            }
            if (!silent) {
                this.toast.info(`The AI server is already running at ${root}. Use Restart to relaunch it.`);
            }
            return true;
        }

        this.settleTabbyDataFolder(silent);
        this.runTabbyStartModelPrecheck(silent);

        if (!silent) {
            this.toast.info('Starting the AI server...');
        }

        try {
            const command = this.getTabbyStartCommandForCurrentPlatform();
            const result = await this.executeShellCommand(command, undefined, this.tabbyServerCommandTimeoutMs);
            this.lastTabbyStartOutput = result.output;
            if (result.code !== 0) {
                const shortOutput = tailOutput(result.output);
                const detail = this.tabbyCommandFailureDetail(result.output);
                if (!silent) {
                    this.toast.error(`Failed to start the AI server.${detail}`, 9000);
                }
                this.logger.error('Tabby start command failed', {
                    code: result.code,
                    output: shortOutput
                });
                return false;
            }

            const reachable = await this.waitForTabbyReachability(20, 2000);
            if (reachable) {
                if (!silent) {
                    this.toast.success('The AI server started and is reachable.');
                    this.noteHomebrewTabbyService(result.output);
                }
                return true;
            }

            if (!silent) {
                this.toast.warning(`Server start command ran, but server is not reachable yet. ${this.tabbyNotReachableHint()}`, 9000);
            }
            return false;
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            if (!silent) {
                this.toast.error(`Unable to start the AI server: ${message}`);
            }
            this.logger.error('Failed to start Tabby server', { error: message });
            return false;
        } finally {
            this.tabbyStartInProgress = false;
            // Check every few seconds for a minute so the card and toolbar catch up.
            void this.tabbyStatus.refresh(true);
        }
    }

    async restartTabbyServer(event?: Event): Promise<boolean> {
        if (event) {
            event.preventDefault();
            event.stopPropagation();
        }

        if (!this.isLocallyManagedTabby()) {
            this.toast.info(this.remoteTabbyNotice(), 9000);
            return false;
        }

        if (this.tabbyRestartInProgress) {
            this.toast.info('Server restart is already in progress.');
            return false;
        }
        if (this.tabbyStartInProgress) {
            this.toast.info('Server start is already in progress.');
            return false;
        }
        if (this.tabbyInstallInProgress) {
            this.toast.info('Server install is in progress. Restart after it completes.');
            return false;
        }
        if (this.tabbyStopInProgress) {
            this.toast.info('Server stop is in progress. Restart after it completes.');
            return false;
        }

        this.tabbyRestartInProgress = true;
        this.toast.info('Restarting the AI server...');

        try {
            // Windows can't move ~/.tabby while the server holds its files: stop it first.
            if (this.isWindowsPlatform() && this.tabbyFolderMovePending()) {
                await this.executeShellCommand(this.getTabbyStopCommandForCurrentPlatform(), undefined, this.tabbyServerCommandTimeoutMs);
            }
            this.settleTabbyDataFolder();
            this.runTabbyStartModelPrecheck(false);
            const command = this.getTabbyRestartCommandForCurrentPlatform();
            const result = await this.executeShellCommand(command, undefined, this.tabbyServerCommandTimeoutMs);
            this.lastTabbyStartOutput = result.output;
            if (result.code !== 0) {
                const shortOutput = tailOutput(result.output);
                const detail = this.tabbyCommandFailureDetail(result.output);
                this.toast.error(`Failed to restart the AI server.${detail}`, 9000);
                this.logger.error('Tabby restart command failed', {
                    code: result.code,
                    output: shortOutput
                });
                return false;
            }

            const reachable = await this.waitForTabbyReachability(20, 2000);
            if (reachable) {
                this.toast.success('The AI server restarted and is reachable.');
                this.noteHomebrewTabbyService(result.output);
                return true;
            }

            this.toast.warning(`Server restart command ran, but server is not reachable yet. ${this.tabbyNotReachableHint()}`, 9000);
            return false;
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            this.toast.error(`Unable to restart the AI server: ${message}`);
            this.logger.error('Failed to restart Tabby server', { error: message });
            return false;
        } finally {
            this.tabbyRestartInProgress = false;
            // Check every few seconds for a minute so the card and toolbar catch up.
            void this.tabbyStatus.refresh(true);
        }
    }

    async stopTabbyServer(event?: Event): Promise<boolean> {
        if (event) {
            event.preventDefault();
            event.stopPropagation();
        }

        if (!this.isLocallyManagedTabby()) {
            this.toast.info(this.remoteTabbyNotice(), 9000);
            return false;
        }

        if (this.tabbyStopInProgress) {
            this.toast.info('Server stop is already in progress.');
            return false;
        }
        if (this.tabbyStartInProgress) {
            this.toast.info('Server start is in progress. Stop after it completes.');
            return false;
        }
        if (this.tabbyRestartInProgress) {
            this.toast.info('Server restart is in progress. Stop after it completes.');
            return false;
        }
        if (this.tabbyInstallInProgress) {
            this.toast.info('Server install is in progress. Stop after it completes.');
            return false;
        }

        this.tabbyStopInProgress = true;
        this.toast.info('Stopping the AI server...');

        try {
            const command = this.getTabbyStopCommandForCurrentPlatform();
            const result = await this.executeShellCommand(command, undefined, this.tabbyServerCommandTimeoutMs);
            if (result.code !== 0) {
                const shortOutput = tailOutput(result.output);
                const detail = shortOutput ? `\n\n${shortOutput}` : '';
                this.toast.error(`Failed to stop the AI server.${detail}`, 9000);
                this.logger.error('Tabby stop command failed', {
                    code: result.code,
                    output: shortOutput
                });
                return false;
            }

            const stopped = await this.waitForTabbyStopped(12, 1000);
            if (stopped) {
                this.toast.success('The AI server stopped.');
                this.settleTabbyDataFolder(true);
                return true;
            }

            this.toast.warning('Server stop command ran, but service still appears reachable on configured URL.', 9000);
            return false;
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            this.toast.error(`Unable to stop the AI server: ${message}`);
            this.logger.error('Failed to stop Tabby server', { error: message });
            return false;
        } finally {
            this.tabbyStopInProgress = false;
            // Check every few seconds for a minute so the card and toolbar catch up.
            void this.tabbyStatus.refresh(true);
        }
    }

    async installTabbyWithInstaller(method: 'native' | 'docker', event?: Event): Promise<void> {
        if (event) {
            event.preventDefault();
            event.stopPropagation();
        }

        if (this.tabbyInstallInProgress) {
            this.toast.info('Server installation is already running. Please wait...');
            return;
        }

        const requestedMethod = method;
        let effectiveMethod: 'native' | 'docker' = method;
        if (requestedMethod === 'docker' && this.isMacPlatform()) {
            effectiveMethod = 'native';
            this.toast.info('The AI server\'s Docker image requires NVIDIA CUDA and is not supported on macOS. Switching to Homebrew install.', 7000);
        }

        const methodLabel = this.getInstallMethodLabel(effectiveMethod);

        this.tabbyInstallInProgress = true;
        this.tabbyInstallMethod = effectiveMethod;
        this.toast.info(`Starting server install via ${methodLabel}...`, 4000);

        try {
            if (effectiveMethod === 'docker') {
                const dockerReady = await this.ensureDockerReady();
                if (!dockerReady.ready) {
                    const dockerHint = dockerReady.message || dockerFailureHint(dockerReady.output || '');
                    const fallback = 'Docker is not ready. Start Docker Desktop and retry.';
                    this.toast.error(dockerHint || fallback, 9000);
                    this.logger.warn('Docker not ready for Tabby installer', {
                        method: effectiveMethod,
                        output: tailOutput(dockerReady.output || '')
                    });
                    return;
                }

                if (dockerReady.autoInstalled) {
                    this.toast.success('Docker Desktop installed and Docker daemon is ready.');
                } else if (dockerReady.autoStarted) {
                    this.toast.success('Docker Desktop started and Docker daemon is ready.');
                }

                await this.cleanupExistingTabbyDockerContainer();
            }

            this.settleTabbyDataFolder();
            if (effectiveMethod === 'native' && this.isMacPlatform()) {
                this.writeTabbyConfigIfMissing();
            }
            const command = this.getDirectInstallCommand(effectiveMethod);

            this.logger.info('Running Tabby installer command', {
                method: effectiveMethod,
                requestedMethod,
                platform: this.getPlatform()
            });

            const result = await this.executeShellCommand(command);
            if (result.code === 0) {
                this.toast.success(`Server install command completed via ${methodLabel}.`);
                const reachable = await this.checkTabbyReachability();
                if (effectiveMethod === 'docker' && !reachable) {
                    await this.diagnoseDockerTabbyStartup();
                }
            } else {
                if (
                    effectiveMethod === 'native' &&
                    this.isMacPlatform() &&
                    isMacBrewServiceStartFailure(result.output)
                ) {
                    const recovered = await this.tryStartTabbyDirectlyOnMac();
                    if (recovered) {
                        return;
                    }
                }

                const shortOutput = tailOutput(result.output);
                const dockerHint = effectiveMethod === 'docker'
                    ? dockerFailureHint(result.output)
                    : null;
                const toastMessage = dockerHint || (
                    `Server install failed via ${methodLabel}.` +
                    (shortOutput ? `\n\n${shortOutput}` : '')
                );
                this.toast.error(toastMessage, 9000);
                this.logger.error('Tabby installer command failed', {
                    method: effectiveMethod,
                    requestedMethod,
                    code: result.code,
                    output: shortOutput
                });
            }
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            this.toast.error(`Failed to run the server installer: ${message}`);
            this.logger.error('Failed to run Tabby installer command', {
                method: effectiveMethod,
                requestedMethod,
                error: message
            });
        } finally {
            this.tabbyInstallInProgress = false;
            this.tabbyInstallMethod = null;
            // The installs start the server too: the card and toolbar shouldn't say "not running" until the next slow check.
            void this.tabbyStatus.refresh(true);
        }
    }

    private getPlatform(): string {
        return String((window as any)?.process?.platform || '').toLowerCase();
    }

    private getArchitecture(): string {
        return String((window as any)?.process?.arch || '').toLowerCase();
    }

    isArm64Arch(): boolean {
        const arch = this.getArchitecture();
        return arch === 'arm64' || arch === 'aarch64';
    }

    private getInstallMethodLabel(method: 'native' | 'docker'): string {
        if (method === 'docker') {
            return 'Docker';
        }
        if (this.isWindowsPlatform()) {
            return 'Windows package';
        }
        return 'Homebrew';
    }

    private getDirectInstallCommand(method: 'native' | 'docker'): string {
        const platform = this.getPlatform();

        if (method === 'docker') {
            return this.getDockerCommandForCurrentPlatform();
        }

        if (platform === 'darwin') {
            return this.tabbyInstallCommands.brew;
        }

        if (platform === 'win32') {
            return this.getTabbyWindowsInstallCommand();
        }

        throw new Error('Direct native install is supported on macOS and Windows. Use Docker on this platform.');
    }

    /**
     * Start/Stop/Restart run Tabby on this Mac on port 8080. When the Tabby
     * URL points anywhere else (another host, or an SSH-forwarded port for a
     * remote server), they must not act: Start would launch a local Tabby.
     */
    isLocallyManagedTabby(): boolean {
        try {
            const url = new URL(this.getTabbyServiceBaseUrl());
            const port = url.port ? Number(url.port) : (url.protocol === 'https:' ? 443 : 80);
            return ['localhost', '127.0.0.1', '[::1]', '::1'].includes(url.hostname) && port === 8080;
        } catch {
            return true;
        }
    }

    /** The Tabby URL without its API path, e.g. http://localhost:18080. */
    tabbyRootUrlForDisplay(): string {
        return tabbyRootUrl(this.getTabbyServiceBaseUrl());
    }

    private remoteTabbyNotice(): string {
        return `Start, Stop and Restart manage the AI server on this computer (http://localhost:8080). Your server URL is ${tabbyRootUrl(this.getTabbyServiceBaseUrl())}; manage that server where it runs.`;
    }

    startEditTabbyUrl(): void {
        this.tabbyUrlDraft = this.getTabbyBaseUrl();
        this.editingTabbyUrl = true;
    }

    /** Save the Tabby URL from the card (the same setting as Providers → Tabby → Base URL). */
    saveTabbyUrl(): void {
        const value = this.tabbyUrlDraft.trim().replace(/\/+$/, '');
        let parsed: URL | null = null;
        try {
            parsed = new URL(value);
        } catch {
            parsed = null;
        }
        if (!parsed || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) {
            this.toast.error('Enter a full http(s) URL, for example http://localhost:18080');
            return;
        }
        const current: any = this.config.getProviderConfig('tabby') ?? this.configs['tabby'] ?? {};
        // An API token belongs to one server: never send the old one to a
        // different host (it would also show as "token rejected" there).
        let previousOrigin = '';
        try {
            previousOrigin = new URL(String(current.baseURL || 'http://localhost:8080')).origin;
        } catch {
            previousOrigin = '';
        }
        const clearToken = !!current.apiKey && previousOrigin !== parsed.origin;
        const tokenChange = clearToken ? { apiKey: '' } : {};
        this.config.setProviderConfig('tabby', { ...current, name: 'tabby', baseURL: value, ...tokenChange });
        this.configs['tabby'] = { ...(this.configs['tabby'] ?? {}), baseURL: value, ...tokenChange };
        this.editingTabbyUrl = false;
        this.aiService.refreshProvider('tabby');
        void this.tabbyStatus.refresh(true);
        this.toast.success(clearToken
            ? `Server URL set to ${value}. The API token was for the old server, so it was cleared: sign in to this server below.`
            : `Server URL set to ${value}.`);
    }

    /** Status line on the Self-hosted AI card: checking, running, locked, or stopped. */
    tabbyStatusState(): 'checking' | 'running' | 'locked' | 'stopped' {
        const status = this.tabbyServerStatus;
        if (!status?.checked) {
            return 'checking';
        }
        if (!status.running) {
            return 'stopped';
        }
        const state = status.health.state;
        return state === 'auth-required' || state === 'token-rejected' ? 'locked' : 'running';
    }

    tabbyStatusText(): string {
        const status = this.tabbyServerStatus;
        if (this.tabbyStartInProgress) { return 'Starting server…'; }
        if (this.tabbyRestartInProgress) { return 'Restarting server…'; }
        if (this.tabbyStopInProgress) { return 'Stopping server…'; }
        if (!status?.checked) {
            return 'Checking the server…';
        }
        const health = status.health;
        switch (this.tabbyStatusState()) {
            case 'locked':
                return health.state === 'token-rejected'
                    ? `Running at ${status.root}, but the API token was rejected: sign in again below.`
                    : `Running at ${status.root}; sign in below to use it.`;
            case 'running': {
                const details = [health.version, health.chatModel ? `chat model ${displayModelName(health.chatModel)}` : ''].filter(Boolean).join(', ');
                return details ? `Running at ${status.root} (${details})` : `Running at ${status.root}`;
            }
            default:
                return health.state === 'error'
                    ? `Something else answered at ${status.root} (HTTP ${health.status}); the AI server is not running there.`
                    : `Not running (nothing answers at ${status.root}).`;
        }
    }

    private describeCheckedAgo(): string {
        const at = this.tabbyServerStatus?.checkedAt;
        if (!at) { return ''; }
        const seconds = Math.max(0, Math.round((Date.now() - at) / 1000));
        return seconds < 5 ? 'checked just now' : `checked ${seconds < 60 ? `${seconds}s` : `${Math.round(seconds / 60)}m`} ago`;
    }

    refreshTabbyStatus(): void {
        void this.tabbyStatus.refresh();
    }

    /** The sign-in form: while the server needs a token, or when asked for while it runs. */
    showTabbySignInForm(): boolean {
        const state = this.tabbyStatusState();
        return state === 'locked' || (state === 'running' && this.tabbySignInOpen);
    }

    /** One line while the server runs and needs nothing: signed in, or no account yet. */
    tabbySignedInText(): string {
        if (this.tabbyStatusState() !== 'running' || this.tabbySignInOpen) {
            return '';
        }
        if (!this.tabbyHasToken()) {
            return 'This server has no account yet, so it needs no sign-in. Once an account exists, sign in here.';
        }
        const who = this.tabbyAccountEmail ? ` as ${this.tabbyAccountEmail}` : '';
        return `Signed in${who}. AI Assistant and AI Chat use this server's API token.`;
    }

    /** What the sign-in form does: create the first account, sign in, join with an invitation, or replace the token. */
    tabbyFormMode(): 'create' | 'sign-in' | 'join' | 'replace' {
        if (this.tabbyReplacingToken) {
            return 'replace';
        }
        return this.tabbySignInMode === 'sign-in' && this.tabbyJoining ? 'join' : this.tabbySignInMode;
    }

    /** "I have an invitation" / "I have an account": switch the sign-in form. */
    setTabbyJoining(joining: boolean): void {
        this.tabbyJoining = joining;
        this.tabbySignInError = '';
    }

    /** A pasted invite link becomes its code, and fills in the email it was made for. */
    onTabbyInvitationInput(value: string): void {
        this.tabbySignInCode = value;
        if (/invitationCode=/i.test(value || '')) {
            const invitation = parseTabbyInvitation(value);
            this.tabbySignInCode = invitation.code;
            if (invitation.email && !this.tabbySignInEmail.trim()) {
                this.tabbySignInEmail = invitation.email;
            }
        }
    }

    /** The invite form: for the server's admin while signed in, and not while signing in again. */
    showTabbyInvite(): boolean {
        return this.tabbyInviteOpen && this.tabbyIsAdmin && this.tabbyStatusState() === 'running' && !this.tabbySignInOpen;
    }

    openTabbyInvite(): void {
        this.tabbyInviteOpen = true;
        this.tabbyInviteError = '';
        this.tabbyInvitation = null;
        void this.loadTabbySeats();
    }

    closeTabbyInvite(): void {
        this.tabbyInviteOpen = false;
        this.tabbyInviteEmail = '';
        this.tabbyInvitePassword = '';
        this.tabbyInviteError = '';
        this.tabbyInvitation = null;
    }

    /** "Accounts: 2 of 5 used", or that none is left. */
    tabbySeatsText(): string {
        const seats = this.tabbySeats;
        if (!seats || seats.seats <= 0) {
            return '';
        }
        return seats.used >= seats.seats
            ? `All ${seats.seats} accounts the server's license allows are in use, so it takes no more invitations.`
            : `Accounts: ${seats.used} of ${seats.seats} used.`;
    }

    /** localhost works only on this computer: say so next to an invitation. */
    tabbyServerIsLocal(): boolean {
        const root = this.tabbyServerStatus?.root || tabbyRootUrl(this.getTabbyBaseUrl());
        try {
            return ['localhost', '127.0.0.1', '[::1]'].includes(new URL(root).hostname);
        } catch {
            return false;
        }
    }

    async submitTabbyInvite(event?: Event): Promise<void> {
        event?.preventDefault();
        if (this.tabbyInviteBusy) {
            return;
        }
        const root = this.tabbyServerStatus?.root || tabbyRootUrl(this.getTabbyBaseUrl());
        this.tabbyInviteError = '';
        this.tabbyInvitation = null;
        if (!this.tabbyAccountEmail) {
            this.tabbyInviteError = 'The server did not say which account you use. Sign in again, then invite.';
            return;
        }
        this.tabbyInviteBusy = true;
        try {
            const invitation = await inviteToTabby(this.tabbyPost, root,
                { email: this.tabbyAccountEmail, password: this.tabbyInvitePassword }, this.tabbyInviteEmail);
            this.zone.run(() => {
                this.tabbyInvitation = invitation;
                this.tabbyInviteEmail = '';
                this.tabbyInvitePassword = '';
            });
            this.logger.info('Invited someone to the AI server', { root });
        } catch (error: any) {
            this.zone.run(() => {
                this.tabbyInviteError = error instanceof TabbyAuthError
                    ? error.message
                    : `Inviting failed: ${error?.message || String(error)}`;
            });
            this.logger.warn('Inviting someone to the AI server failed', { root, error: this.tabbyInviteError });
        } finally {
            this.zone.run(() => { this.tabbyInviteBusy = false; });
            void this.loadTabbySeats();
        }
    }

    /** Copy the invitation: the code alone, or a message with what to do. */
    copyTabbyInvitation(withMessage: boolean): void {
        const invitation = this.tabbyInvitation;
        if (!invitation) {
            return;
        }
        const root = this.tabbyServerStatus?.root || tabbyRootUrl(this.getTabbyBaseUrl());
        const text = withMessage
            ? [
                `You're invited to the self-hosted AI server at ${root}.`,
                'In NexTerm: Settings → Self-hosted AI → Sign in → I have an invitation.',
                `Email: ${invitation.email}`,
                `Invitation code: ${invitation.code}`,
                'The code works once, and only with this email address.',
            ].join('\n')
            : invitation.code;
        this.platform.setClipboard({ text });
        this.toast.success(withMessage ? 'Invitation message copied.' : 'Invitation code copied.');
    }

    private async loadTabbySeats(): Promise<void> {
        const root = this.tabbyServerStatus?.root;
        const token = String(this.config.getProviderConfig('tabby')?.apiKey || '').trim();
        const seats = root && token ? await getTabbySeats(this.tabbyPost, root, token) : null;
        this.zone.run(() => { this.tabbySeats = seats; });
    }

    /** Copy token: for a code editor extension, or anything else that uses the server. */
    copyTabbyToken(): void {
        const token = this.config.getProviderConfig('tabby')?.apiKey;
        if (typeof token !== 'string' || !token.trim()) {
            return;
        }
        this.platform.setClipboard({ text: token.trim() });
        this.toast.success('API token copied. Treat it like a password: anyone with it can use the AI server.');
    }

    /** New token: the form asks for the password, then replaces the token. */
    openTabbyNewToken(): void {
        this.openTabbySignIn();
        this.tabbyReplacingToken = true;
    }

    /** Which account the saved token belongs to (shown, filled into the email field), and whether it can invite. */
    private async loadTabbyAccount(root: string): Promise<void> {
        const token = String(this.config.getProviderConfig('tabby')?.apiKey || '').trim();
        const key = token ? `${root}\n${token}` : '';
        if (key === this.tabbyAccountKey) {
            return;
        }
        this.tabbyAccountKey = key;
        const account = token ? await getTabbyAccount(this.tabbyPost, root, token) : { email: '', isAdmin: false };
        if (this.tabbyAccountKey === key) {
            this.zone.run(() => {
                this.tabbyAccountEmail = account.email;
                this.tabbyIsAdmin = account.isAdmin;
                if (!account.isAdmin) {
                    this.closeTabbyInvite();
                }
            });
        }
    }

    tabbyHasToken(): boolean {
        const apiKey = this.config.getProviderConfig('tabby')?.apiKey;
        return typeof apiKey === 'string' && !!apiKey.trim();
    }

    openTabbySignIn(): void {
        this.tabbySignInOpen = true;
        this.tabbyReplacingToken = false;
        this.tabbyJoining = false;
        this.tabbySignInError = '';
        this.closeTabbyInvite();
        if (!this.tabbySignInEmail && this.tabbyAccountEmail) {
            this.tabbySignInEmail = this.tabbyAccountEmail;
        }
        const status = this.tabbyServerStatus;
        if (status?.running) {
            void this.loadTabbyServerInfo(status);
        }
    }

    cancelTabbySignIn(): void {
        this.tabbySignInOpen = false;
        this.tabbyReplacingToken = false;
        this.tabbyJoining = false;
        this.clearTabbySignInForm();
    }

    /** Providers → Self-hosted AI: the "Sign in" button next to the token hint. */
    goToTabbySignIn(event?: Event): void {
        event?.preventDefault();
        openSelfHostedAiSettings(this.app, this.logger);
    }

    /** Whether to show "create the first account" or "sign in" (and whether passwords work at all). */
    private async loadTabbyServerInfo(status: TabbyStatus): Promise<void> {
        const key = `${status.root} ${status.health.state}`;
        this.tabbyServerInfoKey = key;
        try {
            const info = await getTabbyServerInfo(this.tabbyPost, status.root);
            if (this.tabbyServerInfoKey !== key) {
                return;
            }
            this.zone.run(() => {
                this.tabbySignInMode = info.isAdminInitialized ? 'sign-in' : 'create';
                this.tabbySsoOnly = info.disablePasswordLogin;
            });
        } catch (error) {
            // Read again on the next status change; signing in reports its own error.
            if (this.tabbyServerInfoKey === key) {
                this.tabbyServerInfoKey = '';
            }
            this.logger.debug('Reading the AI server sign-in info failed', { error: String(error) });
        }
    }

    async submitTabbySignIn(event?: Event): Promise<void> {
        event?.preventDefault();
        if (this.tabbySignInBusy) {
            return;
        }
        const root = this.tabbyServerStatus?.root || tabbyRootUrl(this.getTabbyBaseUrl());
        const mode = this.tabbyFormMode();
        const creating = mode === 'create' || mode === 'join';
        this.tabbySignInError = '';
        if (!this.tabbySignInEmail.trim() || !this.tabbySignInPassword) {
            this.tabbySignInError = 'Enter the email and password.';
            return;
        }
        this.tabbySignInBusy = true;
        try {
            let token: string;
            if (creating) {
                token = await createTabbyAccount(this.tabbyPost, root, {
                    name: this.tabbySignInName,
                    email: this.tabbySignInEmail,
                    password: this.tabbySignInPassword,
                    confirmPassword: this.tabbySignInConfirm,
                    ...(mode === 'join' ? { invitationCode: this.tabbySignInCode } : {}),
                });
            } else if (mode === 'replace') {
                token = await replaceTabbyToken(this.tabbyPost, root, this.tabbySignInEmail, this.tabbySignInPassword);
            } else {
                token = await signInToTabby(this.tabbyPost, root, this.tabbySignInEmail, this.tabbySignInPassword);
            }
            const chatProfiles = this.saveTabbyToken(root, token);
            this.tabbySignInOpen = false;
            this.tabbyReplacingToken = false;
            this.tabbyJoining = false;
            this.tabbySignInMode = 'sign-in';
            this.clearTabbySignInForm();
            // The next account made here is someone else's: don't offer this one's name or code.
            this.tabbySignInCode = '';
            this.tabbySignInName = '';
            const where = chatProfiles
                ? `AI Assistant and ${chatProfiles} AI Chat profile${chatProfiles === 1 ? '' : 's'} now use ${mode === 'replace' ? 'the new token' : 'its API token'}.`
                : `AI Assistant now uses ${mode === 'replace' ? 'the new token' : 'its API token'}, and new AI Chat profiles start with it.`;
            this.toast.success(mode === 'replace'
                ? `New API token for ${root}. ${where} The old token no longer works: anything else that used it (a code editor extension) needs the new one (Copy token).`
                : `${creating ? 'Account created and signed in' : 'Signed in'} to ${root}. ${where}`, mode === 'replace' ? 12000 : undefined);
            this.logger.info(mode === 'replace' ? 'Replaced the AI server API token' : 'Signed in to the AI server', { root, created: creating, chatProfiles });
        } catch (error: any) {
            this.tabbySignInError = error instanceof TabbyAuthError
                ? error.message
                : `${mode === 'replace' ? 'Replacing the token' : 'Signing in'} failed: ${error?.message || String(error)}`;
            this.logger.warn('Signing in to the AI server failed', { root, mode, error: this.tabbySignInError });
            if (mode === 'create') {
                // Someone may have created the first account meanwhile: switch to sign-in if so.
                this.tabbyServerInfoKey = '';
                if (this.tabbyServerStatus?.running) {
                    void this.loadTabbyServerInfo(this.tabbyServerStatus);
                }
            }
        } finally {
            this.tabbySignInBusy = false;
            void this.tabbyStatus.refresh(true);
        }
    }

    /**
     * The API token from signing in: AI Assistant's Self-hosted AI provider,
     * and the AI Chat profiles that use the same server. Both are encrypted
     * on disk. Returns how many AI Chat profiles changed.
     */
    private saveTabbyToken(root: string, token: string): number {
        const current: any = this.config.getProviderConfig('tabby') ?? this.configs['tabby'] ?? {};
        this.config.setProviderConfig('tabby', { ...current, name: 'tabby', apiKey: token });
        this.configs['tabby'] = { ...(this.configs['tabby'] ?? {}), apiKey: token };
        this.aiService.refreshProvider('tabby');

        const chat: any = this.coreConfig.store?.chatgpt;
        if (!chat || !Array.isArray(chat.profiles)) {
            return 0;
        }
        const result = withTabbyTokenInChatProfiles(chat.profiles, root, token);
        if (result.changed) {
            chat.profiles = result.profiles;
            this.coreConfig.save().catch(error => {
                this.logger.error('Saving the API token to AI Chat profiles failed', { error: String(error) });
            });
        }
        return result.changed;
    }

    private clearTabbySignInForm(): void {
        this.tabbySignInPassword = '';
        this.tabbySignInConfirm = '';
        this.tabbySignInError = '';
    }

    /** Shown under API Token while Tabby answers 401 (no token, or a wrong one). */
    tabbyAuthHint(): string {
        const state = this.tabbyHealth?.state;
        if (state === 'auth-required') {
            return 'The AI server is running but needs its API token: sign in under Settings → Self-hosted AI.';
        }
        if (state === 'token-rejected') {
            return 'The AI server rejected this token: sign in again under Settings → Self-hosted AI.';
        }
        return '';
    }

    /**
     * Before Install via NexTerm (Homebrew): the Homebrew service starts the
     * server with config.toml's models and no --model, so without that file it
     * ran with no model at all and AI Chat had no chat model. Writes the
     * models picked here, unless the file exists.
     */
    private writeTabbyConfigIfMissing(): void {
        try {
            const { fs, path } = this.nodeFs();
            const configPath = path.join(this.tabbyDataFolderPath(), 'config.toml');
            if (fs.existsSync(configPath)) {
                return;
            }
            const models = {
                completion: this.getPreferredTabbyCompletionModel(),
                chat: this.getPreferredTabbyChatModel(),
                embedding: this.getDefaultTabbyModelForKind('embedding'),
            };
            if (![models.completion, models.chat, models.embedding].every(id => isValidTabbyModelId(id))) {
                return;
            }
            fs.mkdirSync(path.dirname(configPath), { recursive: true });
            fs.writeFileSync(configPath, `${renderTabbyModelSections(models)}\n`, 'utf8');
            this.tabbyActiveModels = { ...models };
            this.tabbySavedRoles = { models: { ...models }, chatFromServer: false };
            this.logger.info('Wrote config.toml for the Homebrew service', models);
        } catch (error) {
            this.logger.warn('Could not write config.toml before the Homebrew install', { error: String(error) });
        }
    }

    /** After a start/restart through launchd, say where Tabby's models come from. */
    private noteHomebrewTabbyService(output: string): void {
        if (output.includes(HOMEBREW_TABBY_SERVICE_MARKER)) {
            this.toast.info(`The AI server runs as a Homebrew service, so it uses the models in ${this.tabbyFolderLabel}/config.toml; the model choices here apply only when NexTerm starts the server itself.`, 9000);
        }
    }

    /** What Tabby serves on this computer: the platform and the models picked here. */
    private tabbyServeOptions(): TabbyServeOptions {
        return {
            platform: this.getPlatform(),
            arm64: this.isArm64Arch(),
            completionModel: this.getPreferredTabbyCompletionModel(),
            chatModel: this.getPreferredTabbyChatModel(),
            chatFromConfig: !!this.tabbyConfigChatServer,
            dataFolder: this.tabbyDataFolderPath(),
            nvidia: this.getPlatform() === 'linux' && this.tabbyManualNvidia,
        };
    }

    private nodeFs(): { fs: any; path: any; os: any } {
        const win: any = window as any;
        const fs = win?.require?.('fs');
        const path = win?.require?.('path');
        const os = win?.require?.('os');
        if (!fs || !path || !os) {
            throw new Error('File system access is unavailable in this environment.');
        }
        return { fs, path, os };
    }

    /** The AI server's data folder on this computer (TABBY_ROOT): ~/.tlinkAI, or ~/.tabby until it has moved. */
    private tabbyDataFolderPath(): string {
        const { fs, path, os } = this.nodeFs();
        const folder = tabbyDataFolder(os.homedir(), fs, path);
        this.tabbyFolderLabel = tabbyDataFolderLabel(folder);
        return folder;
    }

    /** ~/.tabby is still in use and hasn't moved to ~/.tlinkAI. */
    private tabbyFolderMovePending(): boolean {
        try {
            return tabbyDataFolderLabel(this.tabbyDataFolderPath()) !== '~/.tlinkAI';
        } catch {
            return false;
        }
    }

    /**
     * Before the app runs the AI server on this computer: move ~/.tabby
     * (models, config.toml, accounts) to ~/.tlinkAI once, leaving ~/.tabby
     * as a link to it (settleTabbyFolder), and say what happened. `quiet`:
     * no toast when it couldn't move (the next Start or Restart tries again).
     */
    private settleTabbyDataFolder(quiet = false): void {
        let outcome;
        try {
            const { fs, path, os } = this.nodeFs();
            outcome = settleTabbyFolder(os.homedir(), fs, path, this.getPlatform());
        } catch (error) {
            outcome = { result: 'failed' as const, error: error instanceof Error ? error.message : String(error) };
        }
        try {
            this.tabbyDataFolderPath();
        } catch {
            // the label stays as it was
        }
        if (outcome.result === 'moved') {
            this.toast.info(`Moved the AI server's folder from ~/.tabby to ~/.tlinkAI (models, config.toml and accounts).${outcome.linked ? ' ~/.tabby now links to it, for a server started outside NexTerm.' : ''}`, 9000);
            this.logger.info('Moved ~/.tabby to ~/.tlinkAI', { linked: outcome.linked });
        } else if (outcome.result === 'failed') {
            this.logger.warn('Could not move ~/.tabby to ~/.tlinkAI', { error: outcome.error });
            if (!quiet) {
                this.toast.warning(`Couldn't move ~/.tabby to ~/.tlinkAI yet (${outcome.error}). The AI server keeps using ~/.tabby; Restart server tries again.`, 9000);
            }
        } else if (outcome.result === 'both' && !quiet && !this.tabbyFolderBothNoted) {
            this.tabbyFolderBothNoted = true;
            this.toast.info('Both ~/.tabby and ~/.tlinkAI have files, so nothing was moved. The AI server uses ~/.tlinkAI.', 9000);
        }
    }

    private getTabbyStartCommandForCurrentPlatform(action: 'start' | 'restart' = 'start'): string {
        return tabbyStartCommand(this.tabbyServeOptions(), action);
    }

    private getTabbyRestartCommandForCurrentPlatform(): string {
        return tabbyRestartCommand(this.tabbyServeOptions());
    }

    private getTabbyStopCommandForCurrentPlatform(): string {
        return tabbyStopCommand(this.getPlatform());
    }

    private getTabbyDownloadCommandForCurrentPlatform(modelId: string): string {
        return tabbyDownloadCommand(this.getPlatform(), modelId, this.tabbyDataFolderPath());
    }

    /** The command Install via NexTerm (Docker) runs, with the models picked under Active server models. */
    getDockerCommandForCurrentPlatform(): string {
        return tabbyDockerRunCommand({
            platform: this.getPlatform(),
            arm64: this.isArm64Arch(),
            nvidia: this.getPlatform() === 'linux' && this.tabbyManualNvidia,
            local: true,
            ...this.tabbyCommandModels(),
        });
    }

    /** The Windows download-and-start command, with the models picked under Active server models. */
    getTabbyWindowsInstallCommand(): string {
        return tabbyWindowsInstallCommand(this.tabbyCommandModels());
    }

    /** Install by hand → Windows: the same install, to paste into PowerShell. */
    tabbyManualWindowsInstallScript(): string {
        return tabbyWindowsInstallScript(this.tabbyCommandModels());
    }

    /** This computer's system, for Install by hand. */
    thisTabbySystem(): TabbyInstallSystem {
        return tabbyInstallSystemFor(this.getPlatform());
    }

    /** Install by hand shows this computer's commands (not another computer's). */
    tabbyManualIsThisComputer(): boolean {
        return this.tabbyManualSystem === this.thisTabbySystem();
    }

    /** Install by hand, Linux on this ARM64 computer: the server's Linux download is x86-64 only, so only Docker. */
    tabbyManualLinuxDownloadUnavailable(): boolean {
        return this.tabbyManualSystem === 'linux' && this.tabbyManualIsThisComputer() && this.isArm64Arch();
    }

    /** The Docker command under Install by hand, for the system picked there (another computer is taken to be x86-64). */
    tabbyManualDockerCommand(): string {
        return tabbyDockerRunCommand({
            platform: this.tabbyManualSystem === 'windows' ? 'win32' : 'linux',
            arm64: this.tabbyManualIsThisComputer() && this.isArm64Arch(),
            nvidia: this.tabbyManualSystem === 'linux' && this.tabbyManualNvidia,
            local: this.tabbyManualIsThisComputer(),
            powershell: this.tabbyManualSystem === 'windows',
            ...this.tabbyCommandModels(),
        });
    }

    tabbyManualLinuxInstallCommand(): string {
        return tabbyLinuxInstallCommand(this.tabbyManualNvidia);
    }

    tabbyManualLinuxStartCommand(): string {
        return tabbyLinuxStartCommand(this.tabbyCommandModels(), this.tabbyManualNvidia);
    }

    tabbyManualMacStartCommand(): string {
        return tabbyMacStartCommand(this.tabbyCommandModels());
    }

    /** The models the install commands start the server with. */
    tabbyCommandModels(): { completionModel: string; chatModel: string } {
        return { completionModel: this.getPreferredTabbyCompletionModel(), chatModel: this.getPreferredTabbyChatModel() };
    }

    private executeShellCommand(command: string, cwd?: string, timeoutMs?: number): Promise<{ code: number | null; output: string }> {
        return new Promise((resolve, reject) => {
            const win: any = window as any;
            const childProcess = win?.require?.('child_process');
            if (!childProcess?.spawn) {
                reject(new Error('Shell execution is not available in this environment.'));
                return;
            }

            const child = childProcess.spawn(command, {
                shell: true,
                cwd,
                env: this.shellEnv(),
                // Windows: no console window flashing up (or staying open for a
                // download, where closing it ended the job).
                windowsHide: true
            });

            let output = '';
            const append = (chunk: any) => {
                output += chunk?.toString ? chunk.toString() : String(chunk ?? '');
                if (output.length > 24000) {
                    output = output.slice(-24000);
                }
            };
            let settled = false;
            let timeoutId: ReturnType<typeof setTimeout> | null = null;
            let forceKillId: ReturnType<typeof setTimeout> | null = null;

            const finish = (result?: { code: number | null; output: string }, error?: any) => {
                if (settled) {
                    return;
                }
                settled = true;
                if (timeoutId) {
                    clearTimeout(timeoutId);
                }
                if (forceKillId) {
                    clearTimeout(forceKillId);
                }
                if (error) {
                    reject(error);
                    return;
                }
                resolve(result || { code: null, output });
            };

            child.stdout?.on('data', append);
            child.stderr?.on('data', append);
            child.on('error', (error: any) => finish(undefined, error));
            child.on('close', (code: number | null) => finish({ code, output }));

            if (timeoutMs && timeoutMs > 0) {
                timeoutId = setTimeout(() => {
                    append(`\n[NexTerm] Command timed out after ${Math.round(timeoutMs / 1000)}s. Terminating process.`);
                    try {
                        child.kill('SIGTERM');
                    } catch {
                        // no-op
                    }

                    forceKillId = setTimeout(() => {
                        try {
                            child.kill('SIGKILL');
                        } catch {
                            // no-op
                        }
                        finish({ code: -1, output });
                    }, 1500);
                }, timeoutMs);
            }
        });
    }

    /** The environment for the commands run here, with Homebrew, Docker and the like on PATH (shell-env.utils). */
    private shellEnv(): Record<string, string | undefined> {
        const win: any = window as any;
        const fs = win?.require?.('fs');
        return withToolPaths(win?.process?.env ?? {}, this.getPlatform(), folder => {
            try {
                return !!fs?.existsSync?.(folder);
            } catch {
                return false;
            }
        });
    }

    private async fetchWithTimeout(url: string, timeoutMs: number): Promise<Response> {
        if (typeof AbortController !== 'undefined') {
            const controller = new AbortController();
            const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
            try {
                return await fetch(url, {
                    method: 'GET',
                    signal: controller.signal
                });
            } finally {
                clearTimeout(timeoutId);
            }
        }

        return await Promise.race([
            fetch(url, { method: 'GET' }),
            new Promise<Response>((_, reject) => {
                setTimeout(() => reject(new Error('Request timed out')), timeoutMs);
            })
        ]);
    }

    private async ensureDockerReady(): Promise<{ ready: boolean; output?: string; message?: string; autoStarted?: boolean; autoInstalled?: boolean }> {
        const probe = async () => this.executeShellCommand(this.getDockerInfoProbeCommand());

        const firstProbe = await probe();
        if (firstProbe.code === 0) {
            return { ready: true };
        }

        let combinedOutput = firstProbe.output || '';
        let autoInstalled = false;

        if (isDockerCliMissing(firstProbe.output)) {
            const installCommand = this.getDockerDesktopInstallCommand();
            if (!installCommand) {
                return {
                    ready: false,
                    output: firstProbe.output,
                    message: 'Docker CLI is not installed. Install Docker Desktop, then retry.\nhttps://www.docker.com/products/docker-desktop/'
                };
            }

            this.toast.info('Docker CLI not found. Trying to install Docker Desktop...', 7000);
            const installResult = await this.executeShellCommand(installCommand);
            combinedOutput = `${combinedOutput}\n${installResult.output || ''}`.trim();

            if (installResult.code !== 0) {
                return {
                    ready: false,
                    output: combinedOutput,
                    message: 'Unable to auto-install Docker Desktop. Install it manually, then retry.\nhttps://www.docker.com/products/docker-desktop/'
                };
            }

            autoInstalled = true;
            this.toast.info('Docker Desktop install command completed. Launching Docker...', 6000);
        }

        const startOutcome = await this.startDockerDesktopAndWait(combinedOutput);
        if (startOutcome.ready) {
            return {
                ...startOutcome,
                autoInstalled
            };
        }

        if (autoInstalled) {
            return {
                ...startOutcome,
                autoInstalled: true,
                message: startOutcome.message || 'Docker Desktop was installed, but Docker daemon is not ready yet. Wait a moment and retry.'
            };
        }

        return startOutcome;
    }

    private async startDockerDesktopAndWait(priorOutput: string): Promise<{ ready: boolean; output?: string; message?: string; autoStarted?: boolean }> {
        const startCommand = this.getDockerDesktopStartCommand();
        if (!startCommand) {
            // Linux: Docker's own words, for a user outside the docker group
            // was told "not running".
            return {
                ready: false,
                output: priorOutput,
                message: dockerFailureHint(priorOutput || '') || 'Docker is installed but not running. Start it (sudo systemctl start docker) and retry.'
            };
        }

        this.toast.info('Docker is not running. Trying to start Docker Desktop...', 5000);
        const startResult = await this.executeShellCommand(startCommand);
        const combined = `${priorOutput || ''}\n${startResult.output || ''}`.trim();
        if (startResult.code !== 0) {
            return {
                ready: false,
                output: combined,
                message: 'Unable to auto-start Docker Desktop. Start it manually, wait until it is running, then retry.\nhttps://www.docker.com/products/docker-desktop/'
            };
        }

        const probe = async () => this.executeShellCommand(this.getDockerInfoProbeCommand());
        const timeoutMs = 90_000;
        const intervalMs = 3_000;
        const deadline = Date.now() + timeoutMs;
        let lastOutput = combined;

        while (Date.now() < deadline) {
            await this.sleep(intervalMs);
            const nextProbe = await probe();
            if (nextProbe.code === 0) {
                return { ready: true, output: combined, autoStarted: true };
            }
            lastOutput = nextProbe.output || lastOutput;
            if (isDockerCliMissing(lastOutput)) {
                return {
                    ready: false,
                    output: lastOutput,
                    message: 'Docker CLI is not installed. Install Docker Desktop, then retry.\nhttps://www.docker.com/products/docker-desktop/'
                };
            }
        }

        return {
            ready: false,
            output: lastOutput,
            message: 'Docker Desktop was launched, but Docker daemon is not ready yet. Wait a bit and retry.'
        };
    }

    private getDockerInfoProbeCommand(): string {
        return dockerInfoProbeCommand(this.getPlatform());
    }

    private getDockerDesktopInstallCommand(): string | null {
        return dockerDesktopInstallCommand(this.getPlatform());
    }

    private getDockerDesktopStartCommand(): string | null {
        return dockerDesktopStartCommand(this.getPlatform());
    }

    /**
     * A failed start / restart / model download's output as toast detail
     * (the toast shows text as is, no HTML). Windows without tabby.exe gets
     * what to do instead.
     */
    private tabbyCommandFailureDetail(output: string, maxLines = 8): string {
        if (isWindowsTabbyMissing(output)) {
            const how = this.isWindowsPlatform()
                ? `Press ${this.getTabbyPrimaryInstallLabel()} first`
                : 'Press Install via NexTerm (Docker) first (if you installed it with Docker, start Docker), or install it by hand into ~/tabby';
            return `\n\nThe AI server isn't installed on this computer. ${how}, then try again.`;
        }
        const shortOutput = tailOutput(output, maxLines);
        return shortOutput ? `\n\n${shortOutput}` : '';
    }

    /**
     * Where to look when a started server doesn't answer: Docker's logs, the
     * Homebrew service's log, or the log of the server the app started
     * (Windows writes none).
     */
    private tabbyNotReachableHint(): string {
        if (this.lastTabbyStartOutput.includes(TABBY_DOCKER_MARKER)) {
            return 'Loading the models can take a minute or two; to see what it\'s doing, run docker logs tabby.';
        }
        if (this.lastTabbyStartOutput.includes(HOMEBREW_TABBY_SERVICE_MARKER)) {
            return 'Loading the models can take a minute or two. The Homebrew service logs to /opt/homebrew/var/log/tabby.log.';
        }
        return this.isWindowsPlatform()
            ? 'Loading the models can take a minute or two.'
            : `Check ${this.tabbyFolderLabel}/tlink-tabby.log`;
    }

    private async tryStartTabbyDirectlyOnMac(): Promise<boolean> {
        this.toast.warning('Homebrew service start failed. Trying to launch the AI server directly...', 6000);
        // The same start as Start server (Metal on Apple silicon), without the Homebrew service.
        const command = tabbyStartCommand({ ...this.tabbyServeOptions(), direct: true });

        const result = await this.executeShellCommand(command);
        if (result.code !== 0) {
            const tail = tailOutput(result.output);
            this.logger.error('Failed to start Tabby directly on macOS after brew services failure', { output: tail });
            return false;
        }

        const reachable = await this.waitForTabbyReachability(8, 2500);
        if (reachable) {
            this.toast.success('The AI server started directly (without brew services) and is reachable at http://localhost:8080');
            return true;
        }

        this.toast.warning(`Server launch command ran, but service is not reachable yet. Check logs at ${this.tabbyFolderLabel}/tlink-tabby.log`, 9000);
        return true;
    }

    private async cleanupExistingTabbyDockerContainer(): Promise<void> {
        try {
            const result = await this.executeShellCommand('docker rm -f tabby');
            if (result.code === 0) {
                this.logger.info('Removed existing tabby Docker container before relaunch.');
            }
        } catch {
            // Ignore cleanup failures; docker run will report actionable errors.
        }
    }

    private async diagnoseDockerTabbyStartup(): Promise<void> {
        try {
            const inspect = await this.executeShellCommand('docker inspect tabby --format "{{.State.Running}}|{{.State.ExitCode}}|{{.State.Status}}"');
            const stateLine = inspect.output.split(/\r?\n/).map(x => x.trim()).find(Boolean) || '';
            const stateLower = stateLine.toLowerCase();

            if (stateLower.startsWith('true|')) {
                this.toast.info('The AI server container is running. Service may still be warming up models.');
                return;
            }

            const logs = await this.executeShellCommand('docker logs --tail 80 tabby');
            const tail = tailOutput(logs.output, 12);
            const lower = String(logs.output || '').toLowerCase();

            if (lower.includes('libcuda.so.1') || lower.includes('no such file or directory') && lower.includes('cuda')) {
                this.toast.error(
                    'The AI server\'s Docker image requires NVIDIA CUDA runtime (libcuda.so.1). On macOS, use native Homebrew install instead of Docker.',
                    10000
                );
                this.logger.error('Tabby Docker startup failed with CUDA runtime error', {
                    state: stateLine,
                    logs: tail
                });
                return;
            }

            if (tail) {
                this.toast.error(`The AI server container exited during startup.\n\n${tail}`, 10000);
            } else {
                this.toast.error('The AI server container exited during startup. Check Docker logs: docker logs tabby', 8000);
            }
            this.logger.error('Tabby Docker startup diagnostics', {
                state: stateLine,
                logs: tail
            });
        } catch (error) {
            this.logger.warn('Failed to diagnose Tabby Docker startup', { error: String(error) });
        }
    }

    private async waitForTabbyReachability(attempts = 6, delayMs = 2000): Promise<boolean> {
        for (let i = 0; i < attempts; i++) {
            const reachable = await this.checkTabbyReachability(true);
            if (reachable) {
                return true;
            }

            if (i < attempts - 1) {
                await this.sleep(delayMs);
            }
        }
        return false;
    }

    private async waitForTabbyStopped(attempts = 8, delayMs = 1000): Promise<boolean> {
        for (let i = 0; i < attempts; i++) {
            const reachable = await this.checkTabbyReachability(true);
            if (!reachable) {
                return true;
            }

            if (i < attempts - 1) {
                await this.sleep(delayMs);
            }
        }
        return false;
    }

    private async checkTabbyReachability(silent = false): Promise<boolean> {
        const base = this.getTabbyServiceBaseUrl();
        // Try non-auth endpoints first to avoid noisy 401 logs when auth is enabled.
        const endpoints = [`${base}/health`, `${base}/v1/health`, base];

        for (const endpoint of endpoints) {
            try {
                const response = await this.fetchWithTimeout(endpoint, this.tabbyReachabilityRequestTimeoutMs);
                if (response.ok) {
                    if (!silent) {
                        this.toast.success(`The AI server is reachable at ${base}`);
                    }
                    return true;
                }

                if (response.status === 401 || response.status === 403) {
                    if (!silent) {
                        this.toast.success(`The AI server is reachable at ${base} (auth required)`);
                    }
                    return true;
                }

                if (response.status < 500 && response.status !== 404) {
                    if (!silent) {
                        this.toast.success(`The AI server is reachable at ${base}`);
                    }
                    return true;
                }
            } catch {
                // Try next endpoint
            }
        }

        if (!silent) {
            this.toast.warning(`Server install finished, but ${base} is not reachable yet. It may still be starting up.`);
        }
        return false;
    }

    async startOllama(event?: Event): Promise<void> {
        if (event) {
            event.preventDefault();
            event.stopPropagation();
        }

        try {
            const win: any = window as any;
            const shell = win?.electron?.shell || win?.require?.('electron')?.shell;
            const fs = win?.require?.('fs');
            const platform = win?.process?.platform;

            // A build with Ollama starts it the way it does at launch (stopping with the app);
            // without this, Start after Stop said "not installed" and opened the download page.
            const ipc = win?.require?.('electron')?.ipcRenderer;
            const builtIn = await ipc?.invoke?.('ollama:start-bundled').catch(() => null);
            if (builtIn?.bundled) {
                this.toast.success('Starting Ollama…');
                this.scheduleOllamaStatusRefresh();
                return;
            }

            const childProcess = win?.require?.('child_process');
            if (!childProcess?.exec) {
                this.toast.error('Unable to start Ollama from here. Please launch it manually.');
                return;
            }

            // Build a prioritized list of launch candidates per platform.
            // The first command that exits non-zero gets re-tried with the
            // next candidate; any 0-exit or "already running" response wins.
            type Launcher = { kind: string; cmd: string; requires?: () => boolean }
            const candidates: Launcher[] = []

            if (platform === 'darwin') {
                // 1. Homebrew service (most common for NexTerm devs). Use
                //    `brew services start` for a persisted background run.
                candidates.push({
                    kind: 'brew services start ollama',
                    cmd: '/opt/homebrew/bin/brew services start ollama 2>/dev/null || /usr/local/bin/brew services start ollama',
                    requires: () => !!fs?.existsSync && (fs.existsSync('/opt/homebrew/bin/ollama') || fs.existsSync('/usr/local/bin/ollama')),
                })
                // 2. Bare Homebrew binary — start a background `ollama serve`.
                candidates.push({
                    kind: 'ollama serve (Homebrew)',
                    cmd: 'nohup /opt/homebrew/bin/ollama serve >/tmp/ollama.log 2>&1 & disown',
                    requires: () => !!fs?.existsSync && fs.existsSync('/opt/homebrew/bin/ollama'),
                })
                candidates.push({
                    kind: 'ollama serve (/usr/local)',
                    cmd: 'nohup /usr/local/bin/ollama serve >/tmp/ollama.log 2>&1 & disown',
                    requires: () => !!fs?.existsSync && fs.existsSync('/usr/local/bin/ollama'),
                })
                // 3. /Applications/Ollama.app — the macOS app installer.
                candidates.push({
                    kind: '/Applications/Ollama.app',
                    cmd: 'open -gj -a Ollama',
                    requires: () => !!fs?.existsSync && fs.existsSync('/Applications/Ollama.app'),
                })
            } else if (platform === 'linux') {
                candidates.push({
                    kind: 'systemctl --user start ollama',
                    cmd: 'systemctl --user start ollama 2>/dev/null || systemctl start ollama',
                })
                candidates.push({
                    kind: 'ollama serve',
                    cmd: 'nohup ollama serve >/tmp/ollama.log 2>&1 & disown',
                })
            } else if (platform === 'win32') {
                // Ollama on Windows installs itself as a startup task; a bare
                // launch of ollama.exe triggers the tray app which spawns
                // the serve child.
                candidates.push({
                    kind: 'ollama (Windows)',
                    cmd: 'start "" "ollama.exe"',
                })
            }

            const runnable = candidates.filter(c => !c.requires || c.requires())
            if (runnable.length === 0) {
                if (shell?.openExternal) {
                    await shell.openExternal('https://ollama.com/download');
                }
                this.toast.error('Ollama is not installed. Opened ollama.com/download — install it, then come back and click Start again.');
                return;
            }

            // Try each candidate in order; the first one that exits cleanly
            // (or was already running, surfaced by the status refresh below) wins.
            for (const launcher of runnable) {
                const ok = await new Promise<boolean>(resolve => {
                    childProcess.exec(launcher.cmd, { timeout: 8000, windowsHide: true, env: this.shellEnv() }, (err: any) => resolve(!err))
                })
                if (ok) {
                    this.toast.success(`Starting Ollama (${launcher.kind})…`);
                    this.scheduleOllamaStatusRefresh();
                    return
                }
                this.logger.warn('Ollama start candidate failed', { kind: launcher.kind })
            }

            this.toast.error('None of the Ollama launch paths worked. Try starting it manually with `ollama serve` and check /tmp/ollama.log.');
        } catch (error) {
            this.logger.error('Failed to start Ollama', error);
            this.toast.error('Unable to start Ollama. Please launch it manually.');
        }
    }

    async stopOllama(event?: Event): Promise<void> {
        if (event) {
            event.preventDefault();
            event.stopPropagation();
        }

        try {
            const win: any = window as any;
            const platform = win?.process?.platform;
            const childProcess = win?.require?.('child_process');
            if (!childProcess?.exec) {
                this.toast.error('Unable to stop Ollama from here. Please stop it manually.');
                return;
            }

            // Prefer the supervisor (brew services / systemctl) if installed,
            // so the process doesn't just respawn. Fall back to pkill for
            // non-managed runs. Windows uses taskkill.
            let cmd: string
            if (platform === 'darwin') {
                cmd = '/opt/homebrew/bin/brew services stop ollama 2>/dev/null || /usr/local/bin/brew services stop ollama 2>/dev/null || pkill -f "ollama serve"'
            } else if (platform === 'linux') {
                cmd = 'systemctl --user stop ollama 2>/dev/null || systemctl stop ollama 2>/dev/null || pkill -f "ollama serve"'
            } else if (platform === 'win32') {
                // /T: with the model runner (llama-server.exe) it started, which Windows leaves running.
                cmd = 'taskkill /IM ollama.exe /F /T'
            } else {
                this.toast.error('Unsupported platform for automated stop.');
                return;
            }

            const ok = await new Promise<boolean>(resolve => {
                childProcess.exec(cmd, { timeout: 8000, windowsHide: true, env: this.shellEnv() }, (err: any) => resolve(!err))
            })
            if (ok) {
                this.toast.success('Stopped Ollama.');
            } else {
                // pkill returns non-zero when no process matched — treat as
                // "already stopped" rather than an error.
                this.toast.warning('Ollama was not running (or already stopped).');
            }
            this.scheduleOllamaStatusRefresh();
        } catch (error) {
            this.logger.error('Failed to stop Ollama', error);
            this.toast.error('Unable to stop Ollama. Try `pkill -f "ollama serve"` in a terminal.');
        }
    }

    private scheduleOllamaStatusRefresh(): void {
        const delays = [1000, 2500, 5000];
        delays.forEach((delay) => {
            setTimeout(() => {
                this.testLocalProvider('ollama');
                this.loadOllamaModels();
            }, delay);
        });
    }


    private resolveExternalUrl(url: string): { url: string; isFile: boolean; filePath?: string } {
        const trimmed = url?.trim();
        if (!trimmed) {
            return { url, isFile: false };
        }
        const hasScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed);
        if (hasScheme) {
            if (trimmed.startsWith('file://')) {
                const filePath = this.safeFilePathFromUrl(trimmed);
                return { url: trimmed, isFile: true, filePath };
            }
            return { url: trimmed, isFile: false };
        }
        try {
            const win: any = window as any;
            const path = win?.require?.('path');
            const urlModule = win?.require?.('url');
            const fs = win?.require?.('fs');
            const cwd = win?.process?.cwd?.();
            if (path && cwd) {
                const directPath = path.resolve(cwd, trimmed);
                const pluginPath = path.resolve(cwd, 'tlink-ai-assistant', trimmed);
                const finalPath = (fs?.existsSync && fs.existsSync(directPath))
                    ? directPath
                    : (fs?.existsSync && fs.existsSync(pluginPath))
                        ? pluginPath
                        : directPath;

                if (urlModule?.pathToFileURL) {
                    return { url: urlModule.pathToFileURL(finalPath).toString(), isFile: true, filePath: finalPath };
                }
                return { url: `file://${finalPath}`, isFile: true, filePath: finalPath };
            }
        } catch (error) {
            this.logger.warn('Failed to resolve local doc path', error);
        }
        try {
            return { url: new URL(trimmed, window.location.href).toString(), isFile: false };
        } catch {
            return { url: trimmed, isFile: false };
        }
    }

    private safeFilePathFromUrl(fileUrl: string): string | undefined {
        try {
            const win: any = window as any;
            const urlModule = win?.require?.('url');
            if (urlModule?.fileURLToPath) {
                return urlModule.fileURLToPath(fileUrl);
            }
        } catch (error) {
            this.logger.warn('Failed to parse file URL', error);
        }
        return fileUrl.replace(/^file:\/\//, '');
    }

    /**
     * Return only the currently active Ollama model (if one is selected).
     * This keeps the list focused on the in-use model instead of all installed models.
     */
    /** Every installed model, the one in use first (it carries the "Current" badge). */
    getInstalledOllamaModels(): OllamaModel[] {
        const activeName = this.configs['ollama']?.model;
        const active = this.ollamaModels.filter(m => m.name === activeName);
        return [...active, ...this.ollamaModels.filter(m => m.name !== activeName)];
    }

    ngOnDestroy(): void {
        this.destroy$.next();
        this.destroy$.complete();
        if (this.checkedAgoTimer) {
            clearInterval(this.checkedAgoTimer);
        }
    }

    /**
     * 加载配置
     */
    private loadConfigs(): void {
        const allConfigs = this.config.getAllProviderConfigs();
        const savedAgenticConfig = this.config.getProviderConfig('tlink-agentic');
        const savedAgentConfig = this.config.getProviderConfig('tlink-agent');
        const savedProxyConfig = this.config.getProviderConfig('tlink-proxy');
        let migratedAgenticConfig: any | null = null;

        // Migrate legacy ids to tlink-agentic
        if (savedAgentConfig && !savedAgenticConfig) {
            migratedAgenticConfig = {
                ...(allConfigs['tlink-agentic'] || {}),
                ...savedAgentConfig,
                name: 'tlink-agentic',
                displayName: 'NexTerm Agentic'
            };
            allConfigs['tlink-agentic'] = migratedAgenticConfig;
        }
        if (savedProxyConfig && !savedAgenticConfig && !migratedAgenticConfig) {
            migratedAgenticConfig = {
                ...(allConfigs['tlink-agentic'] || {}),
                ...savedProxyConfig,
                name: 'tlink-agentic',
                displayName: 'NexTerm Agentic'
            };
            allConfigs['tlink-agentic'] = migratedAgenticConfig;
        }
        if (migratedAgenticConfig) {
            this.config.setProviderConfig('tlink-agentic', migratedAgenticConfig);
        }
        if (savedAgentConfig) {
            this.config.deleteProviderConfig('tlink-agent');
        }
        if (savedProxyConfig) {
            this.config.deleteProviderConfig('tlink-proxy');
        }
        if (allConfigs['tlink-agent']) {
            delete allConfigs['tlink-agent'];
        }
        if (allConfigs['tlink-proxy'] && allConfigs['tlink-agentic']) {
            // Remove the legacy entry to avoid duplicate provider rows in the UI
            delete allConfigs['tlink-proxy'];
        }
        // Update default provider if legacy id
        const defaultProvider = this.config.getDefaultProvider();
        if (defaultProvider === 'tlink-proxy' || defaultProvider === 'tlink-agent') {
            this.config.setDefaultProvider('tlink-agentic');
        }

        // 为所有云端供应商初始化默认配置
        for (const providerName of Object.keys(this.cloudProviderTemplates)) {
            if (!allConfigs[providerName]) {
                const template = this.cloudProviderTemplates[providerName];
                allConfigs[providerName] = {
                    name: providerName,
                    displayName: template.name,
                    enabled: false,
                    ...this.createDefaultConfig(template.fields)
                };
            }
        }

        // 为所有本地供应商初始化默认配置
        for (const providerName of Object.keys(this.localProviderTemplates)) {
            if (!allConfigs[providerName]) {
                const template = this.localProviderTemplates[providerName];
                allConfigs[providerName] = {
                    name: providerName,
                    displayName: template.name,
                    enabled: false,
                    ...this.createDefaultConfig(template.fields)
                };
            }
        }

        this.configs = allConfigs;
        const sel = this.config.getDefaultProvider();
        this.selectedProvider = (sel === 'tlink-proxy' || sel === 'tlink-agent') ? 'tlink-agentic' : sel;
    }

    /**
     * 切换展开/折叠
     */
    toggleExpand(providerName: string): void {
        this.expandedProvider = this.expandedProvider === providerName ? '' : providerName;
    }

    /**
     * Preset dropdown (change) handler. Pulls the id off the native
     * event, applies it, then puts the dropdown back on "Choose a
     * preset…" so re-picking the same preset still triggers (change).
     * The reset has to go through the element: `selectedPreset` is
     * already '' so the [ngModel] binding sees no change to write.
     */
    onPresetSelect(event: Event): void {
        const select = event.target as HTMLSelectElement | null;
        const presetId = select?.value || '';
        this.selectedPreset = '';
        if (select) {
            select.value = '';
        }
        if (!presetId) {
            return;
        }
        this.applyPreset(presetId);
    }

    /**
     * Apply a quick-start preset: prefill the matching provider's
     * non-secret fields (model, baseURL, contextWindow), preserve any
     * API key the user already set, enable + switch to that provider,
     * expand its card and toast the user.
     *
     * If the current config already matches the preset's model and
     * baseURL we just select/enable it instead of overwriting — that
     * way flipping back to a previously-loaded preset keeps its key.
     */
    applyPreset(presetId: string): void {
        const preset = this.quickStartPresets.find(p => p.id === presetId);
        if (!preset) {
            return;
        }

        const providerName = preset.provider;
        const template = this.getProviderTemplate(providerName);
        if (!template) {
            this.toast.error(`Preset ${preset.label}: provider ${providerName} not found`);
            return;
        }

        // Resolve defaults from the provider template so we don't
        // hard-code base URLs the template might change later.
        const templateDefaults = this.createDefaultConfig(template.fields);
        const resolvedBaseURL = preset.baseURL ?? templateDefaults.baseURL ?? '';
        const resolvedContextWindow = preset.contextWindow ?? templateDefaults.contextWindow;

        const existing = this.configs[providerName];
        const existingApiKey = existing?.apiKey ?? '';
        const alreadyMatches = !!existing
            && (existing.model ?? '') === preset.model
            && (existing.baseURL ?? '') === resolvedBaseURL;

        if (alreadyMatches) {
            // "Profile already exists for that provider+model" path.
            // Flip it on and switch to it; don't touch the key.
            this.configs[providerName] = { ...existing, enabled: true };
        } else {
            // Create/overwrite the config with preset values. Keep
            // the existing API key so users don't lose it when they
            // swap between presets of the same provider.
            this.configs[providerName] = {
                ...(existing || {}),
                ...templateDefaults,
                name: providerName,
                model: preset.model,
                baseURL: resolvedBaseURL,
                contextWindow: resolvedContextWindow,
                apiKey: existingApiKey,
                enabled: true,
            };
            // Same naming rule as changing the model by hand: a name the
            // user typed stays, anything else becomes "<Provider> · <model>".
            if (existing?.nameManuallyEdited) {
                this.configs[providerName].displayName = existing.displayName;
                this.configs[providerName].nameManuallyEdited = true;
            } else {
                this.configs[providerName].displayName = this.computeAutoDisplayName(providerName);
            }
        }

        this.saveConfig(providerName);
        this.config.setDefaultProvider(providerName);
        this.switchProvider.emit(providerName);

        // Expand the card and scroll it into view so the user
        // sees exactly what was prefilled (and the empty API Key
        // field they still need to fill in, when applicable).
        this.expandedProvider = providerName;
        setTimeout(() => {
            const el = document.getElementById(`ai-provider-card-${providerName}`);
            el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }, 0);

        // Toast tuned to whether the user still has work to do.
        if (!preset.needsApiKey && providerName === 'ollama') {
            this.toast.success('Ready — Ollama is local');
        } else if (!preset.needsApiKey && providerName === 'vllm') {
            this.toast.info('Preset loaded — enter your vLLM model name below');
        } else if (alreadyMatches && existingApiKey) {
            this.toast.success(`${template.name} is active`);
        } else {
            this.toast.success('Preset loaded — paste your API key below to finish');
        }

        this.logger.info('Quick-start preset applied', {
            presetId: preset.id,
            provider: providerName,
            model: preset.model,
            reused: alreadyMatches,
        });
    }

    /**
     * 检查是否是本地提供商
     */
    isLocalProvider(providerName: string): boolean {
        return providerName in this.localProviderTemplates;
    }

    /**
     * 检测本地供应商状态
     */
    private async checkLocalProviderStatus(): Promise<void> {
        for (const name of Object.keys(this.localProviderTemplates)) {
            const wasOnline = this.localStatus[name];
            try {
                const controller = new AbortController();
                const timeoutId = setTimeout(() => controller.abort(), 2000);

                const cfg = this.configs[name];
                const base = cfg?.baseURL || this.localProviderTemplates[name]?.defaultURL;
                if (!base) {
                    this.localStatus[name] = false;
                    continue;
                }
                const trimmedBase = base.replace(/\/+$/, '');
                if (name === 'tabby') {
                    clearTimeout(timeoutId);
                    const health = await probeTabbyHealth(trimmedBase, cfg?.apiKey, 2000);
                    this.tabbyHealth = health;
                    this.localStatus[name] = isTabbyUp(health);
                    continue;
                }
                let url = trimmedBase;
                if (name === 'ollama') {
                    if (/\/v1(\/|$)/.test(trimmedBase) || trimmedBase.endsWith('/models')) {
                        url = trimmedBase.endsWith('/models') ? trimmedBase : `${trimmedBase}/models`;
                    } else {
                        url = `${trimmedBase}/api/tags`;
                    }
                } else {
                    url = trimmedBase.endsWith('/models') ? trimmedBase : `${trimmedBase}/models`;
                }

                const response = await fetch(url, { signal: controller.signal });
                clearTimeout(timeoutId);
                this.localStatus[name] = response.ok;
                
                // If Ollama just came online, load models
                if (name === 'ollama' && !wasOnline && response.ok) {
                    this.loadOllamaModels();
                }
            } catch {
                this.localStatus[name] = false;
            }
        }
    }

    /**
     * 获取本地供应商在线状态
     */
    getLocalStatus(providerName: string): { text: string; color: string; icon: string } {
        const isOnline = this.localStatus[providerName];
        return isOnline
            ? { text: 'Online', color: '#4caf50', icon: 'fa-check-circle' }
            : { text: 'Offline', color: '#f44336', icon: 'fa-times-circle' };
    }

    /**
     * 测试本地提供商连接
     */
    async testLocalProvider(providerName: string): Promise<void> {
        const template = this.localProviderTemplates[providerName];
        const baseURL = this.configs[providerName]?.baseURL || template?.defaultURL;

        if (!baseURL) {
            this.toast.error(this.t.providers.baseURL + ': ' + this.t.providers.testError);
            this.connectionTestResult[providerName] = { ok: false, message: 'Base URL is required' };
            return;
        }

        const testingMessage = `${this.t.providers.testConnection} ${template.name}...`;
        this.logger.info(testingMessage);
        this.connectionTestLoading[providerName] = true;
        delete this.connectionTestResult[providerName];

        try {
            const trimmedBase = baseURL.replace(/\/+$/, '');
            const isOllama = providerName === 'ollama';
            if (providerName === 'tabby') {
                // /v1/health with the token: a 401 is a running server
                // that needs one, not a failure to reach it.
                const health = await probeTabbyHealth(trimmedBase, this.configs['tabby']?.apiKey, 5000);
                const message = describeTabbyHealth(health, trimmedBase);
                this.tabbyHealth = health;
                this.localStatus[providerName] = isTabbyUp(health);
                this.connectionTestResult[providerName] = { ok: health.state === 'ok', message };
                if (health.state === 'ok') {
                    this.toast.success(message);
                } else if (isTabbyUp(health)) {
                    this.toast.warning(message, 9000);
                } else {
                    this.toast.error(message);
                }
                return;
            }
            let url: string;
            if (isOllama && !/\/v1(\/|$)/.test(trimmedBase) && !trimmedBase.endsWith('/models')) {
                url = `${trimmedBase}/api/tags`;
            } else {
                url = trimmedBase.endsWith('/models') ? trimmedBase : `${trimmedBase}/models`;
            }

            const response = await fetch(url, {
                method: 'GET',
                signal: AbortSignal.timeout(5000)
            });

            if (response.ok) {
                this.toast.success(`${template.name}: ${this.t.providers.testSuccess}`);
                this.localStatus[providerName] = true;
                this.connectionTestResult[providerName] = { ok: true, message: `Reached ${template.name} at ${baseURL}` };
                this.logger.info('Local provider test successful', { provider: providerName });
            } else {
                this.toast.error(`${this.t.providers.testFail}: ${response.status}`);
                this.localStatus[providerName] = false;
                this.connectionTestResult[providerName] = { ok: false, message: `HTTP ${response.status} from ${baseURL}` };
            }
        } catch (error) {
            const errorMessage = error instanceof Error ? error.message : this.t.providers.testError;
            this.toast.error(`${template.name}\n\n${this.t.providers.testError}\n${errorMessage}`);
            this.localStatus[providerName] = false;
            this.connectionTestResult[providerName] = { ok: false, message: errorMessage };
            this.logger.error('Local provider test failed', { provider: providerName, error: errorMessage });
        } finally {
            this.connectionTestLoading[providerName] = false;
        }
    }

    /**
     * Determine whether an OpenAI model is suitable for chat/completions.
     * Filters out embeddings, tts/audio, moderation, image, search/realtime/transcribe,
     * whisper, codex/completions, and obvious non-chat placeholders.
     */
    private isLikelyChatOpenAiModel(model: string | undefined): boolean {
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
            'completion'
        ];
        if (forbiddenSubstrings.some(s => m.includes(s))) return false;
        if (m.startsWith('text-')) return false;
        return true;
    }

    /**
     * Allowlist of chat-friendly OpenAI models we expose in the dropdown.
     */
    private isAllowedChatModel(model: string | undefined): boolean {
        if (!model) return false;
        const allowed = [
            'gpt-4o',
            'gpt-4o-mini',
            'gpt-4.1',
            'gpt-4.1-mini',
            'gpt-4-turbo',
            'gpt-3.5-turbo',
            'gpt-4' // keep legacy base for safety
        ];
        return allowed.includes(model);
    }

    /**
     * Clean provider-brand label for the auto-generated profile name.
     * Falls back to a capitalized form of the raw provider id when the
     * provider is not in the map (unknown / plugin providers).
     */
    getProviderPrettyName(providerName: string): string {
        const mapped = this.PROVIDER_PRETTY_NAMES[providerName];
        if (mapped) {return mapped;}
        if (!providerName) {return providerName;}
        return providerName.charAt(0).toUpperCase() + providerName.slice(1);
    }

    /**
     * Fires from the Profile Name field's `(input)` event. Flips the
     * `nameManuallyEdited` flag so subsequent provider/model changes stop
     * overwriting the value. The flag persists with the rest of the profile
     * through `setProviderConfig`.
     */
    onProfileNameInput(providerName: string): void {
        const cfg = this.configs[providerName];
        if (!cfg) {return;}
        cfg.nameManuallyEdited = true;
    }

    /**
     * Hook for any field's `(ngModelChange)`. Auto-regenerates the profile
     * name when the user swaps model (the one knob the settings pane
     * currently exposes) — but only if they haven't typed their own name.
     * Field changes other than `model` pass through untouched.
     */
    onProfileFieldChange(providerName: string, fieldKey: string): void {
        if (fieldKey === 'model') {
            this.autoUpdateDisplayName(providerName);
        }
    }

    /**
     * No-op when the user has customized the Profile Name; otherwise sets
     * displayName to `<Provider> · <model>` (or just `<Provider>` when the
     * model field is empty). Centralized here so future auto-renamers
     * (provider dropdown, cloning) can call the same code path.
     */
    private autoUpdateDisplayName(providerName: string): void {
        const cfg = this.configs[providerName];
        if (!cfg || cfg.nameManuallyEdited) {return;}
        cfg.displayName = this.computeAutoDisplayName(providerName);
    }

    private computeAutoDisplayName(providerName: string): string {
        const pretty = this.getProviderPrettyName(providerName);
        const model = String(this.configs[providerName]?.model || '').trim();
        return model ? `${pretty} · ${model}` : pretty;
    }

    /**
     * 保存配置
     */
    saveConfig(providerName: string): void {
        const providerConfig = this.configs[providerName];
        if (providerConfig) {
            if (providerName === 'openai') {
                const model = providerConfig.model;
                if (!this.isLikelyChatOpenAiModel(model)) {
                    this.toast.error('Selected model is not supported for chat/completions. Please choose a chat model.');
                    this.logger.warn('Blocked saving non-chat OpenAI model', { model });
                    return;
                }
            }
            this.config.setProviderConfig(providerName, providerConfig);
            this.aiService.refreshProvider(providerName);
            if (providerName === 'tabby') {
                // A new URL or token changes what the status check sees.
                void this.tabbyStatus.refresh();
            }
            this.logger.info('Provider config saved', { provider: providerName });
            this.toast.success(`${this.getProviderTemplate(providerName)?.name || providerName} ${this.t.providers.configSaved || 'Configuration saved'}`);
        }
    }

    /**
     * 添加提供商
     */
    addProvider(providerName: string): void {
        if (!this.configs[providerName]) {
            // 检查是云端还是本地提供商
            let template = this.cloudProviderTemplates[providerName];
            if (!template) {
                template = this.localProviderTemplates[providerName];
            }
            if (template) {
                const newConfig = {
                    name: providerName,
                    displayName: template.name,
                    enabled: true,
                    ...this.createDefaultConfig(template.fields)
                };
                this.configs[providerName] = newConfig;
                this.saveConfig(providerName);
            }
        }
    }

    /**
     * 删除提供商
     */
    removeProvider(providerName: string): void {
        if (confirm(this.t.providers.deleteConfirm)) {
            delete this.configs[providerName];
            this.config.deleteProviderConfig(providerName);
            this.logger.info('Provider config removed', { provider: providerName });
        }
    }

    /**
     * 切换提供商启用状态
     */
    toggleProviderEnabled(providerName: string): void {
        if (this.configs[providerName]) {
            const wasEnabled = this.configs[providerName].enabled !== false;
            this.configs[providerName].enabled = !this.configs[providerName].enabled;
            const isNowEnabled = this.configs[providerName].enabled !== false;
            
            this.saveConfig(providerName);
            
            // If disabling the current active provider, switch to another enabled provider
            if (!isNowEnabled && wasEnabled) {
                const currentDefault = this.config.getDefaultProvider();
                if (currentDefault === providerName) {
                    // Find another enabled provider
                    const enabledProviders = Object.keys(this.configs).filter(key => {
                        const config = this.configs[key];
                        return config && config.enabled !== false && key !== providerName;
                    });
                    
                    if (enabledProviders.length > 0) {
                        // Switch to the first available enabled provider
                        const newProvider = enabledProviders[0];
                        this.config.setDefaultProvider(newProvider);
                        this.switchProvider.emit(newProvider);
                        this.logger.info('Switched to another provider after disabling current', {
                            disabled: providerName,
                            switchedTo: newProvider
                        });
                    } else {
                        // No other enabled providers, clear default
                        this.config.setDefaultProvider('');
                        this.switchProvider.emit('');
                        this.logger.warn('No enabled providers available after disabling', { disabled: providerName });
                    }
                }
            }
        }
    }

    /**
     * Auto-refresh the provider's model list when the user tabs out of
     * the API-key field. Removes the "typed a key, dropdown is empty"
     * gotcha because preload only runs on ngOnInit and misses the key
     * typed moments later. Non-silent so failures surface a toast too.
     */
    onApiKeyBlur(providerName: string): void {
        const cfg = this.configs[providerName];
        if (!cfg?.apiKey) { return; }
        switch (providerName) {
            case 'openai':
                this.refreshOpenAiModels(false).catch(() => { /* error already captured */ });
                break;
            case 'groq':
                this.refreshGroqModels(false).catch(() => { /* error already captured */ });
                break;
            case 'minimax':
                this.refreshDeepseekModels(false).catch(() => { /* error already captured */ });
                break;
            case 'tabby':
                this.refreshTabbyModels(false).catch(() => { /* error already captured */ });
                break;
            case 'tlink-agentic':
            case 'tlink-agent':
            case 'tlink-proxy':
                if (typeof (this as any).refreshTlinkProxyModels === 'function') {
                    (this as any).refreshTlinkProxyModels(false).catch(() => { /* error already captured */ });
                }
                break;
        }
    }

    /**
     * 测试连接
     */
    async testConnection(providerName: string): Promise<void> {
        const providerConfig = this.configs[providerName];
        if (!providerConfig) {
            this.toast.error(this.t.providers.testError);
            this.connectionTestResult[providerName] = { ok: false, message: this.t.providers.testError };
            return;
        }

        // 本地提供商使用不同的测试方法
        if (this.isLocalProvider(providerName)) {
            await this.testLocalProvider(providerName);
            return;
        }

        const apiKey = providerConfig.apiKey;
        const baseURL = providerConfig.baseURL;

        if (!apiKey) {
            this.toast.error(this.t.providers.apiKey + ': ' + this.t.providers.testError);
            this.connectionTestResult[providerName] = { ok: false, message: 'API key is required' };
            return;
        }

        const template = this.cloudProviderTemplates[providerName];
        const providerDisplayName = template?.name || providerName;

        // Persist a loading state so the UI can show a spinner next to
        // the Test button and clear any previous banner.
        this.connectionTestLoading[providerName] = true;
        delete this.connectionTestResult[providerName];

        // 显示测试中状态
        const testingMessage = `${this.t.providers.testConnection} ${providerDisplayName}...`;
        this.logger.info(testingMessage);

        try {
            // 构造测试请求
            const testEndpoint = this.getTestEndpoint(providerName, baseURL);
            const headers = this.getTestHeaders(providerName, apiKey, baseURL);
            const body = this.getTestBody(providerName, baseURL);
            const method = (providerName === 'openai' || providerName === 'ollama-cloud') ? 'GET' : 'POST';

            // Retry lightly on 429s to smooth out burst limits
            const maxAttempts = 3;
            let attempt = 0;
            let response: Response | null = null;
            let lastErrorText = '';

            while (attempt < maxAttempts) {
                attempt++;
                const fetchOptions: RequestInit = {
                    method,
                    headers
                };

                if (method === 'POST') {
                    fetchOptions.body = JSON.stringify(body);
                }

                response = await fetch(testEndpoint, fetchOptions);

                if (response.status !== 429 || attempt === maxAttempts) {
                    break;
                }

                this.logger.warn('Connection test rate limited, retrying', {
                    provider: providerName,
                    status: response.status,
                    attempt
                });
                lastErrorText = await response.text();
                await this.sleep(500 * attempt); // exponential-ish backoff with jitter-free simple delay
            }

            if (response && response.ok) {
                this.toast.success(this.t.providers.testSuccess);
                this.connectionTestResult[providerName] = { ok: true, message: `Connected to ${providerDisplayName}` };
                this.logger.info('Connection test successful', { provider: providerName });
            } else if (response) {
                const errorData = lastErrorText || (await response.text());
                const msg = `HTTP ${response.status}: ${errorData.substring(0, 200)}`;
                this.toast.error(`${this.t.providers.testFail}\n\nStatus: ${response.status}\n${errorData.substring(0, 200)}`);
                this.connectionTestResult[providerName] = { ok: false, message: msg };
                this.logger.error('Connection test failed', { provider: providerName, status: response.status });
            }
        } catch (error) {
            const errorMessage = error instanceof Error ? error.message : this.t.providers.testError;
            this.toast.error(`${this.t.providers.testFail}\n\n${errorMessage}`);
            this.connectionTestResult[providerName] = { ok: false, message: errorMessage };
            this.logger.error('Connection test error', { provider: providerName, error: errorMessage });
        } finally {
            this.connectionTestLoading[providerName] = false;
        }
    }

    /**
     * 获取测试端点
     */
    private getTestEndpoint(providerName: string, baseURL: string): string {
        // 检查 baseURL 是否包含 anthropic 路径（如 Minimax 的 Anthropic 兼容接口）
        const isAnthropicCompatible = baseURL.includes('/anthropic');

        if (isAnthropicCompatible) {
            return `${baseURL}/v1/messages`;
        }

        if (this.isAgentic(providerName)) {
            const cleanBase = (baseURL || '').replace(/\/$/, '');
            if (cleanBase.endsWith('/v1')) {
                return `${cleanBase}/chat/completions`;
            }
            return `${cleanBase}/v1/chat/completions`;
        }

        switch (providerName) {
            case 'openai':
                // Use models endpoint to avoid consuming RPM/TPM on a chat request during tests
                return `${baseURL}/models`;
            case 'tabby': {
                const cleanBase = (baseURL || '').replace(/\/+$/, '');
                const rootBase = cleanBase.replace(/\/(v1beta|v1)$/, '');
                return `${rootBase}/v1/health`;
            }
            case 'ollama-cloud': {
                const cleanBase = (baseURL || '').replace(/\/+$/, '');
                return cleanBase.endsWith('/api') ? `${cleanBase}/tags` : `${cleanBase}/api/tags`;
            }
            case 'anthropic':
                return `${baseURL}/v1/messages`;
            case 'glm':
                return `${baseURL}/chat/completions`;
            default:
                return this.buildOpenAiCompatibleChatEndpoint(baseURL, providerName);
        }
    }

    private buildOpenAiCompatibleChatEndpoint(baseURL: string, providerName: string): string {
        const cleanBase = (baseURL || '').replace(/\/+$/, '');
        if (providerName === 'tabby') {
            const rootBase = cleanBase.replace(/\/(v1beta|v1)$/, '');
            return `${rootBase}/v1beta/chat/completions`;
        }
        if (cleanBase.endsWith('/v1')) {
            return `${cleanBase}/chat/completions`;
        }
        return `${cleanBase}/v1/chat/completions`;
    }

    /**
     * 获取测试请求头
     */
    private getTestHeaders(providerName: string, apiKey: string, baseURL: string): Record<string, string> {
        const headers: Record<string, string> = {
            'Content-Type': 'application/json'
        };

        // 检查是否使用 Anthropic 兼容接口
        const isAnthropicCompatible = baseURL.includes('/anthropic') || providerName === 'anthropic';

        if (isAnthropicCompatible) {
            headers['x-api-key'] = apiKey;
            headers['anthropic-version'] = '2023-06-01';
        } else {
            headers['Authorization'] = `Bearer ${apiKey}`;
        }

        return headers;
    }

    /**
     * 获取测试请求体
     */
    private getTestBody(providerName: string, baseURL: string): any {
        // 检查是否使用 Anthropic 兼容接口
        const isAnthropicCompatible = baseURL.includes('/anthropic') || providerName === 'anthropic';

        if (isAnthropicCompatible) {
            return {
                model: this.configs[providerName]?.model || 'claude-3-sonnet-20240229',
                max_tokens: 10,
                messages: [{ role: 'user', content: 'Hi' }]
            };
        }

        const defaultModel = this.isAgentic(providerName)
            ? 'auto'
            : providerName === 'openai'
                ? 'gpt-4o-mini'
                : 'gpt-3.5-turbo';

        if (providerName === 'ollama-cloud') {
            return null;
        }

        return {
            model: this.configs[providerName]?.model || defaultModel,
            max_tokens: 1,
            messages: [{ role: 'user', content: 'Hi' }]
        };
    }

    /**
     * Simple async sleep
     */
    private sleep(ms: number): Promise<void> {
        return new Promise(resolve => setTimeout(resolve, ms));
    }

    /**
    * Refresh Groq models from /models endpoint and populate dropdown
    */
    async refreshGroqModels(silent: boolean = false): Promise<void> {
        const providerConfig = this.configs['groq'];
        if (!providerConfig || !providerConfig.apiKey) {
            if (!silent) {
                this.toast.error('Please set Groq API key first');
            }
            return;
        }

        const baseURL = (providerConfig.baseURL || 'https://api.groq.com/openai/v1').replace(/\/$/, '');
        this.groqModelsLoading = true;
        this.modelsLoadError['groq'] = '';
        this.logger.info('Refreshing Groq models...', { baseURL, silent });

        try {
            const resp = await fetch(`${baseURL}/models`, {
                method: 'GET',
                headers: {
                    'Authorization': `Bearer ${providerConfig.apiKey}`,
                    'Content-Type': 'application/json'
                }
            });

            if (!resp.ok) {
                const text = await resp.text();
                throw new Error(this.describeUpstreamError(resp.status, text));
            }

            const data = await resp.json();
            const models: { id: string; ownedBy?: string }[] = (data?.data || [])
                .map((m: any) => {
                    const id = m?.id as string | undefined;
                    const ownedBy = m?.owned_by as string | undefined;
                    return id && id.trim().length > 0 ? { id, ownedBy } : undefined;
                })
                .filter((m: { id: string; ownedBy?: string } | undefined): m is { id: string; ownedBy?: string } => !!m);

            // Deduplicate by id, keep first occurrence of ownedBy
            const seen = new Set<string>();
            const uniqueModels: { id: string; ownedBy?: string }[] = [];
            models.forEach(m => {
                if (!seen.has(m.id)) {
                    seen.add(m.id);
                    uniqueModels.push(m);
                }
            });
            uniqueModels.sort((a, b) => a.id.localeCompare(b.id));
            this.groqModels = uniqueModels;

            // Auto-populate the model field if it's empty
            if (!providerConfig.model && uniqueModels.length > 0) {
                this.configs['groq'].model = uniqueModels[0].id;
            }

            // Log full model list for debugging/filtering
            this.logger.info('Groq models list', { models: uniqueModels });

            if (!silent) {
                this.toast.success(`Loaded ${uniqueModels.length} Groq models`);
            }
            this.logger.info('Groq models refreshed', { count: uniqueModels.length, silent });
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            this.modelsLoadError['groq'] = message.substring(0, 300);
            if (!silent) {
                this.toast.error(`Failed to refresh models: ${message.substring(0, 200)}`);
            }
            this.logger.error('Groq models refresh failed', { error: message });
        } finally {
            this.groqModelsLoading = false;
        }
    }

    /**
     * Refresh Deepseek (legacy key: minimax) models from /v1/models
     */
    async refreshDeepseekModels(silent: boolean = false): Promise<void> {
        const providerConfig = this.configs['minimax'];
        if (!providerConfig || !providerConfig.apiKey) {
            if (!silent) {
                this.toast.error('Please set Deepseek API key first');
            }
            return;
        }

        const baseURL = (providerConfig.baseURL || 'https://api.deepseek.com').replace(/\/$/, '');
        this.deepseekModelsLoading = true;
        this.modelsLoadError['minimax'] = '';
        this.logger.info('Refreshing Deepseek models...', { baseURL, silent });

        try {
            const resp = await fetch(`${baseURL}/v1/models`, {
                method: 'GET',
                headers: {
                    'Authorization': `Bearer ${providerConfig.apiKey}`,
                    'Content-Type': 'application/json'
                }
            });

            if (!resp.ok) {
                const text = await resp.text();
                throw new Error(this.describeUpstreamError(resp.status, text));
            }

            const data = await resp.json();
            const models: { id: string; ownedBy?: string }[] = (data?.data || [])
                .map((m: any) => {
                    const id = m?.id as string | undefined;
                    const ownedBy = m?.owned_by as string | undefined;
                    return id && id.trim().length > 0 ? { id, ownedBy } : undefined;
                })
                .filter((m: { id: string; ownedBy?: string } | undefined): m is { id: string; ownedBy?: string } => !!m);

            const seen = new Set<string>();
            const uniqueModels: { id: string; ownedBy?: string }[] = [];
            models.forEach(m => {
                if (!seen.has(m.id)) {
                    seen.add(m.id);
                    uniqueModels.push(m);
                }
            });
            uniqueModels.sort((a, b) => a.id.localeCompare(b.id));
            this.deepseekModels = uniqueModels;

            if (!providerConfig.model && uniqueModels.length > 0) {
                this.configs['minimax'].model = uniqueModels[0].id;
            }

            this.logger.info('Deepseek models list', { models: uniqueModels });

            if (!silent) {
                this.toast.success(`Loaded ${uniqueModels.length} Deepseek models`);
            }
            this.logger.info('Deepseek models refreshed', { count: uniqueModels.length, silent });
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            this.modelsLoadError['minimax'] = message.substring(0, 300);
            if (!silent) {
                this.toast.error(`Failed to refresh models: ${message.substring(0, 200)}`);
            }
            this.logger.error('Deepseek models refresh failed', { error: message });
        } finally {
            this.deepseekModelsLoading = false;
        }
    }

    /**
     * Preload Deepseek models on init if an API key is already configured.
     */
    private preloadDeepseekModels(): void {
        if (this.deepseekModels.length > 0) {
            return;
        }
        const providerConfig = this.configs['minimax'];
        if (!providerConfig?.apiKey) {
            return;
        }
        this.refreshDeepseekModels(true).catch(err => {
            this.logger.warn('Deepseek models preload failed', { error: err?.message || err });
        });
    }

    /**
     * Preload Groq models on init if an API key is already configured so users
     * don’t need to click refresh after app restart.
     */
    private preloadGroqModels(): void {
        if (this.groqModels.length > 0) {
            return;
        }
        const providerConfig = this.configs['groq'];
        if (!providerConfig?.apiKey) {
            return;
        }
        // Fire and forget; errors are logged but not toasted.
        this.refreshGroqModels(true).catch(err => {
            this.logger.warn('Groq models preload failed', { error: err?.message || err });
        });
    }

    /**
     * Check if a Groq model id is already in the fetched list.
     * Used to avoid arrow functions in templates (Angular template parser restriction).
     */
    isGroqModelKnown(modelId: string | undefined): boolean {
        if (!modelId) {
            return false;
        }
        return this.groqModels.some(m => m.id === modelId);
    }

    /**
     * Check if a Deepseek model id is already in the fetched list.
     */
    isDeepseekModelKnown(modelId: string | undefined): boolean {
        if (!modelId) {
            return false;
        }
        return this.deepseekModels.some(m => m.id === modelId);
    }

    /**
     * Check if a Tabby model id is already in the fetched list.
     */
    isTabbyModelKnown(modelId: string | undefined): boolean {
        if (!modelId) {
            return false;
        }
        return this.tabbyModels.some(m => m.id === modelId);
    }

    /**
     * Whether a model's file is in the data folder's models (~/.tlinkAI/models). A folder without its model
     * file (deleted, or a download cut short) doesn't count: the server would
     * download it again when it starts.
     */
    isTabbyInstalledModel(modelId: string | undefined): boolean {
        if (!modelId) {
            return false;
        }
        // A folder of your own is on disk already: nothing to download.
        if (isTabbyModelPath(modelId)) {
            return true;
        }
        const needle = modelId.trim().toLowerCase();
        return this.tabbyInstalledModels.some(m => m.id.toLowerCase() === needle && m.fileState === 'ready');
    }

    /** Installed models whose file is missing or only partly downloaded. */
    get tabbyIncompleteModels(): TabbyInstalledModel[] {
        return this.tabbyInstalledModels.filter(m => m.fileState !== 'ready');
    }

    get tabbyIncompleteModelNames(): string {
        return this.tabbyIncompleteModels.map(m => this.tabbyInstalledModelLabel(m)).join(', ');
    }

    tabbyInstalledModelLabel(model: TabbyInstalledModel): string {
        return model.vendor === 'TabbyML' ? model.id : `${model.vendor}/${model.id}`;
    }

    getTabbySelectableModels(kind: TabbyModelKind): string[] {
        const options = new Set<string>();
        const addModel = (raw: unknown) => {
            if (typeof raw !== 'string') {
                return;
            }
            const value = raw.trim();
            if (value) {
                options.add(value);
            }
        };

        addModel(this.tabbyActiveModels[kind]);

        // Not the provider's placeholder "default": it isn't a model the server can start with.
        const providerModel = String(this.configs['tabby']?.model || '').trim();
        if (kind === 'chat' && providerModel.toLowerCase() !== 'default' && this.getTabbyModelKind(providerModel) === 'chat') {
            addModel(providerModel);
        }

        this.tabbyInstalledModels.forEach(model => {
            if (this.getTabbyModelKind(model.id) === kind) {
                addModel(model.id);
            }
        });

        this.tabbyModels.forEach(model => {
            if (this.getTabbyModelKind(model.id) === kind) {
                addModel(model.id);
            }
        });

        this.tabbyCatalogModels.forEach(model => {
            if (model.kind === kind) {
                addModel(model.id);
            }
        });

        if (options.size === 0) {
            addModel(this.getDefaultTabbyModelForKind(kind));
        }

        return sortTabbyModelsBySize(Array.from(options));
    }

    /** This computer, for the recommendations and the memory note. */
    get tabbyComputer(): TabbyComputer {
        if (!this.tabbyComputerInfo) {
            let memoryGb = 0;
            try {
                memoryGb = Number(this.nodeFs().os.totalmem()) / 2 ** 30;
            } catch {
                // No Node here (tests, a browser): no memory figure.
            }
            this.tabbyComputerInfo = { platform: process.platform, memoryGb };
        }
        return this.tabbyComputerInfo;
    }

    /** The model for a role that suits this computer (8 GB assumed when its memory is unknown). */
    tabbyRecommendedModel(kind: TabbyModelKind): string {
        const computer = this.tabbyComputer;
        return recommendedTabbyModel(kind, { ...computer, memoryGb: computer.memoryGb || 8 });
    }

    /** "★ Qwen2.5-Coder-7B-Instruct · 8.1 GB (installed)" */
    tabbyModelOption(id: string, kind: TabbyModelKind): string {
        return tabbyModelOptionLabel(id, { installed: this.isTabbyInstalledModel(id), recommended: id === this.tabbyRecommendedModel(kind) });
    }

    tabbyModelSize(id: string): string {
        return formatGb(tabbyModelDownloadGb(id));
    }

    useRecommendedTabbyModel(kind: TabbyModelKind, event?: Event): void {
        event?.preventDefault();
        this.tabbyActiveModels[kind] = this.tabbyRecommendedModel(kind);
    }

    /** How much memory the picked models need while the server runs, against what this computer has. */
    get tabbyMemoryNote(): { text: string; warn: boolean } | null {
        const needGb = tabbyServerMemoryGb(this.tabbyActiveModels, this.tabbyChatSource === 'server');
        if (needGb <= 0) {
            return null;
        }
        const { platform, memoryGb } = this.tabbyComputer;
        let text = `While it runs, the server needs about ${formatGb(needGb)} of memory for these models`;
        text += memoryGb > 0 ? `; this computer has ${Math.round(memoryGb)} GB.` : '.';
        const tooBig = memoryGb > 0 && needGb > memoryGb * 0.7;
        if (tooBig) {
            text += ' That leaves too little for everything else: pick smaller models.';
        }
        // Windows: Start server runs it with --device cpu.
        const chatGb = this.tabbyChatSource === 'model' ? tabbyModelDownloadGb(this.tabbyActiveModels.chat) ?? 0 : 0;
        const slow = platform === 'win32' && chatGb > 4;
        if (slow) {
            text += ' On Windows the server runs models on the processor, where a chat model this large takes a long time to answer: models up to 2 GB answer quickest.';
        }
        return { text, warn: tooBig || slow };
    }

    private tabbyModelKey(model: TabbyInstalledModel): string {
        return `${model.vendor}/${model.id}`;
    }

    isRemovingTabbyModel(model: TabbyInstalledModel): boolean {
        return this.tabbyRemovingModel === this.tabbyModelKey(model);
    }

    /** Why this installed model can't be removed now, or null. */
    tabbyModelRemovalBlocker(model: TabbyInstalledModel): string | null {
        return tabbyModelRemovalBlocker(
            model,
            { models: this.tabbyActiveModels, chatFromServer: this.tabbyChatSource === 'server' },
            this.tabbySavedRoles,
        );
    }

    tabbyModelRemoveTitle(model: TabbyInstalledModel): string {
        return this.tabbyModelRemovalBlocker(model) ?? `Remove ${this.tabbyInstalledModelLabel(model)} from this computer`;
    }

    get tabbyModelRemoveDisabled(): boolean {
        return !!this.tabbyRemovingModel || this.tabbyModelInstallInProgress || this.tabbyInstallInProgress
            || this.tabbyStartInProgress || this.tabbyRestartInProgress || this.tabbyStopInProgress || this.tabbyModelConfigSaving;
    }

    /** Deletes an installed model's folder (<data folder>/models/<vendor>/<id>) after the user confirms. */
    async removeTabbyModel(model: TabbyInstalledModel, event?: Event): Promise<void> {
        event?.preventDefault();
        event?.stopPropagation();
        const label = this.tabbyInstalledModelLabel(model);
        const blocker = this.tabbyModelRemovalBlocker(model);
        if (blocker) {
            this.toast.info(blocker);
            return;
        }
        if (this.tabbyModelRemoveDisabled) {
            return;
        }
        let folder: string;
        try {
            const { path } = this.nodeFs();
            folder = tabbyModelFolderToRemove(path.join(this.tabbyDataFolderPath(), 'models'), model.vendor, model.id, path);
        } catch (error) {
            this.toast.error(`Can't remove ${label}: ${error instanceof Error ? error.message : String(error)}`);
            return;
        }
        const size = this.tabbyModelSize(model.id);
        const result = await this.platform.showMessageBox({
            type: 'warning',
            message: `Remove ${label}?`,
            detail: [
                `This deletes its files${size ? ` (about ${size})` : ''} from ${this.tabbyFolderLabel}/models/${model.vendor}/${model.id}.`,
                'To use it again, install it again: it downloads again.',
            ].join('\n\n'),
            buttons: ['Cancel', 'Remove'],
            defaultId: 0,
            cancelId: 0,
        });
        if (result.response !== 1) {
            return;
        }
        this.tabbyRemovingModel = this.tabbyModelKey(model);
        try {
            const { fs } = this.nodeFs();
            await fs.promises.rm(folder, { recursive: true, force: true, maxRetries: 2 });
            this.toast.success(`Removed ${label}.`);
            this.logger.info('Removed Tabby model', { model: label });
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            const busy = /EBUSY|EPERM|being used by another process/i.test(message);
            // A server in Docker on Linux writes its models as root.
            const denied = /EACCES/i.test(message);
            this.toast.error(busy
                ? `Couldn't remove ${label}: the AI server is using its files. Stop server, then remove it.`
                : denied
                    ? `Couldn't remove ${label}: its files belong to another user (a server in Docker writes them as root). Remove the folder with sudo: ${folder}`
                    : `Couldn't remove ${label}: ${message.substring(0, 200)}`);
            this.logger.error('Failed to remove Tabby model', { model: label, error: message });
        } finally {
            this.tabbyRemovingModel = null;
            await this.refreshInstalledTabbyModels(undefined, true);
        }
    }

    async loadTabbyModelConfig(event?: Event, silent = false): Promise<void> {
        if (event) {
            event.preventDefault();
            event.stopPropagation();
        }

        if (this.tabbyModelConfigLoading) {
            if (!silent) {
                this.toast.info('Model config load is already in progress.');
            }
            return;
        }

        this.tabbyModelConfigLoading = true;
        try {
            const win: any = window as any;
            const fs = win?.require?.('fs');
            const path = win?.require?.('path');
            const os = win?.require?.('os');
            if (!fs || !path || !os) {
                throw new Error('File system access is unavailable in this environment.');
            }

            const configPath = path.join(this.tabbyDataFolderPath(), 'config.toml');
            this.tabbyModelConfigPath = configPath;

            let parsed: Partial<TabbyModelConfigSelection> = {};
            let chatServer: TabbyChatServer | undefined;
            if (fs.existsSync(configPath)) {
                const content = String(fs.readFileSync(configPath, 'utf8') || '');
                parsed = parseTabbyModelConfigToml(content);
                chatServer = parseTabbyChatServer(content);
            }
            this.tabbyConfigChatServer = chatServer;
            this.tabbyChatSource = chatServer ? 'server' : 'model';
            if (chatServer) {
                this.tabbyChatServer = { ...chatServer };
            }

            this.tabbyActiveModels.completion = String(parsed.completion || '').trim() || this.getDefaultTabbyModelForKind('completion');
            this.tabbyActiveModels.chat = String(parsed.chat || '').trim() || this.getDefaultTabbyModelForKind('chat');
            this.tabbyActiveModels.embedding = String(parsed.embedding || '').trim() || this.getDefaultTabbyModelForKind('embedding');
            this.tabbySavedRoles = {
                models: {
                    completion: String(parsed.completion || '').trim(),
                    chat: String(parsed.chat || '').trim(),
                    embedding: String(parsed.embedding || '').trim(),
                },
                chatFromServer: !!chatServer,
            };

            if (!silent) {
                if (fs.existsSync(configPath)) {
                    this.toast.success(`Loaded the model config from ${this.tabbyFolderLabel}/config.toml`);
                } else {
                    this.toast.info(`No ${this.tabbyFolderLabel}/config.toml found yet. Select models and click Apply model config.`);
                }
            }
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            if (!silent) {
                this.toast.error(`Failed to load model config: ${message.substring(0, 200)}`);
            }
            this.logger.error('Failed to load Tabby model config', { error: message });
        } finally {
            this.tabbyModelConfigLoading = false;
        }
    }

    async applyTabbyModelConfig(event?: Event): Promise<void> {
        if (event) {
            event.preventDefault();
            event.stopPropagation();
        }

        if (this.tabbyModelConfigSaving) {
            this.toast.info('Model config apply is already in progress.');
            return;
        }
        if (this.tabbyInstallInProgress || this.tabbyStartInProgress || this.tabbyRestartInProgress || this.tabbyStopInProgress || this.tabbyModelInstallInProgress) {
            this.toast.info('A server or model action is in progress. Retry after it completes.');
            return;
        }

        const completion = String(this.tabbyActiveModels.completion || '').trim();
        const chat = String(this.tabbyActiveModels.chat || '').trim();
        const embedding = String(this.tabbyActiveModels.embedding || '').trim();
        const chatServer: TabbyChatServer | undefined = this.tabbyChatSource === 'server'
            ? { ...this.tabbyChatServer, endpoint: normalizeTabbyChatServerEndpoint(this.tabbyChatServer.endpoint), model: String(this.tabbyChatServer.model || '').trim() }
            : undefined;
        const chatServerProblem = chatServer ? tabbyChatServerProblem(chatServer) : '';
        if (chatServerProblem) {
            this.toast.error(chatServerProblem);
            return;
        }

        if (!completion || !chat || !embedding) {
            this.toast.error('Completion, chat, and embedding model values are required.');
            return;
        }
        const isValidId = (value: string) => /^[A-Za-z0-9._/-]+$/.test(value);
        if (!isValidId(completion) || !isValidId(chat) || !isValidId(embedding)) {
            this.toast.error('Model ids may only contain letters, numbers, dot, underscore, slash, or hyphen.');
            return;
        }

        this.tabbyModelConfigSaving = true;
        try {
            const win: any = window as any;
            const fs = win?.require?.('fs');
            const path = win?.require?.('path');
            const os = win?.require?.('os');
            if (!fs || !path || !os) {
                throw new Error('File system access is unavailable in this environment.');
            }

            this.settleTabbyDataFolder(true);
            const configPath = path.join(this.tabbyDataFolderPath(), 'config.toml');
            this.tabbyModelConfigPath = configPath;
            fs.mkdirSync(path.dirname(configPath), { recursive: true });

            const existingContent = fs.existsSync(configPath)
                ? String(fs.readFileSync(configPath, 'utf8') || '')
                : '';

            const preservedContent = removeTabbyModelSections(existingContent).trim();
            const modelBlock = renderTabbyModelSections({
                completion,
                chat,
                embedding
            }, chatServer);
            const output = preservedContent
                ? `${preservedContent}\n\n${modelBlock}\n`
                : `${modelBlock}\n`;

            fs.writeFileSync(configPath, output, 'utf8');

            this.tabbyActiveModels = { completion, chat, embedding };
            this.tabbySavedRoles = { models: { completion, chat, embedding }, chatFromServer: !!chatServer };
            this.tabbyConfigChatServer = chatServer;
            if (chatServer) {
                this.tabbyChatServer = { ...chatServer };
            }
            if (this.configs['tabby']) {
                // The server passes this name on to your model server.
                this.configs['tabby'].model = chatServer ? chatServer.model : chat;
            }

            this.toast.success(`Updated ${this.tabbyFolderLabel}/config.toml model sections.`);
            this.toast.info('Click Restart server to apply the new models.');
            this.logger.info('Tabby model config updated via NexTerm UI', {
                completion,
                chat: chatServer ? `${chatServer.model} on ${chatServer.endpoint}` : chat,
                embedding
            });
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            this.toast.error(`Failed to apply model config: ${message.substring(0, 200)}`);
            this.logger.error('Failed to apply Tabby model config', { error: message });
        } finally {
            this.tabbyModelConfigSaving = false;
        }
    }

    private getDefaultTabbyModelForKind(kind: TabbyModelKind): string {
        if (kind === 'completion') {
            const installedCompletion = this.tabbyInstalledModels.find(m => m.fileState === 'ready' && this.getTabbyModelKind(m.id) === 'completion')?.id;
            if (installedCompletion) {
                return installedCompletion;
            }
            return 'StarCoder-1B';
        }

        if (kind === 'chat') {
            // The provider's model is often the placeholder "default", or a completion model: neither is a chat model to start.
            const providerChat = String(this.configs['tabby']?.model || '').trim();
            if (providerChat && providerChat.toLowerCase() !== 'default' && this.getTabbyModelKind(providerChat) === 'chat') {
                return providerChat;
            }
            const installedChat = this.tabbyInstalledModels.find(m => m.fileState === 'ready' && this.getTabbyModelKind(m.id) === 'chat')?.id;
            if (installedChat) {
                return installedChat;
            }
            return 'Qwen2-1.5B-Instruct';
        }

        const installedEmbedding = this.tabbyInstalledModels.find(m => m.fileState === 'ready' && this.getTabbyModelKind(m.id) === 'embedding')?.id;
        if (installedEmbedding) {
            return installedEmbedding;
        }
        return 'Nomic-Embed-Text';
    }

    private getTabbyModelKind(modelId: string): TabbyModelKind {
        return tabbyModelKind(modelId, this.tabbyCatalogModels);
    }

    /**
     * Discover installed Tabby models by scanning <data folder>/models/<vendor>/<model> (~/.tlinkAI, or ~/.tabby until it has moved).
     */
    private listTabbyModelFiles(fs: any, dir: string): { name: string; size: number }[] {
        try {
            return fs.readdirSync(dir, { withFileTypes: true })
                .filter((entry: any) => entry?.isFile?.())
                .map((entry: any) => {
                    let size = 0;
                    try {
                        size = fs.statSync(`${dir}/${entry.name}`).size;
                    } catch {
                        // unreadable: counts as empty
                    }
                    return { name: entry.name, size };
                });
        } catch {
            return [];
        }
    }

    async refreshInstalledTabbyModels(event?: Event, silent = false): Promise<void> {
        if (event) {
            event.preventDefault();
            event.stopPropagation();
        }

        if (this.tabbyInstalledModelsLoading) {
            if (!silent) {
                this.toast.info('Refreshing installed models is already in progress.');
            }
            return;
        }

        this.tabbyInstalledModelsLoading = true;

        try {
            const win: any = window as any;
            const fs = win?.require?.('fs');
            const path = win?.require?.('path');
            const os = win?.require?.('os');

            if (!fs || !path || !os) {
                throw new Error('File system access is unavailable in this environment.');
            }

            const modelsRoot = path.join(this.tabbyDataFolderPath(), 'models');
            const discovered: TabbyInstalledModel[] = [];

            if (fs.existsSync(modelsRoot)) {
                const vendors = fs.readdirSync(modelsRoot, { withFileTypes: true })
                    .filter((entry: any) => entry?.isDirectory?.());

                vendors.forEach((vendorEntry: any) => {
                    const vendor = vendorEntry.name;
                    const vendorPath = path.join(modelsRoot, vendor);
                    const modelDirs = fs.readdirSync(vendorPath, { withFileTypes: true })
                        .filter((entry: any) => entry?.isDirectory?.());

                    modelDirs.forEach((modelEntry: any) => {
                        const id = modelEntry.name;
                        const modelPath = path.join(vendorPath, id);
                        discovered.push({
                            id,
                            vendor,
                            path: modelPath,
                            fileState: tabbyModelFileState(this.listTabbyModelFiles(fs, path.join(modelPath, 'ggml')))
                        });
                    });
                });
            }

            discovered.sort((a, b) => {
                const byId = a.id.localeCompare(b.id);
                if (byId !== 0) return byId;
                return a.vendor.localeCompare(b.vendor);
            });
            this.tabbyInstalledModels = discovered;

            if (!silent) {
                this.toast.success(`Loaded ${discovered.length} installed models.`);
            }
            this.logger.info('Tabby installed models refreshed', { count: discovered.length });
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            if (!silent) {
                this.toast.error(`Failed to load installed models: ${message.substring(0, 200)}`);
            }
            this.logger.error('Failed to refresh installed Tabby models', { error: message });
        } finally {
            this.tabbyInstalledModelsLoading = false;
        }
    }

    /** An Install button under Active server models: `tabby download --model <id>` for that role's model. */
    async installActiveTabbyModel(kind: TabbyModelKind, event?: Event): Promise<void> {
        if (event) {
            event.preventDefault();
            event.stopPropagation();
        }

        if (this.tabbyModelInstallInProgress) {
            this.toast.info('Model install is already in progress.');
            return;
        }
        if (this.tabbyInstallInProgress || this.tabbyStartInProgress || this.tabbyRestartInProgress || this.tabbyStopInProgress) {
            this.toast.info('A server action is in progress. Try the model install after it completes.');
            return;
        }

        const modelId = String(this.tabbyActiveModels[kind] || '').trim();
        if (!modelId) {
            this.toast.error(`Select a ${kind} model first.`);
            return;
        }
        if (!isValidTabbyModelId(modelId)) {
            this.toast.error('Invalid model id format. Use letters, numbers, dot, underscore, slash, or hyphen.');
            return;
        }
        if (this.isTabbyInstalledModel(modelId)) {
            this.toast.info(`Model already installed: ${modelId}`);
            return;
        }

        await this.installTabbyModelById(modelId, kind);
    }

    /** Whether the running model download was started by this Install button (only that one shows a spinner). */
    isInstallingTabbyModelFrom(source: TabbyModelKind): boolean {
        return this.tabbyModelInstallInProgress && this.tabbyModelInstallSource === source;
    }

    private async installTabbyModelById(modelId: string, source: TabbyModelKind): Promise<boolean> {
        this.tabbyModelInstallInProgress = true;
        this.tabbyModelInstallSource = source;
        this.toast.info(`Installing model: ${modelId} ...`, 5000);

        try {
            this.settleTabbyDataFolder(true);
            const command = this.getTabbyDownloadCommandForCurrentPlatform(modelId);
            const result = await this.executeShellCommand(command);
            if (result.code !== 0) {
                const shortOutput = tailOutput(result.output, 12);
                const detail = this.tabbyCommandFailureDetail(result.output, 12);
                this.toast.error(`Model install failed for ${modelId}.${detail}`, 10000);
                this.logger.error('Tabby model download command failed', {
                    modelId,
                    code: result.code,
                    output: shortOutput
                });
                return false;
            }

            if (!this.tabbyModels.some(m => m.id === modelId)) {
                this.tabbyModels = [...this.tabbyModels, { id: modelId, ownedBy: 'tabby-local' }]
                    .sort((a, b) => a.id.localeCompare(b.id));
            }
            await this.refreshInstalledTabbyModels(undefined, true);

            this.toast.success(`Model installed: ${modelId}`);
            return true;
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            this.toast.error(`Failed to install model: ${message.substring(0, 200)}`);
            this.logger.error('Failed to install Tabby model', { error: message, modelId });
            return false;
        } finally {
            this.tabbyModelInstallInProgress = false;
            this.tabbyModelInstallSource = null;
        }
    }

    /**
     * Check if a proxy model id is already in the fetched list.
     */
    isProxyModelKnown(modelId: string | undefined): boolean {
        if (!modelId) {
            return false;
        }
        return this.proxyModels.some(m => m.id === modelId);
    }

    /**
     * Whether the proxy model is currently set to auto.
     */
    isProxyModelAuto(): boolean {
        const current = this.getAgenticConfig()?.model;
        return typeof current === 'string' && current.toLowerCase() === 'auto';
    }

    /**
     * Toggle proxy auto-model mode.
     * When enabling auto, remember the last manual selection.
     * When disabling, restore the last manual selection or first available model.
     */
    setProxyAutoMode(enabled: boolean): void {
        const cfg = this.getAgenticConfig();
        if (!cfg) return;

        if (enabled) {
            if (cfg.model && !this.isProxyModelAuto()) {
                this.lastProxyManualModel = cfg.model;
            }
            cfg.model = 'auto';
        } else {
            const fallback = this.lastProxyManualModel || this.proxyModels[0]?.id;
            if (fallback) {
                cfg.model = fallback;
            }
        }
    }

    /**
     * Refresh NexTerm Proxy models from /models endpoint on the proxy
     */
    async refreshTlinkProxyModels(silent: boolean = false): Promise<void> {
        const providerConfig = this.getAgenticConfig();
        if (!providerConfig || !providerConfig.baseURL) {
            if (!silent) {
                this.toast.error('Please set NexTerm Agentic Base URL first');
            }
            return;
        }

        const baseURL = (providerConfig.baseURL || '').replace(/\/$/, '');
        this.proxyModelsLoading = true;
        this.logger.info('Refreshing NexTerm Agentic models...', { baseURL, silent });

        try {
            const headers: Record<string, string> = {
                'Content-Type': 'application/json'
            };
            if (providerConfig.apiKey) {
                headers['Authorization'] = `Bearer ${providerConfig.apiKey}`;
            }

            const resp = await fetch(`${baseURL}/models`, {
                method: 'GET',
                headers
            });

            if (!resp.ok) {
                const text = await resp.text();
                throw new Error(this.describeUpstreamError(resp.status, text));
            }

            const data = await resp.json();
            const models: { id: string; ownedBy?: string; provider?: string }[] = (data?.data || [])
                .map((m: any) => {
                    const id = m?.id as string | undefined;
                    if (!id || !id.trim()) return undefined;
                    const ownedBy = m?.owned_by as string | undefined;
                    const provider = m?.provider as string | undefined;
                    return { id, ownedBy, provider };
                })
                .filter((m: { id: string; ownedBy?: string; provider?: string } | undefined): m is { id: string; ownedBy?: string; provider?: string } => !!m);

            // Deduplicate by id, keep first occurrence with metadata
            const seen = new Set<string>();
            const uniqueModels: { id: string; ownedBy?: string; provider?: string }[] = [];
            models.forEach(m => {
                if (!seen.has(m.id)) {
                    seen.add(m.id);
                    uniqueModels.push(m);
                }
            });
            uniqueModels.sort((a, b) => a.id.localeCompare(b.id));
            this.proxyModels = uniqueModels;

            if (!providerConfig.model && uniqueModels.length > 0) {
                const key = this.getAgenticKey();
                if (key) {
                    this.configs[key].model = uniqueModels[0].id;
                }
            }

            this.logger.info('NexTerm Agentic models list', { models: uniqueModels });

            if (!silent) {
                this.toast.success(`Loaded ${uniqueModels.length} models`);
            }
            this.logger.info('NexTerm Agentic models refreshed', { count: uniqueModels.length, silent });
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            if (!silent) {
                this.toast.error(`Failed to refresh models: ${message.substring(0, 200)}`);
            }
            this.logger.error('NexTerm Agentic models refresh failed', { error: message });
        } finally {
            this.proxyModelsLoading = false;
        }
    }

    /**
     * Refresh Tabby models from OpenAI-compatible /models endpoint.
     * Tries /v1beta/models first (Tabby >=0.32), then /v1/models and /models.
     */
    async refreshTabbyModels(silent: boolean = false, allowAutoStart = true): Promise<void> {
        const providerConfig = this.configs['tabby'];
        if (!providerConfig || !providerConfig.baseURL) {
            if (!silent) {
                this.toast.error('Please set the Base URL first');
            }
            return;
        }

        const baseURL = String(providerConfig.baseURL).replace(/\/+$/, '');
        const rootBase = baseURL.replace(/\/(v1beta|v1)$/, '');
        const endpointCandidates = [
            `${rootBase}/v1beta/models`,
            `${rootBase}/v1/models`,
            `${rootBase}/models`
        ];
        const endpoints = Array.from(new Set(endpointCandidates));
        this.tabbyModelsLoading = true;
        this.modelsLoadError['tabby'] = '';
        this.logger.info('Refreshing Tabby models...', { baseURL, endpoints, silent });

        try {
            const headers: Record<string, string> = {
                'Content-Type': 'application/json'
            };
            if (providerConfig.apiKey) {
                headers['Authorization'] = `Bearer ${providerConfig.apiKey}`;
            }

            let lastStatus: number | undefined;
            let lastBody = '';
            let data: any;
            let sawModelEndpointNotFound = false;
            let sawHtmlNotFound = false;

            for (const endpoint of endpoints) {
                try {
                    const resp = await fetch(endpoint, {
                        method: 'GET',
                        headers
                    });
                    if (resp.ok) {
                        data = await resp.json();
                        break;
                    }
                    lastStatus = resp.status;
                    lastBody = await resp.text();
                    if (resp.status === 404) {
                        sawModelEndpointNotFound = true;
                        const contentType = (resp.headers.get('content-type') || '').toLowerCase();
                        if (contentType.includes('text/html') || /<!doctype html|<html/i.test(lastBody)) {
                            sawHtmlNotFound = true;
                        }
                    }
                } catch (err) {
                    lastBody = err instanceof Error ? err.message : String(err);
                }
            }

            if (!data) {
                if (!lastStatus && allowAutoStart) {
                    const started = await this.startTabbyServer(undefined, true);
                    if (started) {
                        if (!silent) {
                            this.toast.info('The AI server was not running. Started it on this computer, retrying model refresh...');
                        }
                        await this.refreshTabbyModels(silent, false);
                        return;
                    }
                }

                if (lastStatus === 401 || lastStatus === 403) {
                    throw new Error('Unauthorized. Sign in under Settings → Self-hosted AI to get a valid API token, then retry.');
                }

                // Some Tabby deployments expose chat/completions but do not expose model listing.
                // In that case, keep manual model entry and guide the user instead of failing hard.
                if (sawModelEndpointNotFound && await this.checkTabbyReachability(true)) {
                    const currentModel = String(this.configs['tabby']?.model || '').trim();
                    if (!currentModel) {
                        this.configs['tabby'].model = 'default';
                    }
                    this.tabbyModels = [];
                    this.logger.warn('Tabby model listing endpoint not available; using manual model entry', {
                        baseURL,
                        endpoints,
                        sawHtmlNotFound,
                        status: lastStatus
                    });
                    if (!silent) {
                        this.toast.info('The AI server is reachable, but this instance does not expose model listing. Use the Model field manually (for example: default).', 9000);
                    }
                    return;
                }

                const detail = lastStatus
                    ? `Status ${lastStatus}: ${lastBody.substring(0, 200)}`
                    : `Cannot reach the AI server at ${baseURL}. Start the server and retry. ${lastBody.substring(0, 120)}`;
                throw new Error(detail || `Cannot reach the AI server at ${baseURL}`);
            }

            const models: { id: string; ownedBy?: string }[] = [];
            const pushModel = (id: unknown, ownedBy: string = 'tabby') => {
                if (typeof id !== 'string') return;
                const trimmed = id.trim();
                if (!trimmed) return;
                models.push({ id: trimmed, ownedBy });
            };

            // OpenAI-compatible shape: { data: [{ id, owned_by }] }
            const openAiModels = Array.isArray(data?.data) ? data.data : [];
            openAiModels.forEach((m: any) => {
                pushModel(m?.id, m?.owned_by || 'tabby');
            });

            // Tabby-native shape
            pushModel(data?.chat?.local?.model_id);
            pushModel(data?.completion?.local?.model_id);
            pushModel(data?.embedding?.local?.model_id, 'tabby-embedding');

            // Fallback: infer from health endpoint when /models is sparse.
            if (models.length === 0) {
                try {
                    const healthURL = `${baseURL.replace(/\/(v1beta|v1)$/, '')}/v1/health`;
                    const healthResp = await fetch(healthURL, { method: 'GET', headers });
                    if (healthResp.ok) {
                        const health = await healthResp.json();
                        pushModel(health?.chat_model);
                        pushModel(health?.model);
                        pushModel(health?.models?.chat?.local?.model_id);
                        pushModel(health?.models?.completion?.local?.model_id);
                        pushModel(health?.models?.embedding?.local?.model_id, 'tabby-embedding');
                    }
                } catch {
                    // best-effort fallback only
                }
            }

            const seen = new Set<string>();
            const uniqueModels: { id: string; ownedBy?: string }[] = [];
            models.forEach(m => {
                if (!seen.has(m.id)) {
                    seen.add(m.id);
                    uniqueModels.push(m);
                }
            });
            uniqueModels.sort((a, b) => a.id.localeCompare(b.id));
            this.tabbyModels = uniqueModels;

            if (!providerConfig.model && uniqueModels.length > 0) {
                this.configs['tabby'].model = uniqueModels[0].id;
            }

            this.logger.info('Tabby models list', { models: uniqueModels });

            if (!silent) {
                this.toast.success(`Loaded ${uniqueModels.length} models`);
            }
            this.logger.info('Tabby models refreshed', { count: uniqueModels.length, silent });
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            this.modelsLoadError['tabby'] = message.substring(0, 300);
            if (!silent) {
                this.toast.error(`Failed to refresh models: ${message.substring(0, 200)}`);
            }
            this.logger.error('Tabby models refresh failed', { error: message });
        } finally {
            this.tabbyModelsLoading = false;
        }
    }

    /**
     * Preload Tabby models on init if a base URL is configured.
     */
    private preloadTabbyModels(): void {
        if (this.tabbyModels.length > 0) {
            return;
        }
        const providerConfig = this.configs['tabby'];
        if (!providerConfig?.baseURL || !providerConfig?.apiKey) {
            return;
        }
        this.refreshTabbyModels(true, false).catch(err => {
            this.logger.warn('Tabby models preload failed', { error: err?.message || err });
        });
    }

    /**
     * Refresh OpenAI models from /models endpoint and populate dropdown
     */
    async refreshOpenAiModels(silent: boolean = false): Promise<void> {
        const providerConfig = this.configs['openai'];
        if (!providerConfig || !providerConfig.apiKey) {
            if (!silent) {
                this.toast.error('Please set OpenAI API key first');
            }
            return;
        }

        const baseURL = (providerConfig.baseURL || 'https://api.openai.com/v1').replace(/\/$/, '');
        this.openAiModelsLoading = true;
        this.modelsLoadError['openai'] = '';
        this.logger.info('Refreshing OpenAI models...', { baseURL, silent });

        try {
            const resp = await fetch(`${baseURL}/models`, {
                method: 'GET',
                headers: {
                    'Authorization': `Bearer ${providerConfig.apiKey}`,
                    'Content-Type': 'application/json'
                }
            });

            if (!resp.ok) {
                const text = await resp.text();
                throw new Error(this.describeUpstreamError(resp.status, text));
            }

            const data = await resp.json();
            const models: string[] = (data?.data || [])
                .map((m: any) => m?.id as string | undefined)
                .filter((id: string | undefined): id is string => typeof id === 'string' && id.trim().length > 0);

            const uniqueModels: string[] = Array.from(new Set<string>(models)).sort();
            const filteredModels = uniqueModels.filter(m => this.isAllowedChatModel(m));
            this.openAiModels = filteredModels;

            // Auto-populate the model field if it's empty
            if (!providerConfig.model && filteredModels.length > 0) {
                this.configs['openai'].model = filteredModels[0];
            }

            // Log full model list for debugging/filtering
            this.logger.info('OpenAI models list', { models: uniqueModels, filtered: filteredModels });

            if (!silent) {
                this.toast.success(`Loaded ${filteredModels.length} chat models`);
            }
            this.logger.info('OpenAI models refreshed', { count: filteredModels.length, silent });
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            this.modelsLoadError['openai'] = message.substring(0, 300);
            if (!silent) {
                this.toast.error(`Failed to refresh models: ${message.substring(0, 200)}`);
            }
            this.logger.error('OpenAI models refresh failed', { error: message });
        } finally {
            this.openAiModelsLoading = false;
        }
    }

    /**
     * Preload OpenAI models on init if an API key is already configured so users
     * don’t need to click refresh after app restart.
     */
    private preloadOpenAiModels(): void {
        if (this.openAiModels.length > 0) {
            return;
        }
        const providerConfig = this.configs['openai'];
        if (!providerConfig?.apiKey) {
            return;
        }
        // Fire and forget; errors are logged but not toasted.
        this.refreshOpenAiModels(true).catch(err => {
            this.logger.warn('OpenAI models preload failed', { error: err?.message || err });
        });
    }

    /**
     * 创建默认配置
     */
    private createDefaultConfig(fields: any[]): any {
        const config: any = {};
        fields.forEach(field => {
            if (field.default !== undefined) {
                config[field.key] = field.default;
            }
        });
        return config;
    }

    /**
     * 获取字段类型
     */
    getFieldType(field: any): string {
        return field.type || 'text';
    }

    /**
     * 获取选项
     */
    getFieldOptions(field: any): string[] {
        return field.options || [];
    }

    /**
     * 检查是否是密码字段
     */
    isPasswordField(field: any): boolean {
        return field.type === 'password';
    }

    /**
     * 检查是否必填
     */
    isRequired(field: any): boolean {
        return field.required;
    }

    /**
     * 获取提供商模板（支持云端和本地）
     */
    getProviderTemplate(providerName: string): any {
        return this.cloudProviderTemplates[providerName] || this.localProviderTemplates[providerName];
    }

    /**
     * 获取提供商图标
     */
    getProviderIcon(providerName: string): string {
        const template = this.getProviderTemplate(providerName);
        return template?.icon || 'fa-cog';
    }

    /**
     * 检查是否有配置
     */
    hasConfig(providerName: string): boolean {
        return !!this.configs[providerName];
    }

    /**
     * True when the first-run empty-state banner should render.
     * Hidden in the Tabby-only view, once the user dismisses it,
     * and the moment any provider has been enabled or had an
     * apiKey / non-default baseURL filled in.
     */
    shouldShowEmptyStateBanner(): boolean {
        if (this.tabbyOnly) { return false; }
        if (this.bannerDismissed) { return false; }
        return !this.hasAnyProviderConfigured();
    }

    /**
     * Does any provider have user-entered configuration?
     * `loadConfigs` seeds every provider with `enabled: false` plus
     * the template's default baseURL, so the signal is: (a) something
     * flipped enabled, (b) a non-empty apiKey landed somewhere, or
     * (c) the baseURL differs from the template default.
     */
    private hasAnyProviderConfigured(): boolean {
        for (const [name, cfg] of Object.entries(this.configs)) {
            if (!cfg) { continue; }
            if (cfg.enabled === true) { return true; }
            const apiKey = typeof cfg.apiKey === 'string' ? cfg.apiKey.trim() : '';
            if (apiKey.length > 0) { return true; }
            const base = typeof cfg.baseURL === 'string' ? cfg.baseURL.trim() : '';
            const defaultBase = this.getTemplateDefaultBaseURL(name);
            if (base && base !== defaultBase) { return true; }
        }
        return false;
    }

    private getTemplateDefaultBaseURL(providerName: string): string {
        const findDefault = (fields: any[] | undefined): string | undefined => {
            if (!fields) { return undefined; }
            const field = fields.find((f: any) => f?.key === 'baseURL');
            return field?.default !== undefined ? String(field.default) : undefined;
        };
        const cloud = (this.cloudProviderTemplates as any)[providerName];
        const local = (this.localProviderTemplates as any)[providerName];
        return findDefault(cloud?.fields) ?? findDefault(local?.fields) ?? '';
    }

    /**
     * Quickstart "Configure" button: expand the matching provider
     * card and scroll it into view. Dismisses the banner so the
     * expanded card isn't pushed off-screen by the hero.
     */
    configureFromQuickstart(providerName: string, event?: Event): void {
        if (event) {
            event.preventDefault();
            event.stopPropagation();
        }
        this.bannerDismissed = true;
        this.expandedProvider = providerName;
        // Scroll on the next frame — Angular needs a tick to render
        // the expanded card-body before scrollIntoView lines it up.
        setTimeout(() => {
            const el = document.getElementById(`ai-provider-card-${providerName}`);
            if (el && typeof el.scrollIntoView === 'function') {
                el.scrollIntoView({ behavior: 'smooth', block: 'start' });
            }
        }, 60);
    }

    dismissEmptyStateBanner(event?: Event): void {
        if (event) {
            event.preventDefault();
            event.stopPropagation();
        }
        this.bannerDismissed = true;
    }

    /**
     * 获取配置值
     */
    getConfigValue(providerName: string, key: string, defaultValue: any = ''): any {
        return this.configs[providerName]?.[key] ?? defaultValue;
    }

    /**
     * 更新配置值
     */
    updateConfigValue(providerName: string, key: string, value: any): void {
        if (!this.configs[providerName]) {
            this.configs[providerName] = {};
        }
        this.configs[providerName][key] = value;
    }

    /**
     * 切换密码字段可见性
     */
    togglePasswordVisibility(providerName: string, fieldKey: string): void {
        if (!this.passwordVisibility[providerName]) {
            this.passwordVisibility[providerName] = {};
        }
        this.passwordVisibility[providerName][fieldKey] = !this.passwordVisibility[providerName][fieldKey];
    }

    /**
     * 获取密码字段可见性状态
     */
    isPasswordVisible(providerName: string, fieldKey: string): boolean {
        return this.passwordVisibility[providerName]?.[fieldKey] ?? false;
    }

    /**
     * 验证 API Key 格式
     */
    validateApiKeyFormat(providerName: string, apiKey: string): { valid: boolean; message: string } {
        if (!apiKey || apiKey.trim().length === 0) {
            return { valid: false, message: this.t?.providers?.apiKeyRequired || 'API Key cannot be empty' };
        }
        if (isEncryptedSecret(apiKey)) {
            return { valid: false, message: "The saved key can't be read on this computer (it was saved on another one, or the keychain refused access). Enter it again." };
        }

        const pattern = this.apiKeyPatterns[providerName];
        if (pattern && !pattern.test(apiKey)) {
            const hints: { [key: string]: string } = {
                'openai': 'OpenAI API Key should start with sk-',
                'anthropic': 'Anthropic API Key should start with sk-ant-',
                'minimax': 'Deepseek API Key should be 32+ alphanumeric characters',
                'glm': 'GLM API Key format is incorrect'
            };
            return { valid: false, message: hints[providerName] || 'API Key format may be incorrect' };
        }

        return { valid: true, message: '' };
    }

    /**
     * 获取输入框的验证状态类
     */
    getInputValidationClass(providerName: string, fieldKey: string): string {
        if (fieldKey !== 'apiKey') return '';

        const value = this.configs[providerName]?.[fieldKey];
        if (!value || value.trim().length === 0) return '';

        const result = this.validateApiKeyFormat(providerName, value);
        return result.valid ? 'is-valid' : 'is-invalid';
    }

    /**
     * Load Ollama models
     */
    /** Reload the installed models; false when that failed (the old list stays). */
    async loadOllamaModels(): Promise<boolean> {
        if (!this.localStatus['ollama']) {
            return false;
        }

        try {
            this.ollamaModelLoading = true;
            const baseURL = this.configs['ollama']?.baseURL || 'http://localhost:11434';
            this.ollamaModelService.setBaseURL(baseURL);
            this.ollamaModels = await this.ollamaModelService.getInstalledModels();
            this.logger.info('Ollama models loaded', { count: this.ollamaModels.length });
            this.ensureOllamaModelSelected();
            return true;
        } catch (error) {
            this.logger.error('Failed to load Ollama models', error);
            this.toast.error('Failed to load Ollama models');
            return false;
        } finally {
            this.ollamaModelLoading = false;
        }
    }

    private ensureOllamaModelSelected(): void {
        const config = this.configs['ollama'];
        if (!config || this.ollamaModels.length === 0) {
            return;
        }

        const current = (config.model || '').trim();
        const isLegacyDefault = !current || current === 'llama3.1';
        if (isLegacyDefault && !this.isOllamaModelKnown(current)) {
            const nextModel = this.ollamaModels[0].name;
            config.model = nextModel;
            this.config.setProviderConfig('ollama', config);
            this.logger.info('Auto-selected Ollama model', { model: nextModel });
        }
    }

    /**
     * Pull a new Ollama model
     */
    /** True when a model with this exact tag is already pulled locally. */
    isOllamaModelInstalled(name: string): boolean {
        return this.ollamaModels.some(m => m.name === name);
    }

    /**
     * One-click pull from a recommended-chip. Wraps the free-text pull
     * form so progress and dedupe behavior match (same `ollamaModelPulling`
     * map, same `ollamaModelProgress` keys).
     */
    pullRecommendedOllamaModel(name: string): void {
        if (!name) { return; }
        if (this.isOllamaModelInstalled(name)) {
            this.toast.success(`${name} is already installed.`);
            return;
        }
        if (this.ollamaModelPulling[name]) { return; }
        this.newModelName = name;
        this.pullOllamaModel();
    }

    async pullOllamaModel(): Promise<void> {
        if (!this.newModelName.trim()) {
            this.toast.error('Please enter a model name');
            return;
        }
        this.startOllamaPull(this.newModelName.trim());
    }

    /**
     * Update an installed model to the latest version of its tag. Same pull
     * as `ollama pull <name>`: only layers that changed are downloaded, and
     * an up-to-date model finishes in seconds.
     */
    updateOllamaModel(name: string): void {
        if (!name || this.ollamaModelPulling[name]) { return; }
        const previousDigest = this.ollamaModels.find(m => m.name === name)?.digest ?? '';
        this.startOllamaPull(name, { previousDigest });
    }

    /**
     * Pull a model with progress. With `update`, the model is already
     * installed: the result says whether a newer version arrived, and the
     * Pull New Model field is left alone.
     */
    private startOllamaPull(modelName: string, update?: { previousDigest: string }): void {
        // One pull per model: a second (e.g. typed while an Update runs) would
        // share its progress entry, and the first to finish would re-enable Delete.
        if (this.ollamaModelPulling[modelName]) {
            this.toast.info(`"${modelName}" is already downloading.`);
            return;
        }
        this.ollamaModelPulling[modelName] = true;
        this.ollamaModelProgress[modelName] = {
            model: modelName,
            status: 'pulling',
            message: update ? 'Checking for a newer version...' : 'Starting download...',
            progress: 0
        };

        try {
            const baseURL = this.configs['ollama']?.baseURL || 'http://localhost:11434';
            this.ollamaModelService.setBaseURL(baseURL);

            this.ollamaModelService.pullModel(modelName).subscribe({
                next: (progress) => {
                    this.ollamaModelProgress[modelName] = progress;
                    // Log progress updates
                    if (progress.progress !== undefined && progress.progress > 0) {
                        this.logger.debug('Model pull progress', { 
                            model: modelName, 
                            progress: progress.progress,
                            status: progress.status,
                            message: progress.message
                        });
                    }
                },
                complete: () => {
                    this.ollamaModelPulling[modelName] = false;
                    // Clear progress after a short delay
                    setTimeout(() => {
                        delete this.ollamaModelProgress[modelName];
                    }, 2000);
                    if (update) {
                        void this.reportOllamaUpdate(modelName, update.previousDigest);
                        return;
                    }
                    this.toast.success(`Model "${modelName}" downloaded successfully`);
                    this.newModelName = '';
                    // Reload models list
                    this.loadOllamaModels();
                },
                error: (error) => {
                    this.ollamaModelPulling[modelName] = false;
                    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
                    this.toast.error(`Failed to ${update ? 'update' : 'download'} model: ${errorMessage}`);
                    this.logger.error('Model pull failed', { model: modelName, error });
                    // Clear progress on error
                    delete this.ollamaModelProgress[modelName];
                }
            });
        } catch (error) {
            this.ollamaModelPulling[modelName] = false;
            const errorMessage = error instanceof Error ? error.message : 'Unknown error';
            this.toast.error(`Failed to start model download: ${errorMessage}`);
            this.logger.error('Failed to start model pull', { model: modelName, error });
            delete this.ollamaModelProgress[modelName];
        }
    }

    /** After an update pull: reload the list and say whether the model changed. */
    private async reportOllamaUpdate(modelName: string, previousDigest: string): Promise<void> {
        if (!await this.loadOllamaModels()) {
            // The old list (and its old digest) would say "already the latest".
            this.toast.info(`Pulled "${modelName}", but the model list couldn't be reloaded to tell whether it changed.`);
            return;
        }
        const currentDigest = this.ollamaModels.find(m => m.name === modelName)?.digest ?? '';
        if (previousDigest && currentDigest && previousDigest === currentDigest) {
            this.toast.success(`"${modelName}" is already the latest version.`);
        } else {
            this.toast.success(`Updated "${modelName}" to the latest version.`);
        }
    }

    /**
     * Check if any model is currently being pulled
     */
    isAnyModelPulling(): boolean {
        return Object.values(this.ollamaModelPulling).some(pulling => pulling === true);
    }

    /**
     * Get the currently pulling model name
     */
    getPullingModelName(): string | null {
        for (const [modelName, isPulling] of Object.entries(this.ollamaModelPulling)) {
            if (isPulling) {
                return modelName;
            }
        }
        return null;
    }

    /**
     * Delete an Ollama model
     */
    async deleteOllamaModel(modelName: string): Promise<void> {
        if (!confirm(`Are you sure you want to delete model "${modelName}"? This cannot be undone.`)) {
            return;
        }

        try {
            const baseURL = this.configs['ollama']?.baseURL || 'http://localhost:11434';
            this.ollamaModelService.setBaseURL(baseURL);
            await this.ollamaModelService.deleteModel(modelName);
            this.toast.success(`Model "${modelName}" deleted successfully`);
            // Reload models list
            await this.loadOllamaModels();
        } catch (error) {
            const errorMessage = error instanceof Error ? error.message : 'Unknown error';
            this.toast.error(`Failed to delete model: ${errorMessage}`);
            this.logger.error('Failed to delete model', { model: modelName, error });
        }
    }

    /**
     * Use a model (set it as the current model)
     */
    useOllamaModel(modelName: string): void {
        if (this.configs['ollama']) {
            this.configs['ollama'].model = modelName;
            this.saveConfig('ollama');
            this.toast.success(`Switched to model "${modelName}"`);
        }
    }

    /**
     * Format model size
     */
    formatModelSize(bytes: number): string {
        return this.ollamaModelService.formatModelSize(bytes);
    }

    /**
     * Toggle model manager visibility
     */
    toggleModelManager(): void {
        this.showModelManager = !this.showModelManager;
        if (this.showModelManager) {
            this.loadOllamaModels();
        }
    }
}
