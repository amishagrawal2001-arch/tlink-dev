function parseErrorBody (text: string): { code: string, type: string, message: string } | null {
    let body: unknown = null
    try {
        body = JSON.parse(text)
    } catch {
        return null
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
        return null
    }
    // OpenAI/Groq: {error:{message,type,code}} · Anthropic: {type:'error', error:{type,message}}
    // Gemini: {error:{code,message,status}}
    const record = body as Record<string, any>
    const error = typeof record.error === 'object' && record.error !== null ? record.error as Record<string, unknown> : record
    const str = (value: unknown): string => typeof value === 'string' ? value.toLowerCase() : ''
    return { code: str(error.code), type: str(error.type) || str(error.status), message: str(error.message) }
}

/**
 * Decide whether an HTTP error means "this model can't be used" (so the app
 * prunes and blacklists it) — as opposed to a wrong URL, bad key, or outage.
 * Returns a short reason, or null.
 *
 * Only a JSON error body counts, and a generic "not found" counts only when
 * it is about a model. A bare `404 Not Found` page (wrong base URL, missing
 * `/v1`, a proxy) used to blacklist the model permanently.
 */
export function classifyModelRejection (payloadText: string, status: number, model: string): string | null {
    if (status !== 400 && status !== 403 && status !== 404) {
        return null
    }
    const error = parseErrorBody(payloadText)
    if (!error) {
        return null
    }
    const { code, type, message } = error
    if (code === 'model_decommissioned' || message.includes('has been decommissioned')) {
        return 'has been decommissioned'
    }
    if (code === 'model_terms_required' || message.includes('requires terms acceptance')) {
        return 'requires terms acceptance (open the provider console to accept)'
    }
    if (message.includes('does not support chat completions')) {
        return 'does not support chat completions'
    }
    if (code === 'model_not_found') {
        return 'is not available on this account'
    }
    const aboutModel = /\bmodels?\b/.test(message) || (model.length > 0 && message.includes(model.toLowerCase()))
    const unavailable = type === 'not_found_error'
        || /does not exist|do(?:es)? not have access|not found|no such model|unknown model|unavailable/.test(message)
    return aboutModel && unavailable ? 'is not available on this account' : null
}
