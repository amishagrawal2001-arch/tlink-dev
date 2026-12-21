import { tabbyRootUrl } from '../providers/tabby'
import { ChatProvider } from '../types/chat'

/**
 * Provider settings from the AI settings tab (the AI Assistant plugin), for
 * a new AI Chat profile: the API key, model and URL the user already set
 * there.
 *
 * The AI Assistant saves them in its own data file, not in NexTerm's config:
 * `aiAssistant.providers` in the config only ever holds that plugin's
 * built-in defaults (e.g. the model "claude-3-sonnet", which the API
 * rejects), so it isn't read.
 */

export interface SharedProviderConfig {
    apiKey: string
    model: string
    baseUrl: string
}

const EMPTY: SharedProviderConfig = { apiKey: '', model: '', baseUrl: '' }

/**
 * Where the AI Assistant's config.json can be, most current first: its
 * folder next to this app's config (`ai-assistant`, like AI Chat's
 * `ai-chat`), then the folder every copy of the app used to share, for an
 * app that hasn't copied it over yet.
 */
export function assistantConfigPaths (
    where: { configDir?: string | null, env: { APPDATA?: string, HOME?: string }, cwd: string },
    join: (...parts: string[]) => string,
): string[] {
    const { configDir, env, cwd } = where
    // An empty variable counts as unset, as in the AI Assistant's FileStorageService.
    const base = [env.APPDATA, env.HOME].find(value => !!value) ?? cwd
    const shared = join(base, 'tlink', 'plugins', 'tlink-ai-assistant', 'data', 'config.json')
    return configDir ? [join(configDir, 'ai-assistant', 'config.json'), shared] : [shared]
}

/** The URL with exactly one trailing /v1, as AI Chat appends /chat/completions or /messages to it. */
function withSingleV1 (url: string): string {
    const base = url.replace(/\/+$/, '').replace(/(?:\/v1)+$/, '')
    return base ? `${base}/v1` : ''
}

function text (value: unknown): string {
    return typeof value === 'string' ? value.trim() : ''
}

/** One provider's saved settings in AI Chat's form; empty fields when it has none. */
export function sharedProviderConfig (saved: unknown, provider: ChatProvider): SharedProviderConfig {
    const providers = (saved as { providers?: unknown } | null)?.providers
    if (!providers || typeof providers !== 'object') {
        return EMPTY
    }
    const byName = providers as Record<string, unknown>
    const entry = byName[provider] ?? (provider === 'openai-compatible' ? byName.openaiCompatible : undefined)
    if (!entry || typeof entry !== 'object') {
        return EMPTY
    }
    const cfg = entry as Record<string, unknown>
    const url = text(cfg.baseURL) || text(cfg.baseUrl)
    let baseUrl = url.replace(/\/+$/, '')
    if (url && (provider === 'openai-compatible' || provider === 'anthropic')) {
        // The AI Assistant adds /v1 itself for these (its OpenAI-compatible
        // provider normalises to one /v1; Anthropic's SDK appends it).
        baseUrl = withSingleV1(url)
    } else if (url && provider === 'tabby') {
        baseUrl = tabbyRootUrl(url)
    }
    return { apiKey: text(cfg.apiKey), model: text(cfg.model), baseUrl }
}

/** A URL for comparing servers: no trailing slash or /v1, any case. */
function serverKey (url: string): string {
    return url.trim().replace(/\/+$/, '').replace(/\/v1$/i, '').toLowerCase()
}

/**
 * Whether a Base URL the user typed stays when the profile's provider changes
 * from `previous` to `next`: only when both reach the same kind of server.
 * OpenAI-compatible takes any OpenAI-shaped server (Ollama's /v1, the AI
 * server, a gateway), and an OpenAI-compatible URL can be OpenAI's. Every
 * other provider has its own server, so its own saved URL or default.
 */
export function keepsTypedBaseUrl (previous: ChatProvider, next: ChatProvider): boolean {
    return previous === next || next === 'openai-compatible' || previous === 'openai-compatible' && next === 'openai'
}

/** What the Model section lists under the Model field (see modelListSummary). */
export interface ModelListSummary {
    /** The models, one button each. */
    names: string[]
    /** The line that opens and closes the list. */
    label: string
    /** Where the cloud list comes from: 'live' (the provider's /models), 'known' (built in), or ''. */
    source: string
    /** Shown without a click: a local server's own models, the ones the user can pick from. */
    openByDefault: boolean
}

