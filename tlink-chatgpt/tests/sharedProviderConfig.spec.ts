import * as path from 'path'
import { assistantConfigPaths, fieldsForProviderSwitch, keepsTypedBaseUrl, missingApiKeyMessage, modelListSummary, nameAfterProviderSwitch, sharedProviderConfig, shownModelName } from '../src/utils/sharedProviderConfig'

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

describe('fieldsForProviderSwitch', () => {
    const tabby = { defaultModel: 'default', defaultBaseUrl: 'http://localhost:8080' }
    const ollamaDefault = 'http://localhost:11434/v1'
    const signedIn = sharedProviderConfig(saved, 'tabby')

    it('gives a profile switched to Self-hosted AI the server and token saved by signing in', () => {
        expect(fieldsForProviderSwitch({ baseUrl: ollamaDefault, previousDefaultBaseUrl: ollamaDefault, keepTyped: true }, tabby, signedIn))
            .toEqual({ apiKey: 'auth_test', model: 'Qwen2-1.5B-Instruct', baseUrl: 'http://localhost:8080' })
        const elsewhere = { apiKey: 'auth_test', model: '', baseUrl: 'http://ai.lan:8091' }
        expect(fieldsForProviderSwitch({ baseUrl: '', previousDefaultBaseUrl: ollamaDefault, keepTyped: true }, tabby, elsewhere))
            .toEqual({ apiKey: 'auth_test', model: 'default', baseUrl: 'http://ai.lan:8091' })
    })

    it('keeps a URL the user typed, and then sends the saved token only to its own server', () => {
        expect(fieldsForProviderSwitch({ baseUrl: 'http://other.lan:8080', previousDefaultBaseUrl: ollamaDefault, keepTyped: true }, tabby, signedIn))
            .toEqual({ apiKey: '', model: 'Qwen2-1.5B-Instruct', baseUrl: 'http://other.lan:8080' })
        expect(fieldsForProviderSwitch({ baseUrl: 'http://localhost:8080/v1/', previousDefaultBaseUrl: ollamaDefault, keepTyped: true }, tabby, signedIn).apiKey).toBe('auth_test')
    })

    it('treats the old provider\'s default URL, with or without /v1, as not typed', () => {
        expect(fieldsForProviderSwitch({ baseUrl: 'http://localhost:11434', previousDefaultBaseUrl: ollamaDefault, keepTyped: true }, tabby, signedIn).baseUrl).toBe('http://localhost:8080')
        expect(fieldsForProviderSwitch({ baseUrl: 'HTTP://LOCALHOST:11434/v1/', previousDefaultBaseUrl: ollamaDefault, keepTyped: true }, tabby, signedIn).baseUrl).toBe('http://localhost:8080')
    })

    it('leaves a URL behind when it isn\'t kept: a Self-hosted AI server\'s URL doesn\'t follow the profile to OpenAI or Ollama', () => {
        const openai = { defaultModel: 'gpt-4o-mini', defaultBaseUrl: 'https://api.openai.com/v1' }
        const fromServer = { baseUrl: 'http://localhost:8091', previousDefaultBaseUrl: 'http://localhost:8080', keepTyped: false }
        expect(fieldsForProviderSwitch(fromServer, openai, sharedProviderConfig(null, 'openai')))
            .toEqual({ apiKey: '', model: 'gpt-4o-mini', baseUrl: 'https://api.openai.com/v1' })
        const ollama = { defaultModel: 'llama3.1:8b', defaultBaseUrl: ollamaDefault }
        expect(fieldsForProviderSwitch(fromServer, ollama, sharedProviderConfig(null, 'ollama')).baseUrl).toBe(ollamaDefault)
    })

    it('falls back to the provider\'s defaults, with no key, when nothing is saved for it', () => {
        expect(fieldsForProviderSwitch({ baseUrl: ollamaDefault, previousDefaultBaseUrl: ollamaDefault, keepTyped: true }, tabby, sharedProviderConfig(null, 'tabby')))
            .toEqual({ apiKey: '', model: 'default', baseUrl: 'http://localhost:8080' })
    })
})

describe('nameAfterProviderSwitch', () => {
    const labels = { previous: 'Ollama (Local)', next: 'Self-hosted AI' }
    const taken = new Set(['Self-hosted AI'])
    const unique = (base: string) => taken.has(base) ? `${base} 2` : base

    it('renames a profile still called what the app named it for the old provider', () => {
        expect(nameAfterProviderSwitch('Ollama (Local)', labels, base => base)).toBe('Self-hosted AI')
        expect(nameAfterProviderSwitch('Ollama (Local) 3', labels, base => base)).toBe('Self-hosted AI')
        expect(nameAfterProviderSwitch('Ollama (Local) 3', labels, unique)).toBe('Self-hosted AI 2')
        expect(nameAfterProviderSwitch('  ', labels, base => base)).toBe('Self-hosted AI')
    })

    it('keeps a name the user chose', () => {
        expect(nameAfterProviderSwitch('Lab server', labels, base => base)).toBe('Lab server')
        expect(nameAfterProviderSwitch('Ollama (Local) fast', labels, base => base)).toBe('Ollama (Local) fast')
        expect(nameAfterProviderSwitch('Ollama XLocalX', labels, base => base)).toBe('Ollama XLocalX')
    })
})

