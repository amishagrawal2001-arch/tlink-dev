/**
 * ChatProviderClient for a self-hosted Tabby server (TabbyML).
 *
 * Tabby speaks OpenAI's chat-completions format at /v1/chat/completions
 * and answers with the chat model it was started with. Since Tabby 0.11,
 * once an admin account exists every route (/v1/health included) needs the
 * API token from the Tabby web page, and a 401 means "running, needs a
 * token". This provider says so instead of showing a bare 401.
 */

import type { ChatProviderClient, ChatProviderDeps } from './chatProvider'
import { CHAT_REQUEST_MAX_RETRIES, CHAT_REQUEST_TIMEOUT_MS } from './constants'
import { applySamplingParams } from './openaiParams'
import type { EffectiveChatSettings } from '../types/chat'
import { assertSecureKeyTransport } from '../utils/keyTransport'

export const DEFAULT_TABBY_BASE_URL = 'http://localhost:8080'

export interface TabbyHealthInfo {
    chatModel?: string
    completionModel?: string
    version?: string
}

/** Tabby's root URL from a configured base (drops /v1, /v1beta, /models). */
export function tabbyRootUrl (baseUrl: string): string {
    const trimmed = baseUrl.trim().replace(/\/+$/, '')
    return (trimmed || DEFAULT_TABBY_BASE_URL)
        .replace(/\/(v1beta|v1)\/models$/i, '')
        .replace(/\/(v1beta|v1)$/i, '')
        .replace(/\/models$/i, '')
}

function modelName (value: unknown): string | undefined {
    if (typeof value === 'string' && value.trim()) {
        return value.trim()
    }
    if (value && typeof value === 'object') {
        const record = value as Record<string, unknown>
        for (const key of ['model_id', 'name', 'model']) {
            const candidate = record[key]
            if (typeof candidate === 'string' && candidate.trim()) {
                return candidate.trim()
            }
        }
    }
    return undefined
}

/** Models and version from a /v1/health body. */
export function readTabbyHealth (body: unknown): TabbyHealthInfo {
    const info = body && typeof body === 'object' ? body as Record<string, unknown> : {}
    const rawVersion = info.version && typeof info.version === 'object'
        ? (info.version as Record<string, unknown>).git_describe
        : info.version
    return {
        chatModel: modelName(info.chat_model),
        completionModel: modelName(info.model),
        version: typeof rawVersion === 'string' && rawVersion ? rawVersion : undefined,
    }
}

/** What to tell the user when Tabby answers 401/403. */
export function tabbyAuthMessage (root: string, hasToken: boolean): string {
    return hasToken
        ? `The AI server at ${root} rejected the API token. Sign in again under Settings → Self-hosted AI, which updates the API key of profiles using this server.`
        : `The AI server at ${root} needs its API token. Sign in under Settings → Self-hosted AI, which fills in the API key of profiles using this server.`
}

function tabbyHeaders (apiKey: string): Record<string, string> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    if (apiKey.trim()) {
        headers.Authorization = `Bearer ${apiKey.trim()}`
    }
    return headers
}

async function fetchTabbyHealth (settings: EffectiveChatSettings): Promise<TabbyHealthInfo> {
    const root = tabbyRootUrl(settings.baseUrl)
    assertSecureKeyTransport(root, settings.apiKey)
    const response = await fetch(`${root}/v1/health`, { method: 'GET', headers: tabbyHeaders(settings.apiKey) })
    if (response.status === 401 || response.status === 403) {
        throw new Error(tabbyAuthMessage(root, !!settings.apiKey.trim()))
    }
    if (!response.ok) {
        throw new Error(`${root}/v1/health answered HTTP ${response.status}; is this the AI server?`)
    }
    return readTabbyHealth(await response.json())
}

export function createTabbyProvider (deps: ChatProviderDeps): ChatProviderClient {
    return {
        id: 'tabby',

        async complete (settings, onStreamChunk) {
            const root = tabbyRootUrl(settings.baseUrl)
            const redactor = deps.getRedactor(settings)
            const systemPrompt = deps.buildEffectiveSystemPrompt(settings.systemPrompt, redactor)
            // Tabby answers with the chat model it was started with; the
            // model field is informational ("default" when unset).
            const body: Record<string, unknown> = {
                model: settings.model.trim() || 'default',
                stream: true,
                messages: deps.buildOpenAiMessages(systemPrompt, redactor),
            }
            applySamplingParams(body, settings)
            const hasToken = !!settings.apiKey.trim()

            const payloadText = await deps.fetchPayload(`${root}/v1/chat/completions`, {
                method: 'POST',
                headers: tabbyHeaders(settings.apiKey),
                body: JSON.stringify(body),
            }, {
                provider: settings.provider,
                model: settings.model,
                baseUrl: settings.baseUrl,
                maxRetries: CHAT_REQUEST_MAX_RETRIES,
                timeoutMs: CHAT_REQUEST_TIMEOUT_MS,
                onStreamChunk,
                describeHttpError: status => status === 401 || status === 403 ? tabbyAuthMessage(root, hasToken) : undefined,
            })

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
                // A streamed reply is plain text, not JSON.
            }
            return deps.handleRawResponse(payloadText)
        },

        async diagnose (settings) {
            const root = tabbyRootUrl(settings.baseUrl)
            const info = await fetchTabbyHealth(settings)
            if (!info.chatModel) {
                throw new Error(`The AI server at ${root} is running but has no chat model. Start it with --chat-model, or set [model.chat.local] in ~/.tabby/config.toml.`)
            }
            const version = info.version ? `AI server ${info.version}` : 'AI server'
            // Without the "TabbyML/" vendor prefix the server puts on its own models.
            return `Connection OK (${version}, chat model ${info.chatModel.replace(/^TabbyML\//i, '')})`
        },

        async listModels (settings) {
            try {
                const info = await fetchTabbyHealth(settings)
                return info.chatModel
                    ? { models: [info.chatModel] }
                    : { models: [], error: 'The AI server has no chat model configured.' }
            } catch (error) {
                return { models: [], error: error instanceof Error ? error.message : String(error) }
            }
        },
    }
}