function counted (count: number, one: string, many: string): string {
    return `${count} ${count === 1 ? one : many}`
}

/**
 * The models listed under the Model field: for Ollama the models installed
 * on its server, for Self-hosted AI the chat model the server runs (its
 * other models can't chat), for a cloud provider its live or built-in list.
 */
export function modelListSummary (
    provider: ChatProvider,
    lists: { ollamaInstalled: string[], remote: string[], known: string[], selfHostedChatModel: string },
): ModelListSummary {
    if (provider === 'ollama') {
        const names = lists.ollamaInstalled.length ? lists.ollamaInstalled : lists.remote
        return { names, label: counted(names.length, 'model installed on this Ollama server', 'models installed on this Ollama server'), source: '', openByDefault: true }
    }
    if (provider === 'tabby') {
        const names = lists.remote.length ? lists.remote : lists.selfHostedChatModel ? [lists.selfHostedChatModel] : []
        return { names, label: counted(names.length, 'chat model on the AI server', 'chat models on the AI server'), source: '', openByDefault: true }
    }
    if (lists.remote.length) {
        return { names: lists.remote, label: counted(lists.remote.length, 'suggested model', 'suggested models'), source: 'live', openByDefault: false }
    }
    return { names: lists.known, label: counted(lists.known.length, 'suggested model', 'suggested models'), source: lists.known.length ? 'known' : '', openByDefault: false }
}

/**
 * The model name the chat header shows: for a Self-hosted AI profile left on
 * "default", the chat model the server runs, when known.
 */
export function shownModelName (provider: ChatProvider, model: string, selfHostedChatModel: string): string {
    if (provider === 'tabby' && (!model.trim() || model.trim().toLowerCase() === 'default') && selfHostedChatModel) {
        return selfHostedChatModel.replace(/^TabbyML\//i, '')
    }
    return model
}

/**
 * The model, URL and API key a profile gets when its provider changes in the
 * form: what the AI settings tab saved for the new provider (as a new profile
 * gets), else the provider's defaults. A URL the user typed stays when
 * `keepTyped` (keepsTypedBaseUrl): otherwise a Self-hosted AI server's URL
 * would follow the profile to OpenAI, Anthropic or Ollama. The saved
 * API key comes along only when the profile points at the server it was
 * saved for: signing in under Settings → Self-hosted AI saves the server's
 * token there, so a profile switched to Self-hosted AI afterwards gets it.
 * A key typed for the old provider never carries over (a Groq key sent to
 * OpenAI only gets a 401).
 */
export function fieldsForProviderSwitch (
    current: { baseUrl: string, previousDefaultBaseUrl: string, keepTyped: boolean },
    next: { defaultModel: string, defaultBaseUrl: string },
    shared: SharedProviderConfig,
): SharedProviderConfig {
    const typed = current.keepTyped ? current.baseUrl.trim() : ''
    const savedBase = shared.baseUrl || next.defaultBaseUrl
    const baseUrl = typed && serverKey(typed) !== serverKey(current.previousDefaultBaseUrl) ? typed : savedBase
    return {
        model: shared.model || next.defaultModel,
        baseUrl,
        apiKey: shared.apiKey && serverKey(baseUrl) === serverKey(savedBase) ? shared.apiKey : '',
    }
}

/**
 * A profile's name after its provider changes: the new provider's label
 * (numbered by `unique` when taken) while the name is still the one the app
 * gave it for the old provider ("Ollama (Local)", "Ollama (Local) 2"), so a
 * profile switched to Self-hosted AI isn't still called "Ollama (Local)".
 * A name the user chose stays.
 */
export function nameAfterProviderSwitch (
    name: string,
    labels: { previous: string, next: string },
    unique: (base: string) => string,
): string {
    const given = new RegExp(`^${labels.previous.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?: \\d+)?$`)
    const trimmed = name.trim()
    return !trimmed || given.test(trimmed) ? unique(labels.next) : name
}

/** What a chat says when its cloud provider has no API key: where to add one. */
export function missingApiKeyMessage (providerLabel: string, envPrefix: string): string {
    return `${providerLabel} needs an API key. Add it in this chat's settings (Provider → API key), or set ${envPrefix}_API_KEY.`
}
