export type RawCompletion = { text: string } | { problem: string }

function parseObject (text: string): Record<string, any> | null {
    try {
        const parsed: unknown = JSON.parse(text)
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, any> : null
    } catch {
        return null
    }
}

/** An API response wrapper, as opposed to a model answer that happens to be JSON. */
function isCompletionEnvelope (o: Record<string, any>): boolean {
    return Array.isArray(o.choices)
        || Array.isArray(o.candidates)
        || typeof o.promptFeedback === 'object'
        || (typeof o.error === 'object' && o.error !== null)
        || (o.type === 'message' && Array.isArray(o.content))
        || (typeof o.model === 'string' && typeof o.message === 'object' && 'done' in o)
}

function nonEmpty (value: unknown): string | null {
    return typeof value === 'string' && value.trim().length ? value.trim() : null
}

function joinTexts (parts: unknown): string | null {
    if (!Array.isArray(parts)) {
        return null
    }
    return nonEmpty(parts.map(p => typeof p?.text === 'string' ? p.text : '').join(''))
}

function findAnswerText (o: Record<string, any>): string | null {
    const choice = o.choices?.[0]
    return nonEmpty(choice?.message?.content)
        ?? nonEmpty(choice?.text)
        ?? joinTexts(o.candidates?.[0]?.content?.parts)
        ?? joinTexts(o.content)
        ?? nonEmpty(o.message?.content)
}

const MAX_TOKENS_HINT = 'Raise Max tokens in the profile and retry.'
const GEMINI_BLOCK_REASONS = new Set(['SAFETY', 'RECITATION', 'PROHIBITED_CONTENT', 'BLOCKLIST', 'SPII', 'IMAGE_SAFETY'])

function describeMissingAnswer (o: Record<string, any>): string {
    const errorMessage = nonEmpty(o.error?.message)
    if (errorMessage) {
        return `Provider error: ${errorMessage}`
    }

    const blockReason = nonEmpty(o.promptFeedback?.blockReason)
    if (blockReason) {
        return `Gemini blocked the prompt (${blockReason}).`
    }
    const geminiFinish = nonEmpty(o.candidates?.[0]?.finishReason)
    if (geminiFinish === 'MAX_TOKENS') {
        return `The response hit the Max tokens limit before any text was produced (Gemini 2.5 models can spend it on thinking). ${MAX_TOKENS_HINT}`
    }
    if (geminiFinish && GEMINI_BLOCK_REASONS.has(geminiFinish)) {
        return `Gemini blocked the response (${geminiFinish}).`
    }

    const choice = o.choices?.[0]
    const finish = nonEmpty(choice?.finish_reason) ?? nonEmpty(o.stop_reason) ?? geminiFinish
    const reasoned = !!(nonEmpty(choice?.message?.reasoning) ?? nonEmpty(choice?.message?.reasoning_content))
    if (finish === 'length' || finish === 'max_tokens') {
        return reasoned
            ? 'The model spent its whole output budget reasoning and returned no answer. Raise Max tokens, ask a narrower question, clear the chat if earlier turns are confusing it, or try a larger model.'
            : `The response hit the Max tokens limit before any text was produced. ${MAX_TOKENS_HINT}`
    }
    if (finish === 'content_filter') {
        return 'The provider\'s content filter blocked this response.'
    }
    if (finish === 'refusal') {
        return 'The model declined to answer.'
    }
    if (reasoned) {
        return 'The model returned only its reasoning and no answer. Retry, or try a larger model.'
    }
    return `The model returned no answer text${finish ? ` (finish reason: ${finish})` : ''}.`
}

/**
 * Interpret a provider body that the normal parse found no answer in.
 * Streamed text, plain-text bodies, and model answers that are themselves
 * JSON are the answer. An API response wrapper with no text is turned into
 * a readable problem description — never shown to the user as raw JSON.
 */
export function interpretRawCompletion (payloadText: string): RawCompletion {
    const trimmed = payloadText.trim()
    if (!trimmed) {
        return { problem: 'Chat response was empty.' }
    }
    const parsed = parseObject(trimmed)
    if (!parsed || !isCompletionEnvelope(parsed)) {
        return { text: trimmed }
    }
    const text = findAnswerText(parsed)
    return text ? { text } : { problem: describeMissingAnswer(parsed) }
}
