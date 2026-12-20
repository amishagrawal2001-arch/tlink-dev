/**
 * ChatProviderClient implementation for Google Gemini
 * (generateContent REST API, no streaming surface).
 *
 * Differences vs. the OpenAI shape:
 *   - auth is `?key=<apiKey>` in the URL, not a header
 *   - model id is part of the path: /models/<id>:generateContent
 *   - request body is `contents[]` + `generationConfig` instead of
 *     `messages[]` + top-level temperature/max_tokens
 *   - roles are 'user' / 'model' (not 'assistant')
 *   - listModels: no /models endpoint this chat tab can speak, so
 *     return the "enter manually" hint
 */

import type {
    ChatProviderClient,
    ChatProviderDeps,
} from './chatProvider'
import { CHAT_NONSTREAM_TIMEOUT_MS, CHAT_REQUEST_MAX_RETRIES } from './constants'

export function createGeminiProvider (deps: ChatProviderDeps): ChatProviderClient {
    return {
        id: 'gemini',

        async complete (settings) {
            const redactor = deps.getRedactor(settings)
            const systemPrompt = deps.buildEffectiveSystemPrompt(settings.systemPrompt, redactor)
            const queryKey = settings.apiKey ? `?key=${encodeURIComponent(settings.apiKey)}` : ''
            const url = `${settings.baseUrl}/models/${encodeURIComponent(settings.model)}:generateContent${queryKey}`

            const payloadText = await deps.fetchPayload(url, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({
                    contents: deps.buildGeminiContents(redactor),
                    generationConfig: {
                        temperature: settings.temperature,
                        maxOutputTokens: settings.maxTokens,
                    },
                    systemInstruction: systemPrompt
                        ? { parts: [{ text: systemPrompt }] }
                        : undefined,
                }),
            }, {
                provider: settings.provider,
                model: settings.model,
                baseUrl: settings.baseUrl,
                maxRetries: CHAT_REQUEST_MAX_RETRIES,
                // generateContent is not streamed: headers arrive only after the whole reply.
                timeoutMs: CHAT_NONSTREAM_TIMEOUT_MS,
            })

            if (payloadText === null) {
                return null
            }

            try {
                const payload = JSON.parse(payloadText)
                const parts = payload?.candidates?.[0]?.content?.parts
                const text = Array.isArray(parts)
                    ? parts
                        .map((part: { text?: string }) => part.text)
                        .filter((part: string | undefined) => typeof part === 'string' && part.trim().length)
                        .join('')
                    : ''

                if (text.trim().length) {
                    return text.trim()
                }
            } catch {
                // fall through to raw text
            }

            return deps.handleRawResponse(payloadText)
        },

        async diagnose (settings) {
            const queryKey = settings.apiKey ? `?key=${encodeURIComponent(settings.apiKey)}` : ''
            const url = `${settings.baseUrl}/models/${encodeURIComponent(settings.model)}:generateContent${queryKey}`
            deps.resetLastRequestFailureReason()
            const payloadText = await deps.fetchPayload(url, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({
                    contents: [{ role: 'user', parts: [{ text: 'Reply with the single word OK.' }] }],
                    generationConfig: {
                        temperature: 0,
                        maxOutputTokens: 12,
                    },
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
                const parts = payload?.candidates?.[0]?.content?.parts
                const text = Array.isArray(parts)
                    ? parts
                        .map((part: { text?: string }) => part.text)
                        .filter((part: string | undefined) => typeof part === 'string' && part.trim().length)
                        .join('')
                    : ''
                if (text.trim().length) {
                    return `Connection OK (${settings.providerLabel}, model ${settings.model})`
                }
            } catch {
                // fall through
            }

            throw new Error('Provider responded without usable content')
        },

        async listModels () {
            // Gemini doesn't expose a stable /models endpoint the
            // chat tab can speak — return the "enter manually" hint.
            return {
                models: [],
                error: 'Model list not available for Gemini — enter the model id manually (e.g. gemini-3.8-flash).',
            }
        },
    }
}
