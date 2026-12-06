import { costOf, formatUsd, rateFor } from '../src/utils/pricing'

describe('rateFor', () => {
    test('current Claude models have their own prices', () => {
        expect(rateFor('claude-opus-5-5')).toEqual({ input: 4, output: 20 })
        expect(rateFor('claude-opus-5')).toEqual({ input: 5, output: 25 })
        expect(rateFor('claude-opus-4-8')).toEqual({ input: 5, output: 25 })
        expect(rateFor('claude-sonnet-5-5')).toEqual({ input: 2, output: 10 })
        expect(rateFor('claude-sonnet-5')).toEqual({ input: 2, output: 10 })
        expect(rateFor('claude-fable-5-2')).toEqual({ input: 8, output: 40 })
        expect(rateFor('claude-fable-5-1')).toEqual({ input: 10, output: 50 })
        expect(rateFor('claude-fable-5')).toEqual({ input: 10, output: 50 })
        expect(rateFor('claude-mythos-5-2')).toEqual({ input: 8, output: 40 })
        expect(rateFor('claude-haiku-5-5')?.input).toBe(0.10)
    })

    test('a later version is not priced as the earlier one it shares a prefix with', () => {
        // These used to come out at claude-opus-4's $15 / $75 (first regex match).
        expect(rateFor('claude-opus-4-6')).toBeNull()
        expect(rateFor('claude-opus-4-1')).toBeNull()
        expect(rateFor('claude-sonnet-4-6')).toBeNull()
        expect(rateFor('claude-haiku-4-5')).toBeNull()
    })

    test('dated and prefixed ids use their base entry', () => {
        expect(rateFor('claude-opus-4-20250514')).toEqual({ input: 15, output: 75 })
        expect(rateFor('claude-haiku-4-5-20251001')).toBeNull()
        expect(rateFor('anthropic/claude-sonnet-5-5')).toEqual({ input: 2, output: 10 })
        expect(rateFor('claude-3-5-sonnet-20241022')).toEqual({ input: 3, output: 15 })
    })

    test('one table with AI settings: its rows are priced here too', () => {
        expect(rateFor('claude-3-haiku-20240307')).toEqual({ input: 0.25, output: 1.25 })
        expect(rateFor('glm-4.6')).toEqual({ input: 0.60, output: 2 })
        // ...and the longest row wins, whichever provider it belongs to.
        expect(rateFor('gpt-4o-mini-2024-07-18')).toEqual({ input: 0.15, output: 0.60 })
    })

    test('snapshot and preview suffixes keep their row; version suffixes do not', () => {
        expect(rateFor('gpt-3.5-turbo-0125')).toEqual({ input: 0.50, output: 1.50 })
        expect(rateFor('gemini-2.5-pro-preview-06-05')).toEqual({ input: 1.25, output: 10 })
        expect(rateFor('gpt-4.5-preview')).toBeNull()
        expect(rateFor('anthropic.claude-opus-5-5-v1:0')).toEqual({ input: 4, output: 20 })
    })

    test('other providers keep their entries; unknown models get none', () => {
        expect(rateFor('gpt-4o-mini')).toEqual({ input: 0.15, output: 0.60 })
        expect(rateFor('gpt-4o')).toEqual({ input: 2.50, output: 10 })
        expect(rateFor('llama-3.3-70b-versatile')).toEqual({ input: 0.59, output: 0.79 })
        expect(rateFor('some-local-model')).toBeNull()
    })
})

describe('costOf', () => {
    test('input and output at their own rates', () => {
        expect(costOf({ input: 4, output: 20 }, { input: 50_000, output: 5_000 })).toBeCloseTo(0.30, 10)
        expect(costOf({ input: 4, output: 20 }, {})).toBe(0)
    })

    test('Claude Haiku 5.5 bills a prompt over 100K tokens at the higher rates', () => {
        const haiku = rateFor('claude-haiku-5-5')!
        expect(costOf(haiku, { input: 100_000, output: 1_000 })).toBeCloseTo(0.0105, 10)
        expect(costOf(haiku, { input: 100_001, output: 1_000 })).toBeCloseTo((100_001 * 0.5 + 1_000 * 2.5) / 1_000_000, 10)
    })
})

describe('formatUsd', () => {
    test('scales the decimals to the amount and shows nothing for zero', () => {
        expect(formatUsd(0.0042)).toBe('$0.0042')
        expect(formatUsd(0.3)).toBe('$0.300')
        expect(formatUsd(4.2)).toBe('$4.20')
        expect(formatUsd(0)).toBe('')
        expect(formatUsd(Number.NaN)).toBe('')
    })
})
