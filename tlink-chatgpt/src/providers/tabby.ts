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
import { CHAT_REQUEST_MAX_RETRIES, CHAT_REQUEST_TIMEOUT_MS, firstByteTimeout } from './constants'
import { applySamplingParams } from './openaiParams'
import type { EffectiveChatSettings } from '../types/chat'
import { assertSecureKeyTransport } from '../utils/keyTransport'
import { trimEndOf } from '../utils/textEnds'

export const DEFAULT_TABBY_BASE_URL = 'http://localhost:8080'

export interface TabbyHealthInfo {
    chatModel?: string
    completionModel?: string
    version?: string
    /**
     * True when Tabby runs the chat model itself (models.chat.local), false
     * when it passes chat on to another server (models.chat.remote, such as
     * Ollama or vLLM); undefined when /v1/health doesn't say (older Tabby).
     */
    chatRunsLocally?: boolean
}

/** A model name without the "TabbyML/" vendor prefix the server puts on its own models. */
export function displayTabbyModel (model: string): string {
    return model.replace(/^TabbyML\//i, '')
}

/**
 * Agent mode isn't possible here: Tabby 0.32 answers a request that offers
 * tools with an empty reply when it runs the chat model itself.
 */
export function tabbyAgentUnavailableMessage (chatModel: string | undefined): string {
    return `Agent mode needs a Self-hosted AI server that passes chat on to a model server that can call tools (Ollama, vLLM…). This one runs ${chatModel ? displayTabbyModel(chatModel) : 'its chat model'} itself, so AI Chat answers in regular chat. The user guide's "Use your own model" section shows how to set that up.`
}

/** What to tell the user when Tabby answers with nothing at all. */
export const TABBY_EMPTY_REPLY_MESSAGE = 'The Self-hosted AI server sent back an empty reply. Tabby does that when its chat model fails: check that the model name in this profile is one the server has (leave it as "default" to use the server\'s own), and for Agent mode that the model supports tool calling.'

/**
 * The model to ask for. Tabby passes the name on when it forwards chat to
 * another server (Ollama answered "default" with an error, which Tabby
 * turned into an empty reply), so "default" or nothing means the server's
 * own chat model. A server that runs the model itself ignores the name.
 */
export function resolveTabbyModel (model: string, health: TabbyHealthInfo | undefined): string {
    const trimmed = model.trim()
    if (trimmed && trimmed.toLowerCase() !== 'default') {
        return trimmed
    }
    return health?.chatModel ?? 'default'
}

/** Tabby's root URL from a configured base (drops /v1, /v1beta, /models). */
export function tabbyRootUrl (baseUrl: string): string {
    const trimmed = trimEndOf(baseUrl.trim(), /\//)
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
    const models = info.models && typeof info.models === 'object' ? info.models as Record<string, unknown> : {}
    const chat = models.chat && typeof models.chat === 'object' ? models.chat as Record<string, unknown> : {}
    const chatRunsLocally = 'local' in chat ? true : 'remote' in chat || 'http' in chat ? false : undefined
    return {
        chatModel: modelName(info.chat_model),
        completionModel: modelName(info.model),
        version: typeof rawVersion === 'string' && rawVersion ? rawVersion : undefined,
        ...chatRunsLocally === undefined ? {} : { chatRunsLocally },
    }
}

/** What to tell the user when Tabby answers 401/403. */
export function tabbyAuthMessage (root: string, hasToken: boolean): string {
    return hasToken
        ? `The AI server at ${root} rejected the API token. Sign in again under Settings → Self-hosted AI, which updates the API key of profiles using this server.`
        : `The AI server at ${root} needs its API token. Sign in under Settings → Self-hosted AI, which fills in the API key of profiles using this server.`
}

/**
 * What to tell the user when the AI server doesn't answer at all: stopped,
 * still starting, or the Base URL points elsewhere. Instead of a bare
 * "Failed to fetch".
 */
export function tabbyUnreachableMessage (root: string, reason: string): string {
    return `Can't reach the AI server at ${root} (${reason}). Start it under Settings → Self-hosted AI, and check that the profile's Base URL points at it.`
}

function tabbyHeaders (apiKey: string): Record<string, string> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    if (apiKey.trim()) {
        headers.Authorization = `Bearer ${apiKey.trim()}`
    }
    return headers
}

export async function fetchTabbyHealth (settings: EffectiveChatSettings): Promise<TabbyHealthInfo> {
    const root = tabbyRootUrl(settings.baseUrl)
    assertSecureKeyTransport(root, settings.apiKey)
    const response = await fetch(`${root}/v1/health`, { method: 'GET', headers: tabbyHeaders(settings.apiKey) }).catch((error: unknown) => {
        throw new Error(tabbyUnreachableMessage(root, error instanceof Error ? error.message : String(error)))
    })
    if (response.status === 401 || response.status === 403) {
        throw new Error(tabbyAuthMessage(root, !!settings.apiKey.trim()))
    }
    if (!response.ok) {
        throw new Error(`${root}/v1/health answered HTTP ${response.status}; is this the AI server?`)
    }
    return readTabbyHealth(await response.json())
}

const HEALTH_CACHE_MS = 60_000
// A server that didn't answer is asked again sooner (it may just be starting).
const HEALTH_FAILURE_CACHE_MS = 5_000
const healthCache = new Map<string, { at: number, info: TabbyHealthInfo | undefined }>()

/**
 * /v1/health, kept for a minute per server and token (each chat message
 * would otherwise ask first). Undefined when it can't be read; the chat
 * request then reports the problem itself.
 */
export async function cachedTabbyHealth (settings: EffectiveChatSettings, now = Date.now()): Promise<TabbyHealthInfo | undefined> {
    const key = `${tabbyRootUrl(settings.baseUrl)}\n${settings.apiKey.trim()}`
    const cached = healthCache.get(key)
    if (cached && now - cached.at < (cached.info ? HEALTH_CACHE_MS : HEALTH_FAILURE_CACHE_MS)) {
        return cached.info
    }
    const info = await fetchTabbyHealth(settings).catch(() => undefined)
    healthCache.set(key, { at: now, info })
    return info
}

/** For tests. */
export function clearTabbyHealthCache (): void {
    healthCache.clear()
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
                model: resolveTabbyModel(settings.model, settings.model.trim() && settings.model.trim().toLowerCase() !== 'default' ? undefined : await cachedTabbyHealth(settings)),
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
                timeoutMs: firstByteTimeout(settings.provider, CHAT_REQUEST_TIMEOUT_MS),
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
            return deps.handleRawResponse(payloadText, TABBY_EMPTY_REPLY_MESSAGE)
        },

        async diagnose (settings) {
            const root = tabbyRootUrl(settings.baseUrl)
            const info = await fetchTabbyHealth(settings)
            if (!info.chatModel) {
                throw new Error(`The AI server at ${root} is running but has no chat model. Start it with --chat-model, or set [model.chat.local] in ~/.tlinkAI/config.toml.`)
            }
            const version = info.version ? `AI server ${info.version}` : 'AI server'
            const where = info.chatRunsLocally === false ? ', passed on to another server: Agent mode can use it if that model calls tools' : info.chatRunsLocally ? ', run by the server itself: regular chat only' : ''
            return `Connection OK (${version}, chat model ${displayTabbyModel(info.chatModel)}${where})`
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
