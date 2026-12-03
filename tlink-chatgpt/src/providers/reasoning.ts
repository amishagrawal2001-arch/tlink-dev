import type { ChatProvider, EffectiveChatSettings, ReasoningEffort } from '../types/chat'

export const REASONING_EFFORT_LEVELS: readonly Exclude<ReasoningEffort, ''>[] = ['low', 'medium', 'high']

// Providers that speak the OpenAI /chat/completions dialect, where gpt-oss
// is served with a `reasoning_effort` request field (Groq, Ollama, vLLM,
// LM Studio, OpenAI-compatible gateways).
const OPENAI_DIALECT = new Set<ChatProvider>(['openai', 'openai-compatible', 'groq', 'ollama', 'tlink-agentic'])

/** gpt-oss models (`openai/gpt-oss-20b`, `gpt-oss:120b`, …) accept low/medium/high. */
export function supportsReasoningEffort (provider: ChatProvider, model: string): boolean {
    return OPENAI_DIALECT.has(provider) && /gpt-oss/i.test(model)
}

export function normalizeReasoningEffort (value: unknown): ReasoningEffort {
    const normalized = typeof value === 'string' ? value.trim().toLowerCase() : ''
    return (REASONING_EFFORT_LEVELS as readonly string[]).includes(normalized) ? normalized as ReasoningEffort : ''
}

/**
 * Add `reasoning_effort` to a chat request body when the user picked a level
 * and the model supports it. Left out otherwise, so "Default" means the
 * provider's own default and servers that don't know the field never see it.
 */
export function applyReasoningEffort (body: Record<string, unknown>, settings: EffectiveChatSettings): void {
    if (settings.reasoningEffort && supportsReasoningEffort(settings.provider, settings.model)) {
        body.reasoning_effort = settings.reasoningEffort
    }
}
