/**
 * List prices per 1M tokens (USD) for the AI models the AI plugins call: one
 * table for AI Chat's cost estimates and AI settings' cost preview and usage
 * totals, so a price is changed in one place. Actual charges depend on account
 * tier, prompt caching and batch use.
 *
 * Anthropic's current models come from Anthropic's model reference (December
 * 2026). Older Anthropic rows and the other providers' rows are the values the
 * two plugins carried before; they haven't been re-checked. A version without
 * a verified price (Claude Opus 4.1 to 4.7, Haiku 4.5) has no row on purpose:
 * no price is better than a neighbouring version's.
 */
export interface AiModelPrice {
    /** API provider id: 'anthropic', 'openai', 'groq', 'gemini', 'minimax', 'glm'. */
    provider: string
    /** Model id as that API names it. */
    model: string
    input: number
    output: number
    /** Higher rates once one request's prompt is over `above` tokens (Claude Haiku 5.5). */
    longPrompt?: { above: number, input: number, output: number }
}

export const AI_MODEL_PRICES: readonly AiModelPrice[] = [
    // Anthropic, current (Mythos models are priced like the Fable of the same version)
    { provider: 'anthropic', model: 'claude-fable-5-2', input: 8, output: 40 },
    { provider: 'anthropic', model: 'claude-mythos-5-2', input: 8, output: 40 },
    { provider: 'anthropic', model: 'claude-fable-5-1', input: 10, output: 50 },
    { provider: 'anthropic', model: 'claude-mythos-5-1', input: 10, output: 50 },
    { provider: 'anthropic', model: 'claude-fable-5', input: 10, output: 50 },
    { provider: 'anthropic', model: 'claude-mythos-5', input: 10, output: 50 },
    { provider: 'anthropic', model: 'claude-opus-5-5', input: 4, output: 20 },
    { provider: 'anthropic', model: 'claude-opus-5', input: 5, output: 25 },
    { provider: 'anthropic', model: 'claude-opus-4-8', input: 5, output: 25 },
    { provider: 'anthropic', model: 'claude-sonnet-5-5', input: 2, output: 10 },
    { provider: 'anthropic', model: 'claude-sonnet-5', input: 2, output: 10 },
    { provider: 'anthropic', model: 'claude-haiku-5-5', input: 0.10, output: 0.50, longPrompt: { above: 100_000, input: 0.50, output: 2.50 } },
    // Anthropic, older (the first release of each line only)
    { provider: 'anthropic', model: 'claude-opus-4', input: 15, output: 75 },
    { provider: 'anthropic', model: 'claude-sonnet-4', input: 3, output: 15 },
    { provider: 'anthropic', model: 'claude-3-5-sonnet', input: 3, output: 15 },
    { provider: 'anthropic', model: 'claude-3-5-haiku', input: 0.80, output: 4 },
    { provider: 'anthropic', model: 'claude-3-opus', input: 15, output: 75 },
    { provider: 'anthropic', model: 'claude-3-sonnet', input: 3, output: 15 },
    { provider: 'anthropic', model: 'claude-3-haiku', input: 0.25, output: 1.25 },
    // OpenAI
    { provider: 'openai', model: 'gpt-4.1', input: 2, output: 8 },
    { provider: 'openai', model: 'gpt-4o', input: 2.50, output: 10 },
    { provider: 'openai', model: 'gpt-4o-mini', input: 0.15, output: 0.60 },
    { provider: 'openai', model: 'gpt-4-turbo', input: 10, output: 30 },
    { provider: 'openai', model: 'gpt-4', input: 30, output: 60 },
    { provider: 'openai', model: 'gpt-3.5-turbo', input: 0.50, output: 1.50 },
    { provider: 'openai', model: 'o3-mini', input: 1.10, output: 4.40 },
    { provider: 'openai', model: 'o1', input: 15, output: 60 },
    { provider: 'openai', model: 'o1-mini', input: 3, output: 12 },
    // Groq
    { provider: 'groq', model: 'llama-3.3-70b', input: 0.59, output: 0.79 },
    { provider: 'groq', model: 'llama-3.1-70b', input: 0.59, output: 0.79 },
    { provider: 'groq', model: 'llama-3.1-8b', input: 0.05, output: 0.08 },
    { provider: 'groq', model: 'mixtral-8x7b', input: 0.24, output: 0.24 },
    { provider: 'groq', model: 'openai/gpt-oss-120b', input: 0.15, output: 0.60 },
    { provider: 'groq', model: 'openai/gpt-oss-20b', input: 0.10, output: 0.40 },
    { provider: 'groq', model: 'qwen/qwen3.6', input: 0.20, output: 0.60 },
    { provider: 'groq', model: 'qwen/qwen3.8', input: 0.20, output: 0.60 },
    { provider: 'groq', model: 'allam-2-7b', input: 0.05, output: 0.08 },
    // Gemini
    { provider: 'gemini', model: 'gemini-2.5-pro', input: 1.25, output: 10 },
    { provider: 'gemini', model: 'gemini-2.5-flash', input: 0.30, output: 2.50 },
    { provider: 'gemini', model: 'gemini-2.0-flash', input: 0.075, output: 0.30 },
    { provider: 'gemini', model: 'gemini-1.5-pro', input: 1.25, output: 5 },
    { provider: 'gemini', model: 'gemini-1.5-flash', input: 0.075, output: 0.30 },
    // MiniMax
    { provider: 'minimax', model: 'abab6.5s-chat', input: 0.30, output: 0.30 },
    { provider: 'minimax', model: 'abab6.5-chat', input: 0.50, output: 0.50 },
    { provider: 'minimax', model: 'abab5.5-chat', input: 1, output: 1 },
    { provider: 'minimax', model: 'MiniMax-M2', input: 0.20, output: 0.20 },
    // GLM (Zhipu)
    { provider: 'glm', model: 'glm-4.6', input: 0.60, output: 2 },
    { provider: 'glm', model: 'glm-4', input: 0.50, output: 1.50 },
    { provider: 'glm', model: 'glm-4v', input: 0.50, output: 1.50 },
    { provider: 'glm', model: 'glm-3-turbo', input: 0.10, output: 0.10 },
]

