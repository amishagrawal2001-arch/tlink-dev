import { ConfigProvider, Platform } from 'tlink-core'

// Keep this aligned with the AI Sidebar plugin's default (tlink-ai-assistant).
// Users commonly run both plugins and are confused when each defaults to a
// different model they then have to pull separately.
const DEFAULT_MODEL = 'qwen2.5-coder:3b'
const DEFAULT_MAX_TOKENS = 512
const DEFAULT_TEMPERATURE = 0.2

/** @hidden */
export class ChatGPTConfigProvider extends ConfigProvider {
    defaults = {
        // Kept from the AI Assistant plugin, which owned these keys when it had its own chat.
        hotkeys: {
            'ai-assistant-toggle': ['Ctrl-Shift-A'],
            'ai-command-generation': ['Ctrl-Shift-G'],
            'ai-explain-command': ['Ctrl-Shift-E'],
        },
        chatgpt: {
            // MCP servers whose tools Agent mode can use (Settings → MCP).
            mcp: {
                servers: [],
            },
            apiKey: '',
            model: DEFAULT_MODEL,
            baseUrl: 'http://localhost:11434/v1',
            systemPrompt: '',
            temperature: DEFAULT_TEMPERATURE,
            maxTokens: DEFAULT_MAX_TOKENS,
            agent: {
                enabled: false,
                maxRounds: 10,
                intent: 'auto',
                autoRunSafeCommands: false,
            },
            profiles: [],
            activeProfileId: '',
            activityFiltersByProfile: {},
            chatHistoryByProfile: {},
            quickQuestions: [],
            // Declared so the config proxy persists them (undeclared keys
            // assigned on the proxy are not written to config.yaml).
            modelBlacklist: {},
            maxTokensMigrated: false,
            historyMigratedToFiles: false,
            agentRoundsMigrated: false,
            networkAssistant: {
                enabled: true,
                vendor: 'juniper',
                variant: 'junos',
                deviceLabel: '',
                osVersion: '',
                site: '',
                role: '',
                includeLastOutput: true,
                allowCommandRun: true,
                dryRunCommandMode: false,
                autoTroubleshootAfterCommand: true,
                allowlistByVariant: {},
                redactSensitiveData: false,
                autoAppendRunbookOutput: false,
                favoriteQuickActionsByVariant: {},
            },
        },
    }

    platformDefaults = {
        [Platform.macOS]: {
            hotkeys: {
                'ai-assistant-toggle': ['⌘-Shift-A'],
                'ai-command-generation': ['⌘-Shift-G'],
                'ai-explain-command': ['⌘-Shift-E'],
            },
        },
    }
}
