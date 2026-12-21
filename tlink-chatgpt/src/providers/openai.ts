/**
 * ChatProviderClient implementation for OpenAI-shape endpoints:
 * OpenAI, Groq, Ollama, OpenAI-compatible, tlink-agentic. They all
 * speak the same /chat/completions wire format and differ only in
 * base URL + auth header shape. One factory, five registrations.
 */

import type {
    ChatProviderClient,
    ChatProviderDeps,
    FetchContext,
} from './chatProvider'
import { CHAT_REQUEST_MAX_RETRIES, CHAT_REQUEST_TIMEOUT_MS, firstByteTimeout } from './constants'
import { filterAndStructureModelsPayload } from './modelsPayload'
import { applyReasoningEffort } from './reasoning'
import { applySamplingParams, isOpenAiReasoningModel } from './openaiParams'
import { assertSecureKeyTransport } from '../utils/keyTransport'

export function createOpenAiProvider (deps: ChatProviderDeps): ChatProviderClient {
    return {
        id: 'openai',

        async complete (settings, onStreamChunk) {
            const redactor = deps.getRedactor(settings)
            const systemPrompt = deps.buildEffectiveSystemPrompt(settings.systemPrompt, redactor)
            const headers: Record<string, string> = {
                'Content-Type': 'application/json',
            }
            if (settings.apiKey) {
                headers.Authorization = `Bearer ${settings.apiKey}`
            }

            const payloadBody: Record<string, any> = {
                model: settings.model,
                stream: true,
                // OpenAI/Groq only emit usage in a streamed response when
                // stream_options.include_usage is true. Ollama and some
                // compatibility shims ignore this field, which is fine.
                stream_options: { include_usage: true },
                messages: deps.buildOpenAiMessages(systemPrompt, redactor),
            }
            applySamplingParams(payloadBody, settings)
            applyReasoningEffort(payloadBody, settings)
            if (settings.provider === 'tlink-agentic') {
                const intent = deps.getAgentIntent()
                if (intent !== 'auto') {
                    payloadBody.intent = intent
                }
            }

            const context: FetchContext = {
                provider: settings.provider,
                model: settings.model,
                baseUrl: settings.baseUrl,
                maxRetries: settings.provider === 'ollama' ? 0 : CHAT_REQUEST_MAX_RETRIES,
                timeoutMs: firstByteTimeout(settings.provider, CHAT_REQUEST_TIMEOUT_MS),
                onStreamChunk,
            }

            const payloadText = await deps.fetchPayload(`${settings.baseUrl}/chat/completions`, {
                method: 'POST',
                headers,
                body: JSON.stringify(payloadBody),
            }, context)

            if (payloadText === null) {
                return null
            }

            try {
                const payload = JSON.parse(payloadText)
                const content = payload?.choices?.[0]?.message?.content ?? payload?.choices?.[0]?.text
                if (typeof content === 'string' && content.trim().length) {
                    return content.trim()
                }
            } catch {
                // fall through to raw text
            }

            return deps.handleRawResponse(payloadText)
        },

        async diagnose (settings) {
            const headers: Record<string, string> = {
                'Content-Type': 'application/json',
            }
            if (settings.apiKey) {
                headers.Authorization = `Bearer ${settings.apiKey}`
            }

            deps.resetLastRequestFailureReason()
            const probe: Record<string, unknown> = {
                model: settings.model,
                stream: false,
                messages: [{ role: 'user', content: 'Reply with the single word OK.' }],
            }
            // A reasoning model spends a 12-token budget thinking and returns nothing.
            const probeTokens = isOpenAiReasoningModel(settings.provider, settings.model) ? 512 : 12
            applySamplingParams(probe, { provider: settings.provider, model: settings.model, maxTokens: probeTokens, temperature: 0 })
            const payloadText = await deps.fetchPayload(`${settings.baseUrl}/chat/completions`, {
                method: 'POST',
                headers,
                body: JSON.stringify(probe),
            }, {
                provider: settings.provider,
                model: settings.model,
                baseUrl: settings.baseUrl,
                maxRetries: 0,
                timeoutMs: 20_000,
                silent: true,
                retry: true,
            })

            if (!payloadText) {
                throw new Error(deps.getLastRequestFailureReason() || 'No response payload returned')
            }

            try {
                const payload = JSON.parse(payloadText)
                const content = payload?.choices?.[0]?.message?.content ?? payload?.choices?.[0]?.text
                if (typeof content === 'string' && content.trim().length) {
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
            const cleanBase = baseUrl.replace(/\/v1$/, '')
            const headers: Record<string, string> = { 'Content-Type': 'application/json' }
            if (apiKey) { headers['Authorization'] = `Bearer ${apiKey}` }
            assertSecureKeyTransport(cleanBase, apiKey)
            const res = await fetch(`${cleanBase}/v1/models`, { method: 'GET', headers })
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

