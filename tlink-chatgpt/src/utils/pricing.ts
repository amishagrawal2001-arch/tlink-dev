import { aiUsageCost, findAiModelPrice } from 'tlink-core'

/**
 * AI Chat's view of the shared price table (tlink-core aiPricing.ts, also
 * used by AI settings): the cost shown under each answer, the session total,
 * and the preview under the Model field. A model with no row shows no cost:
 * never $0.00, and never a neighbouring model's price.
 */
export interface ModelRate {
    input: number
    output: number
    /** Higher rates once one request's prompt is over `above` tokens (Claude Haiku 5.5). */
    longPrompt?: { above: number, input: number, output: number }
}

/** Any provider's row; ids with a provider prefix or a dated suffix match their row. */
export function rateFor (model: string): ModelRate | null {
    const price = findAiModelPrice(model)
    if (!price) {
        return null
    }
    const { input, output, longPrompt } = price
    return longPrompt ? { input, output, longPrompt } : { input, output }
}

/** USD for one request's usage. A long prompt bills both input and output at the long-prompt rates. */
export function costOf (rate: ModelRate, usage: { input?: number, output?: number }): number {
    return aiUsageCost(rate, usage)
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
