/**
 * List prices per 1M tokens (USD) for the cost shown under each answer, the
 * session total, and the preview under the Model field in settings. Actual
 * charges depend on account tier, prompt caching and batch use. A model with
 * no entry shows no cost: never $0.00, and never a neighbouring model's price.
 */
export interface ModelRate {
    input: number
    output: number
    /** Higher rates once one request's prompt is over `above` tokens (Claude Haiku 5.5). */
    longPrompt?: { above: number, input: number, output: number }
}

interface PriceEntry extends ModelRate {
    match: RegExp
}

/**
 * Matches `id` itself, a dated copy ("-20250514") and anything after a
 * separator that isn't a version number, but not a later version that shares
 * the prefix: version('claude-opus-5') matches "claude-opus-5" and
 * "claude-opus-5-20260101", not "claude-opus-5-5".
 */
function version (id: string): RegExp {
    return new RegExp(`${id.replace(/\./g, '\\.')}(?!\\d|-\\d(?!\\d{7}))`, 'i')
}

// The first match wins, so more specific entries come first.
const PRICES: PriceEntry[] = [
    // Anthropic: current models, from Anthropic's model reference (December 2026).
    // Mythos models are priced like the Fable model of the same version.
    { match: version('claude-fable-5-2'), input: 8, output: 40 },
    { match: version('claude-mythos-5-2'), input: 8, output: 40 },
    { match: version('claude-fable-5-1'), input: 10, output: 50 },
    { match: version('claude-mythos-5-1'), input: 10, output: 50 },
    { match: version('claude-fable-5'), input: 10, output: 50 },
    { match: version('claude-mythos-5'), input: 10, output: 50 },
    { match: version('claude-opus-5-5'), input: 4, output: 20 },
    { match: version('claude-opus-5'), input: 5, output: 25 },
    { match: version('claude-opus-4-8'), input: 5, output: 25 },
    { match: version('claude-sonnet-5-5'), input: 2, output: 10 },
    { match: version('claude-sonnet-5'), input: 2, output: 10 },
    { match: version('claude-haiku-5-5'), input: 0.10, output: 0.50, longPrompt: { above: 100_000, input: 0.50, output: 2.50 } },
    // Anthropic: older models (the first release of each line only; later
    // point versions such as Opus 4.1 to 4.7 and Haiku 4.5 have no entry).
    { match: version('claude-opus-4'), input: 15, output: 75 },
    { match: version('claude-sonnet-4'), input: 3, output: 15 },
    { match: /claude-3-5-sonnet/i, input: 3, output: 15 },
    { match: /claude-3-5-haiku/i, input: 0.80, output: 4 },
    { match: /claude-3-opus/i, input: 15, output: 75 },
    // OpenAI
    { match: /^gpt-4\.1(-mini|-nano)?$|^gpt-4\.1-mini|^gpt-4\.1-nano/i, input: 2, output: 8 },
    { match: /^gpt-4\.1\b/i, input: 2, output: 8 },
    { match: /^gpt-4o-mini/i, input: 0.15, output: 0.60 },
    { match: /^gpt-4o/i, input: 2.50, output: 10 },
    { match: /^gpt-4-turbo/i, input: 10, output: 30 },
    { match: /^gpt-3\.5/i, input: 0.50, output: 1.50 },
    { match: /^o3-mini/i, input: 1.10, output: 4.40 },
    { match: /^o1-mini/i, input: 3, output: 12 },
    { match: /^o1\b/i, input: 15, output: 60 },
    // Groq (approx, often lower than published cloud rates)
    { match: /openai\/gpt-oss-120b/i, input: 0.15, output: 0.60 },
    { match: /openai\/gpt-oss-20b/i, input: 0.10, output: 0.40 },
    { match: /llama-3\.3-70b/i, input: 0.59, output: 0.79 },
    { match: /llama-3\.1-8b/i, input: 0.05, output: 0.08 },
    { match: /qwen\/qwen3\.[68]/i, input: 0.20, output: 0.60 },
    { match: /allam-2-7b/i, input: 0.05, output: 0.08 },
    // Gemini
    { match: /gemini-2\.5-pro/i, input: 1.25, output: 10 },
    { match: /gemini-2\.5-flash/i, input: 0.30, output: 2.50 },
    { match: /gemini-2\.0-flash/i, input: 0.075, output: 0.30 },
    { match: /gemini-1\.5-pro/i, input: 1.25, output: 5 },
    { match: /gemini-1\.5-flash/i, input: 0.075, output: 0.30 },
]

export function rateFor (model: string): ModelRate | null {
    const entry = PRICES.find(price => price.match.test(model))
    if (!entry) {
        return null
    }
    const { input, output, longPrompt } = entry
    return longPrompt ? { input, output, longPrompt } : { input, output }
}

/** USD for one request's usage. A long prompt bills both input and output at the long-prompt rates. */
export function costOf (rate: ModelRate, usage: { input?: number, output?: number }): number {
    const input = usage.input ?? 0
    const applied = rate.longPrompt && input > rate.longPrompt.above ? rate.longPrompt : rate
    return (input * applied.input + (usage.output ?? 0) * applied.output) / 1_000_000
}

/** $0.0042 under a cent, $0.420 under a dollar, $4.20 from there; '' for nothing to show. */
export function formatUsd (total: number): string {
    if (!(total > 0)) {
        return ''
    }
    if (total < 0.01) {
        return `$${total.toFixed(4)}`
    }
    if (total < 1) {
        return `$${total.toFixed(3)}`
    }
    return `$${total.toFixed(2)}`
}
