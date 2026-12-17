/**
 * ChatProvider contract for the AI chat tab.
 *
 * Phase 1 built the dispatch table from references to the
 * component's private per-provider methods, so no logic moved.
 * Phase 2 (this commit) moves each implementation into its own
 * file under `src/providers/<provider>.ts`, invoked through a
 * `ChatProviderDeps` context bundle in place of `this`-binding.
 * The component builds the deps once in `buildProviderDeps()`
 * and passes it to each factory from `buildProviderRegistry`.
 *
 * Adding a new provider:
 *   1. add its id to the ChatProvider union + ProviderDefinition
 *      table in chatTab.component.ts
 *   2. implement `create<Name>Provider(deps)` in
 *      `src/providers/<name>.ts`
 *   3. wire it in `buildProviderRegistry`
 */

import type { ChatProvider, EffectiveChatSettings } from '../types/chat'

/** Redactor applied to every string sent to a provider before the
 *  wire call — swaps terminal passwords / emails / IPs from the
 *  Target Terminal for placeholders. Optional per-settings. */
export type Redactor = (value: string) => string

/** Options the component's `fetchPayload` understands. Re-exported
 *  here so provider files can import it without a circular dep
 *  through the component. */
export interface FetchContext {
    provider: ChatProvider
    model: string
    baseUrl: string
    retry?: boolean
    timeoutMs?: number
    maxRetries?: number
    silent?: boolean
    onStreamChunk?: (content: string) => void
    /** Every parsed event of a streamed response. */
    onStreamEvent?: (payload: unknown) => void
    /** A request attempt is starting (the first one, or a retry). */
    onAttempt?: () => void
    /**
     * A clearer message for an HTTP error than the raw body, e.g. "add
     * your Tabby token" for a 401. Undefined keeps the default handling.
     */
    describeHttpError?: (status: number, body: string) => string | undefined
}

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

/**
 * Everything a provider implementation needs from its host (the
 * chat component). Passed once to each `create<Name>Provider`
 * factory. Keeping this interface narrow makes provider files
 * testable in isolation — a unit test supplies a plain object with
 * these callbacks, no Angular DI, no Tabby plugin graph.
 */
export interface ChatProviderDeps {
    /** Resolve a Redactor for these settings (profile-scoped) or
     *  undefined when no redaction is active. */
    getRedactor: (settings: EffectiveChatSettings) => Redactor | undefined

    /** Compose the final system prompt (user text + variable
     *  substitution + redaction). */
    buildEffectiveSystemPrompt: (systemPrompt: string, redactor?: Redactor) => string

    /** Conversation history in OpenAI wire format, with the system
     *  prompt prepended when non-empty. */
    buildOpenAiMessages: (
        systemPrompt: string,
        redactor?: Redactor,
    ) => { role: string, content: string }[]

    /** Conversation history in Gemini's `contents[]` wire format
     *  (role mapped 'assistant' → 'model'). */
    buildGeminiContents: (
        redactor?: Redactor,
    ) => { role: string, parts: { text: string }[] }[]

    /** Raw conversation history (user/assistant turns only). Used
     *  by Anthropic, whose /messages shape mirrors it 1:1. */
    getConversationHistory: () => { role: string, content: string }[]

    /** Already-normalized agent intent for this turn. Only used by
     *  the OpenAI-shape client when settings.provider is
     *  'tlink-agentic'; other providers ignore it. */
    getAgentIntent: () => string

    /** Component's own fetch wrapper: retries + timeout + SSE
     *  streaming. Writes failure reasons into the shared slot. */
    fetchPayload: (
        url: string,
        init: RequestInit,
        context?: FetchContext,
    ) => Promise<string | null>

    /** Read the last failure reason captured by fetchPayload. Used
     *  by diagnose() paths that need a message to throw. */
    getLastRequestFailureReason: () => string

    /** Clear the failure-reason slot before starting a diagnose
     *  call, so a stale reason from a prior attempt doesn't bleed
     *  into this one's thrown error. */
    resetLastRequestFailureReason: () => void

    /** Last-resort "the payload isn't JSON or had no usable text"
     *  handler. Component's implementation renders a snippet as an
     *  error message; `emptyProblem` replaces the generic one for an
     *  empty reply. */
    handleRawResponse: (payloadText: string, emptyProblem?: string) => string | null

    /** Per-provider persisted blacklist of model ids. Used by the
     *  models-payload filter to drop terms-locked or decommissioned
     *  ids on the way out. */
    getModelBlacklist: (provider: string) => string[]
}

// eslint-disable-next-line @typescript-eslint/no-type-alias
export type ChatProviderRegistry = Record<string, ChatProviderClient>
