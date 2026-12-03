/**
 * Minimal in-memory `ChatProviderDeps` stand-in for provider unit
 * tests. Every callback is pure and deterministic — tests set the
 * intended fetchPayload return/throw via `setFetchPayloadResult`,
 * then assert against the recorded URL/init/context afterwards.
 *
 * No Angular, no component, no network.
 */

import type {
    ChatProviderDeps,
    FetchContext,
    Redactor,
} from '../../src/providers/chatProvider'
import type { EffectiveChatSettings } from '../../src/types/chat'

export interface FetchPayloadCall {
    url: string
    init: RequestInit
    context?: FetchContext
}

export interface StubDeps {
    deps: ChatProviderDeps
    /** URL, init and context captured by the last fetchPayload call. */
    calls: FetchPayloadCall[]
    /** Configure what the next fetchPayload call returns. */
    setFetchPayloadResult: (value: string | null) => void
    /** Configure fetchPayload to throw (e.g. network error). */
    setFetchPayloadError: (err: Error) => void
    /** Seed the "last failure reason" slot read by diagnose() paths. */
    setFailureReason: (reason: string) => void
    /** Supply the normalized agent intent getAgentIntent() returns. */
    setAgentIntent: (intent: string) => void
    /** Set the blacklist for a specific provider id. */
    setBlacklist: (provider: string, ids: string[]) => void
    /** Supply a redactor (default: undefined — no redaction). */
    setRedactor: (redactor: Redactor | undefined) => void
    /** Supply the conversation history history (default: single user turn). */
    setHistory: (history: { role: string, content: string }[]) => void
}

export function createStubDeps (opts?: {
    history?: { role: string, content: string }[]
    agentIntent?: string
}): StubDeps {
    const calls: FetchPayloadCall[] = []
    let nextResult: string | null = ''
    let nextError: Error | null = null
    let failureReason = ''
    let agentIntent = opts?.agentIntent ?? 'auto'
    let history = opts?.history ?? [{ role: 'user', content: 'hello' }]
    let redactor: Redactor | undefined
    const blacklist: Record<string, string[]> = {}

    const deps: ChatProviderDeps = {
        getRedactor: () => redactor,
        // Mirrors the component's buildEffectiveSystemPrompt: when
        // a redactor is active it is applied to the system prompt
        // too, not only to the messages array. Tests rely on this.
        buildEffectiveSystemPrompt: (systemPrompt, red) => red ? red(systemPrompt) : systemPrompt,
        buildOpenAiMessages: (systemPrompt, red) => [
            ...(systemPrompt ? [{ role: 'system', content: red ? red(systemPrompt) : systemPrompt }] : []),
            ...history.map(m => ({ role: m.role, content: red ? red(m.content) : m.content })),
        ],
        buildGeminiContents: (red) => history.map(m => ({
            role: m.role === 'assistant' ? 'model' : 'user',
            parts: [{ text: red ? red(m.content) : m.content }],
        })),
        getConversationHistory: () => history,
        getAgentIntent: () => agentIntent,
        fetchPayload: async (url, init, context) => {
            calls.push({ url, init, context })
            if (nextError) {
                const err = nextError
                nextError = null
                throw err
            }
            return nextResult
        },
        getLastRequestFailureReason: () => failureReason,
        resetLastRequestFailureReason: () => { failureReason = '' },
        handleRawResponse: (payloadText) => payloadText, // identity: preserves raw text for assertions
        getModelBlacklist: (provider) => blacklist[provider] ?? [],
    }

    return {
        deps,
        calls,
        setFetchPayloadResult: (value) => { nextResult = value },
        setFetchPayloadError: (err) => { nextError = err },
        setFailureReason: (reason) => { failureReason = reason },
        setAgentIntent: (intent) => { agentIntent = intent },
        setBlacklist: (provider, ids) => { blacklist[provider] = ids },
        setRedactor: (red) => { redactor = red },
        setHistory: (hist) => { history = hist },
    }
}

export function settings (overrides: Partial<EffectiveChatSettings>): EffectiveChatSettings {
    return {
        provider: 'openai',
        providerLabel: 'OpenAI',
        profileName: 'test',
        apiKey: 'sk-test',
        model: 'gpt-4o-mini',
        baseUrl: 'https://api.openai.com/v1',
        systemPrompt: '',
        temperature: 0.2,
        maxTokens: 2048,
        reasoningEffort: '',
        apiKeyRequired: true,
        ...overrides,
    }
}
