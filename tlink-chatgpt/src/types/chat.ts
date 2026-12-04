/**
 * Shared chat-tab types. Lives in its own file so modules under
 * src/providers/ can import them without pulling in the whole
 * ChatTabComponent (which would create a circular dep: component →
 * providers → component).
 */

export type ChatProvider =
    | 'openai'
    | 'openai-compatible'
    | 'groq'
    | 'anthropic'
    | 'gemini'
    | 'ollama'
    | 'tlink-agentic'
    | 'tabby'

/** '' = not sent; the provider's default applies (medium for gpt-oss). */
export type ReasoningEffort = '' | 'low' | 'medium' | 'high'

export interface EffectiveChatSettings {
    provider: ChatProvider
    providerLabel: string
    profileName: string
    apiKey: string
    model: string
    baseUrl: string
    systemPrompt: string
    temperature: number
    maxTokens: number
    reasoningEffort: ReasoningEffort
    apiKeyRequired: boolean
}