describe('keepsTypedBaseUrl', () => {
    it('keeps a typed URL only between providers that reach the same kind of server', () => {
        expect(keepsTypedBaseUrl('tabby', 'tabby')).toBe(true)
        expect(keepsTypedBaseUrl('ollama', 'openai-compatible')).toBe(true)
        expect(keepsTypedBaseUrl('tabby', 'openai-compatible')).toBe(true)
        expect(keepsTypedBaseUrl('openai-compatible', 'openai')).toBe(true)
        for (const [from, to] of [['tabby', 'openai'], ['tabby', 'anthropic'], ['tabby', 'ollama'], ['ollama', 'tabby'], ['ollama', 'openai'], ['openai', 'anthropic'], ['openai-compatible', 'ollama'], ['groq', 'gemini']] as const) {
            expect(keepsTypedBaseUrl(from, to)).toBe(false)
        }
    })
})

describe('modelListSummary', () => {
    const empty = { ollamaInstalled: [], remote: [], known: [], selfHostedChatModel: '' }

    it('Ollama: the models installed on its server, open without a click', () => {
        expect(modelListSummary('ollama', { ...empty, ollamaInstalled: ['gemma4:latest', 'llama3.1:8b', 'qwen2.5-coder:3b'] }))
            .toEqual({ names: ['gemma4:latest', 'llama3.1:8b', 'qwen2.5-coder:3b'], label: '3 models installed on this Ollama server', source: '', openByDefault: true })
        expect(modelListSummary('ollama', { ...empty, ollamaInstalled: ['llama3.1:8b'] }).label).toBe('1 model installed on this Ollama server')
        expect(modelListSummary('ollama', empty).names).toEqual([])
    })

    it('Self-hosted AI: the one chat model the server runs, from the model list or its health check', () => {
        expect(modelListSummary('tabby', { ...empty, remote: ['Qwen2-1.5B-Instruct'] }))
            .toEqual({ names: ['Qwen2-1.5B-Instruct'], label: '1 chat model on the AI server', source: '', openByDefault: true })
        expect(modelListSummary('tabby', { ...empty, selfHostedChatModel: 'Qwen2-1.5B-Instruct' }).names).toEqual(['Qwen2-1.5B-Instruct'])
        expect(modelListSummary('tabby', empty).names).toEqual([])
    })

    it('cloud providers: the live list when loaded, else the built-in one, closed until clicked', () => {
        expect(modelListSummary('anthropic', { ...empty, known: ['claude-opus-5-5', 'claude-sonnet-5-5'] }))
            .toEqual({ names: ['claude-opus-5-5', 'claude-sonnet-5-5'], label: '2 suggested models', source: 'known', openByDefault: false })
        expect(modelListSummary('openai', { ...empty, remote: ['gpt-4o'], known: ['gpt-4o', 'gpt-4o-mini'] }))
            .toEqual({ names: ['gpt-4o'], label: '1 suggested model', source: 'live', openByDefault: false })
        expect(modelListSummary('openai-compatible', empty)).toEqual({ names: [], label: '0 suggested models', source: '', openByDefault: false })
    })
})

describe('shownModelName', () => {
    it('names the Self-hosted AI server\'s chat model instead of "default", once known', () => {
        expect(shownModelName('tabby', 'default', 'TabbyML/Qwen2-1.5B-Instruct')).toBe('Qwen2-1.5B-Instruct')
        expect(shownModelName('tabby', '', 'Qwen2-1.5B-Instruct')).toBe('Qwen2-1.5B-Instruct')
        expect(shownModelName('tabby', 'default', '')).toBe('default')
        expect(shownModelName('tabby', 'Qwen2.5-Coder-7B-Instruct', 'Qwen2-1.5B-Instruct')).toBe('Qwen2.5-Coder-7B-Instruct')
        expect(shownModelName('ollama', 'default', 'Qwen2-1.5B-Instruct')).toBe('default')
    })
})

describe('missingApiKeyMessage', () => {
    it('says where the key goes', () => {
        expect(missingApiKeyMessage('Anthropic', 'ANTHROPIC')).toBe('Anthropic needs an API key. Add it in this chat\'s settings (Provider → API key), or set ANTHROPIC_API_KEY.')
    })
})
