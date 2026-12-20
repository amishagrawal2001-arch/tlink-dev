import { tabbyRootUrl } from '../providers/tabby'
import { ChatProvider } from '../types/chat'

/**
 * Provider settings from the AI settings tab (the AI Assistant plugin), for
 * a new AI Chat profile: the API key, model and URL the user already set
 * there.
 *
 * The AI Assistant saves them in its own data file, not in Tlink's config:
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
 * The model, URL and API key a profile gets when its provider changes in the
 * form: what the AI settings tab saved for the new provider (as a new profile
 * gets), else the provider's defaults. A URL the user typed stays. The saved
 * API key comes along only when the profile points at the server it was
 * saved for: signing in under Settings → Self-hosted AI saves the server's
 * token there, so a profile switched to Self-hosted AI afterwards gets it.
 * A key typed for the old provider never carries over (a Groq key sent to
 * OpenAI only gets a 401).
 */
export function fieldsForProviderSwitch (
    current: { baseUrl: string, previousDefaultBaseUrl: string },
    next: { defaultModel: string, defaultBaseUrl: string },
    shared: SharedProviderConfig,
): SharedProviderConfig {
    const typed = current.baseUrl.trim()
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
