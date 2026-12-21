import { ConfigProvider, Platform } from 'tlink-core'

// Keep this aligned with the AI Sidebar plugin's default (tlink-ai-assistant).
// Users commonly run both plugins and are confused when each defaults to a
// different model they then have to pull separately.
const DEFAULT_MODEL = 'qwen2.5-coder:3b'
// The same as chatTab.component.ts: with a different value here, the
// untouched settings of a new install looked like settings from before
// profiles (hasLegacyProfileData) and became a broken "OpenAI" profile.
const DEFAULT_MAX_TOKENS = 2048
const DEFAULT_TEMPERATURE = 0.2

/** @hidden */
export class ChatGPTConfigProvider extends ConfigProvider {
    // Encrypted for this computer in config.yaml (tlink-core secrets.ts).
    secretPaths = [
        'chatgpt.apiKey',
        'chatgpt.profiles.*.apiKey',
        'chatgpt.mcp.servers.*.headers.*',
        'chatgpt.mcp.servers.*.env.*',
        'chatgpt.mcp.removedServers.*.headers.*',
        'chatgpt.mcp.removedServers.*.env.*',
    ]

    defaults = {
        // Ids kept from the AI Assistant plugin (custom bindings carry over).
        // Its defaults collided: Ctrl-Shift-E is the profile selector and
        // Ctrl-Shift-A the terminal's Select all, so those never fired.
        hotkeys: {
            'ai-assistant-toggle': ['Ctrl-Shift-O'],
            'ai-command-generation': ['Ctrl-Shift-G'],
            'ai-explain-command': ['Ctrl-Shift-X'],
        },
        chatgpt: {
            // MCP servers whose tools Agent mode can use (Settings → MCP).
            mcp: {
                servers: [],
                // Settings → MCP, Recently removed: the last few, to restore.
                removedServers: [],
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
                autoDisabled: false,
                allowConfigChanges: false,
                commitConfirmMinutes: 10,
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
            // Set once the default profiles (defaultProfiles.ts) were added.
            defaultProfilesAdded: false,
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
                // ⌘-Shift-E is Switch profile on macOS.
                'ai-assistant-toggle': ['⌘-Shift-A'],
                'ai-command-generation': ['⌘-Shift-G'],
                'ai-explain-command': ['⌘-Shift-X'],
            },
        },
    }
}
