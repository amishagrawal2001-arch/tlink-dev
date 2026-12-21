import { ChatProvider } from '../types/chat'

/**
 * The providers AI Chat keeps a ready profile for, with each provider's own
 * URL and current model: the local ones work as they are, a cloud one once
 * its API key is in. Not OpenAI-compatible (it needs the user's own server
 * URL) or NexTerm Agentic (a proxy server the user runs themselves).
 */
export const DEFAULT_PROFILE_PROVIDERS: readonly ChatProvider[] = ['ollama', 'tabby', 'openai', 'anthropic', 'gemini', 'groq']

/**
 * The default profiles to add: one for each provider above that has no
 * profile yet. Only once (`added`), so a default profile the user deletes
 * doesn't come back.
 */
export function defaultProfilesToAdd (existing: readonly ChatProvider[], added: boolean): ChatProvider[] {
    return added ? [] : DEFAULT_PROFILE_PROVIDERS.filter(provider => !existing.includes(provider))
}

/**
 * The profile a new install got from 2026-12-02 until this fix: the
 * untouched settings were taken for settings from before profiles, so the
 * first profile was "OpenAI" pointing at Ollama (its URL and default model,
 * no key) and asked for an OpenAI API key. Such a profile is an Ollama one.
 */
export function isMislabeledOllamaProfile (
    profile: { name: string, provider: ChatProvider, baseUrl: string, model: string, apiKey: string },
    ollama: { baseUrl: string, model: string },
): boolean {
    const server = (url: string) => url.trim().replace(/\/+$/, '').replace(/\/v1$/i, '').toLowerCase()
    return profile.provider === 'openai'
        && profile.name.trim() === 'OpenAI'
        && !profile.apiKey.trim()
        && server(profile.baseUrl) === server(ollama.baseUrl)
        && profile.model.trim() === ollama.model
}
