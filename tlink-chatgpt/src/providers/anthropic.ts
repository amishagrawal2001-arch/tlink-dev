/**
 * ChatProviderClient implementation for Anthropic (claude-*).
 *
 * The 2026-10-21 /v1/messages API differs from the OpenAI shape in
 * three load-bearing ways:
 *   1. auth is `x-api-key` + `anthropic-version`, not Bearer
 *   2. a renderer-process call needs `anthropic-dangerous-direct-
 *      browser-access: true` or the server silently 403s
 *   3. the request payload rejects `temperature`
 *      ("Extra inputs are not permitted"), so this file does NOT
 *      forward settings.temperature even though the type carries it
 *   4. streamed output comes back as `text_delta` SSE events, not
 *      `choices[].delta.content`
 */

import type {
    ChatProviderClient,
    ChatProviderDeps,
} from './chatProvider'
import { CHAT_REQUEST_MAX_RETRIES, CHAT_REQUEST_TIMEOUT_MS } from './constants'
import { filterAndStructureModelsPayload } from './modelsPayload'
import { assertSecureKeyTransport } from '../utils/keyTransport'

const ANTHROPIC_VERSION = '2026-10-21'
const ANTHROPIC_BROWSER_HEADER = 'anthropic-dangerous-direct-browser-access'

export function anthropicHeaders (apiKey: string): Record<string, string> {
    return {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': ANTHROPIC_VERSION,
        [ANTHROPIC_BROWSER_HEADER]: 'true',
    }
}

export function createAnthropicProvider (deps: ChatProviderDeps): ChatProviderClient {
    return {
        id: 'anthropic',

        async complete (settings, onStreamChunk) {
            const redactor = deps.getRedactor(settings)
            const systemPrompt = deps.buildEffectiveSystemPrompt(settings.systemPrompt, redactor)
            const payloadText = await deps.fetchPayload(`${settings.baseUrl}/messages`, {
                method: 'POST',
                headers: anthropicHeaders(settings.apiKey),
                body: JSON.stringify({
                    // Anthropic's 2026-10-21 /v1/messages rejects
                    // temperature outright ("Extra inputs are not
                    // permitted"), so it is dropped here even though
                    // EffectiveChatSettings carries one. stream:true
                    // turns the reply into SSE text_delta events,
                    // which readEventStream handles alongside the
                    // OpenAI shape.
                    model: settings.model,
                    max_tokens: settings.maxTokens,
                    stream: true,
                    system: systemPrompt || undefined,
                    messages: deps.getConversationHistory().map(message => ({
                        role: message.role,
                        content: redactor ? redactor(message.content) : message.content,
                    })),
                }),
            }, {
                provider: settings.provider,
                model: settings.model,
                baseUrl: settings.baseUrl,
                maxRetries: CHAT_REQUEST_MAX_RETRIES,
                timeoutMs: CHAT_REQUEST_TIMEOUT_MS,
                onStreamChunk,
            })

            if (payloadText === null) {
                return null
            }

            // Streamed path: payloadText is the concatenated
            // text_delta output accumulated by readEventStream, not a
            // JSON envelope.
            const trimmedStream = payloadText.trim()
            if (trimmedStream.length && !trimmedStream.startsWith('{')) {
                return trimmedStream
            }

            // Empty streamed output means the budget never produced
            // visible text — almost always the thinking-exhaust case
            // on opus-5-5/sonnet-5-5. Surface the "raise Max Tokens"
            // hint instead of silently dropping the turn.
            if (!trimmedStream.length) {
                return `The model used all ${settings.maxTokens} output tokens on internal reasoning and didn't produce a visible reply. Raise **Max Tokens** in Settings → Generation (try 4096+) and resend.`
            }

            // Non-streamed fallback (or whole-JSON body that slipped
            // through). Same parsing as before.
            try {
                const payload = JSON.parse(payloadText)
                const parts = Array.isArray(payload?.content) ? payload.content : []
                const text = parts
                    .filter((part: { type?: string }) => part.type === 'text')
                    .map((part: { text?: string }) => part.text)
                    .filter((part: string | undefined) => typeof part === 'string' && part.trim().length)
                    .join('\n')

                if (text.trim().length) {
                    return text.trim()
                }

                const stopReason = typeof payload?.stop_reason === 'string' ? payload.stop_reason : ''
                const hadThinking = parts.some((part: { type?: string }) => part.type === 'thinking')
                if (hadThinking && stopReason === 'max_tokens') {
                    return `The model used all ${settings.maxTokens} output tokens on internal reasoning and didn't produce a visible reply. Raise **Max Tokens** in Settings → Generation (try 4096+) and resend.`
                }
                if (stopReason === 'max_tokens') {
                    return `Response was cut off at ${settings.maxTokens} tokens. Raise **Max Tokens** in Settings → Generation and resend.`
                }
            } catch {
                // fall through to raw text
            }

            return deps.handleRawResponse(payloadText)
        },

        async diagnose (settings) {
            deps.resetLastRequestFailureReason()
            const payloadText = await deps.fetchPayload(`${settings.baseUrl}/messages`, {
                method: 'POST',
                headers: anthropicHeaders(settings.apiKey),
                body: JSON.stringify({
                    model: settings.model,
                    max_tokens: 12,
                    messages: [{ role: 'user', content: 'Reply with the single word OK.' }],
                }),
            }, {
                provider: settings.provider,
                model: settings.model,
                baseUrl: settings.baseUrl,
                maxRetries: 0,
                timeoutMs: 20_000,
                silent: true,
            })

            if (!payloadText) {
                throw new Error(deps.getLastRequestFailureReason() || 'No response payload returned')
            }

            try {
                const payload = JSON.parse(payloadText)
                const text = Array.isArray(payload?.content)
                    ? payload.content
                        .map((part: { text?: string }) => part.text)
                        .filter((part: string | undefined) => typeof part === 'string' && part.trim().length)
                        .join('\n')
                    : ''
                if (text.trim().length) {
                    return `Connection OK (${settings.providerLabel}, model ${settings.model})`
                }
            } catch {
                // fall through
            }

            throw new Error('Provider responded without usable content')
        },

        async listModels (settings) {
            const baseUrl = settings.baseUrl.trim().replace(/\/+$/, '')
            const apiKey = settings.apiKey.trim()
            if (!apiKey) { return { models: [], error: 'Enter an API key to load models.' } }
            const rootBase = baseUrl.replace(/\/v1$/, '')
            assertSecureKeyTransport(rootBase, apiKey)
            const res = await fetch(`${rootBase}/v1/models`, {
                method: 'GET',
                headers: anthropicHeaders(apiKey),
            })
            if (!res.ok) {
                const text = await res.text()
                throw new Error(`HTTP ${res.status}: ${text.substring(0, 200)}`)
            }
            const data = await res.json()
            return filterAndStructureModelsPayload(
                settings.provider,
                data,
                deps.getModelBlacklist(settings.provider),
            )
        },
    }
}
