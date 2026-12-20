import { DEFAULT_PROFILE_PROVIDERS, defaultProfilesToAdd, isMislabeledOllamaProfile } from '../src/utils/defaultProfiles'

describe('defaultProfilesToAdd', () => {
    it('a new install gets a profile for each local and cloud provider that needs only a key', () => {
        expect(defaultProfilesToAdd(['ollama'], false)).toEqual(['tabby', 'openai', 'anthropic', 'gemini', 'groq'])
        expect(DEFAULT_PROFILE_PROVIDERS).not.toContain('openai-compatible')
        expect(DEFAULT_PROFILE_PROVIDERS).not.toContain('tlink-agentic')
    })

    it('adds only providers with no profile yet', () => {
        expect(defaultProfilesToAdd(['ollama', 'anthropic', 'openai-compatible', 'tabby', 'ollama'], false)).toEqual(['openai', 'gemini', 'groq'])
        expect(defaultProfilesToAdd([...DEFAULT_PROFILE_PROVIDERS], false)).toEqual([])
    })

    it('only once: a default profile the user deleted doesn\'t come back', () => {
        expect(defaultProfilesToAdd(['ollama'], true)).toEqual([])
    })
})

describe('isMislabeledOllamaProfile', () => {
    const ollama = { baseUrl: 'http://localhost:11434/v1', model: 'qwen2.5-coder:3b' }
    const broken = { name: 'OpenAI', provider: 'openai' as const, baseUrl: 'http://localhost:11434/v1', model: 'qwen2.5-coder:3b', apiKey: '' }

    it('finds the "OpenAI" profile a new install got, pointing at Ollama', () => {
        expect(isMislabeledOllamaProfile(broken, ollama)).toBe(true)
        expect(isMislabeledOllamaProfile({ ...broken, baseUrl: 'http://LOCALHOST:11434/' }, ollama)).toBe(true)
    })

    it('leaves any profile the user made or changed alone', () => {
        expect(isMislabeledOllamaProfile({ ...broken, apiKey: 'typed' }, ollama)).toBe(false)
        expect(isMislabeledOllamaProfile({ ...broken, name: 'Work OpenAI' }, ollama)).toBe(false)
        expect(isMislabeledOllamaProfile({ ...broken, baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' }, ollama)).toBe(false)
        expect(isMislabeledOllamaProfile({ ...broken, model: 'llama3.1:8b' }, ollama)).toBe(false)
        expect(isMislabeledOllamaProfile({ ...broken, provider: 'openai-compatible' }, ollama)).toBe(false)
    })
})
