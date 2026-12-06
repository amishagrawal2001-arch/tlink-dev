import * as path from 'path'
import { assistantConfigPaths, sharedProviderConfig } from '../src/utils/sharedProviderConfig'

// The shape the AI Assistant saves in its config.json (keys are fake).
const saved = {
    defaultProvider: 'ollama',
    providers: {
        openai: { enabled: true, apiKey: 'sk-test-openai', model: 'gpt-4-turbo', baseURL: 'https://api.openai.com/v1' },
        ollama: { enabled: true, baseURL: 'http://localhost:11434/v1', model: 'qwen2.5-coder:3b' },
        anthropic: { enabled: false, apiKey: 'sk-ant-test', model: 'claude-sonnet-5-5', baseURL: 'https://api.anthropic.com' },
        'openai-compatible': { enabled: true, apiKey: 'gsk-test', model: 'llama-3.3-70b-versatile', baseURL: 'https://api.groq.com/openai' },
        tabby: { enabled: true, apiKey: 'auth_test', baseURL: 'http://localhost:8080/v1', model: 'Qwen2-1.5B-Instruct' },
    },
}

describe('sharedProviderConfig', () => {
    it('takes the key, model and URL the user saved for the provider', () => {
        expect(sharedProviderConfig(saved, 'openai')).toEqual({ apiKey: 'sk-test-openai', model: 'gpt-4-turbo', baseUrl: 'https://api.openai.com/v1' })
        expect(sharedProviderConfig(saved, 'ollama')).toEqual({ apiKey: '', model: 'qwen2.5-coder:3b', baseUrl: 'http://localhost:11434/v1' })
    })

    it('gives Anthropic and OpenAI-compatible one /v1, as AI Chat appends /messages or /chat/completions', () => {
        expect(sharedProviderConfig(saved, 'anthropic').baseUrl).toBe('https://api.anthropic.com/v1')
        expect(sharedProviderConfig(saved, 'openai-compatible').baseUrl).toBe('https://api.groq.com/openai/v1')
        const doubled = { providers: { anthropic: { baseURL: 'https://api.anthropic.com/v1/v1/' } } }
        expect(sharedProviderConfig(doubled, 'anthropic').baseUrl).toBe('https://api.anthropic.com/v1')
    })

    it('gives Tabby its root URL', () => {
        expect(sharedProviderConfig(saved, 'tabby')).toEqual({ apiKey: 'auth_test', model: 'Qwen2-1.5B-Instruct', baseUrl: 'http://localhost:8080' })
    })

    it('reads the older openaiCompatible key too', () => {
        const older = { providers: { openaiCompatible: { apiKey: 'k', baseURL: 'http://llm.lan:8000/' } } }
        expect(sharedProviderConfig(older, 'openai-compatible')).toEqual({ apiKey: 'k', model: '', baseUrl: 'http://llm.lan:8000/v1' })
    })

    it('is empty for a provider with nothing saved, or no saved file', () => {
        const empty = { apiKey: '', model: '', baseUrl: '' }
        expect(sharedProviderConfig(saved, 'gemini')).toEqual(empty)
        expect(sharedProviderConfig(null, 'openai')).toEqual(empty)
        expect(sharedProviderConfig({ providers: 'nope' }, 'openai')).toEqual(empty)
        expect(sharedProviderConfig({ providers: { openai: { apiKey: 42 } } }, 'openai')).toEqual(empty)
    })
})

describe('assistantConfigPaths', () => {
    it('is this app\'s own folder first, then the folder every copy used to share', () => {
        expect(assistantConfigPaths({ configDir: '/Users/me/Library/Application Support/NexTerm-dev', env: { HOME: '/Users/me' }, cwd: '/cwd' }, path.posix.join)).toEqual([
            '/Users/me/Library/Application Support/NexTerm-dev/ai-assistant/config.json',
            '/Users/me/tlink/plugins/tlink-ai-assistant/data/config.json',
        ])
    })

    it('the shared folder is under %APPDATA% on Windows, else the home folder', () => {
        expect(assistantConfigPaths({ configDir: null, env: { HOME: '/Users/me' }, cwd: '/cwd' }, path.posix.join)).toEqual(['/Users/me/tlink/plugins/tlink-ai-assistant/data/config.json'])
        expect(assistantConfigPaths({ env: { APPDATA: 'C:/Users/me/AppData/Roaming', HOME: 'C:/Users/me' }, cwd: '/cwd' }, path.posix.join))
            .toEqual(['C:/Users/me/AppData/Roaming/tlink/plugins/tlink-ai-assistant/data/config.json'])
    })
})
