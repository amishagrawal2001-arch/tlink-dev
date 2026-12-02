/**
 * ChatProvider contract for the AI chat tab.
 *
 * Today's chat tab inlines per-provider logic across three switch
 * statements — one for completions, one for Test Connection, one for
 * the /v1/models probe. Adding a new provider means touching ~10
 * call sites. This interface replaces the switches with a single
 * dispatch lookup.
 *
 * Phase 1 (this commit): the component builds the dispatch table from
 * references to its own private methods, so no logic moves. The
 * switch statements collapse to table lookups; adding a provider now
 * requires a new row in the table + 3 methods on the component.
 *
 * Phase 2 (deferred): move each implementation into its own file
 * under `src/providers/<provider>.ts` by passing a
 * `ChatProviderDeps` context bundle to the methods instead of
 * `this`-binding. Doing this today without the test coverage to
 * prove the move was behaviour-preserving would be reckless on code
 * that just absorbed ~75 commits of bug fixes.
 */

import type { EffectiveChatSettings } from '../types/chat'

export interface ProviderModelsResult {
    /** List of chat-capable model ids, sorted. Empty when the probe
     *  is not supported for this provider (e.g. Gemini). */
    models: string[]
    /** Optional per-id metadata (context window, owner, max out). */
    meta?: Record<string, { context?: number, maxOut?: number, ownedBy?: string }>
    /** Non-empty when the probe is unsupported or failed; the caller
     *  surfaces it to the Model-picker error row. */
    error?: string
}

export interface ChatProviderClient {
    /** Provider id ('openai', 'anthropic', 'groq', 'ollama', ...). */
    readonly id: string

    /** Send a chat request. Streams via onStreamChunk when the
     *  provider supports it. Returns the final text, or null when the
     *  request was cancelled / fully failed (caller already surfaced
     *  the error via notifications). */
    complete: (
        settings: EffectiveChatSettings,
        onStreamChunk?: (content: string) => void,
    ) => Promise<string | null>

    /** One-shot diagnostic ping. Returns a short "Connection OK ..."
     *  string on success, or throws Error with a user-facing message. */
    diagnose: (settings: EffectiveChatSettings) => Promise<string>

    /** Probe the provider's /models endpoint (or equivalent). Returns
     *  models + metadata, or an `error` field when the probe is
     *  unsupported or failed. Must not throw. */
    listModels: (settings: EffectiveChatSettings) => Promise<ProviderModelsResult>
}

// eslint-disable-next-line @typescript-eslint/no-type-alias
export type ChatProviderRegistry = Record<string, ChatProviderClient>