/**
 * - `strict`: the id itself, a dated copy (`-20241022`, `-2024-08-06`),
 *   `-latest`, or Groq's `-versatile` / `-instant` name for the same model.
 *   For quoting a price as fact, as the settings preview does.
 * - `loose`: also an id with another suffix (`-preview-06-05`, `-0125`) or a
 *   provider prefix (`anthropic/…`, `anthropic.…`), for estimating usage. Never
 *   a later version that shares the prefix: `claude-opus-4-6` is not
 *   `claude-opus-4`, `gpt-4.1` is not `gpt-4`.
 *
 * Either way the longest matching row wins (`gpt-4o-mini` over `gpt-4o`).
 */
export type AiPriceMatch = 'strict' | 'loose'

const STRICT_SUFFIX = /^-(\d{8}|\d{4}-\d{2}-\d{2}|latest|versatile|instant)$/i

function escapeRegExp (text: string): string {
    return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function matches (model: string, row: string, mode: AiPriceMatch): boolean {
    const id = model.toLowerCase()
    const base = row.toLowerCase()
    if (mode === 'strict') {
        return id === base || (id.startsWith(base) && STRICT_SUFFIX.test(id.slice(base.length)))
    }
    // After the row: not a digit, ".digit" or a 1–2 digit "-N" (a later version);
    // a longer number ("-0125", "-20250514") is a dated snapshot and fine.
    return new RegExp(`(?:^|[/.:])${escapeRegExp(base)}(?!\\d|\\.\\d|-\\d{1,2}(?!\\d))`).test(id)
}

/** The price row for `model` (optionally only `provider`'s rows), or null. */
export function findAiModelPrice (model: string, options: { provider?: string, match?: AiPriceMatch } = {}): AiModelPrice | null {
    const mode = options.match ?? 'loose'
    let best: AiModelPrice | null = null
    for (const row of AI_MODEL_PRICES) {
        if (options.provider && row.provider !== options.provider) {
            continue
        }
        if (matches(model, row.model, mode) && (!best || row.model.length > best.model.length)) {
            best = row
        }
    }
    return best
}

/** USD for one request's usage. A long prompt bills input and output at the long-prompt rates. */
export function aiUsageCost (price: Pick<AiModelPrice, 'input' | 'output' | 'longPrompt'>, usage: { input?: number, output?: number }): number {
    const input = usage.input ?? 0
    const rates = price.longPrompt && input > price.longPrompt.above ? price.longPrompt : price
    return (input * rates.input + (usage.output ?? 0) * rates.output) / 1_000_000
}
