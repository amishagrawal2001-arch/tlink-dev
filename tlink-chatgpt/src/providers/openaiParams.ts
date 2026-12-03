import type { ChatProvider } from '../types/chat'

/** OpenAI's reasoning models (o1, o3-mini, o4-mini, gpt-5…) reject `max_tokens` and any non-default `temperature`. */
export function isOpenAiReasoningModel (provider: ChatProvider, model: string): boolean {
    return provider === 'openai' && /^(?:o\d|gpt-5)/i.test(model.trim())
}

export interface SamplingParams {
    provider: ChatProvider
    model: string
    maxTokens: number
    temperature: number
}

/**
 * Set the output-length and sampling fields the model accepts. Every
 * request to an OpenAI reasoning model used to fail with 400
 * "Unsupported parameter: 'max_tokens'" (and then on temperature).
 */
export function applySamplingParams (body: Record<string, unknown>, params: SamplingParams): void {
    if (isOpenAiReasoningModel(params.provider, params.model)) {
        body.max_completion_tokens = params.maxTokens
        return
    }
    body.max_tokens = params.maxTokens
    body.temperature = params.temperature
}
