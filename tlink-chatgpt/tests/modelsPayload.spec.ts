/**
 * modelsPayload.filterAndStructureModelsPayload — pure transform
 * from a raw /models response to { models, meta }. Covers the
 * filter rules that keep broken chat-tabs out of the Model picker:
 * blacklist, non-chat id regex, active:false, missing/blank id,
 * dedupe, sort, meta mapping.
 */

import { filterAndStructureModelsPayload } from '../src/providers/modelsPayload'

describe('filterAndStructureModelsPayload', () => {
    it('returns empty + undefined meta on a payload with no data array', () => {
        const result = filterAndStructureModelsPayload('groq', {}, [])
        expect(result.models).toEqual([])
        expect(result.meta).toEqual({})
    })

    it('tolerates non-object input (null / undefined / primitive)', () => {
        for (const bogus of [null, undefined, 'oops', 42]) {
            const result = filterAndStructureModelsPayload('openai', bogus, [])
            expect(result.models).toEqual([])
            expect(result.meta).toEqual({})
        }
    })

    it('keeps ordinary chat ids, sorts them, de-duplicates', () => {
        const data = {
            data: [
                { id: 'llama-3.3-70b-versatile' },
                { id: 'mixtral-8x7b' },
                { id: 'llama-3.3-70b-versatile' }, // duplicate
                { id: 'gpt-4o' },
            ],
        }
        const result = filterAndStructureModelsPayload('groq', data, [])
        expect(result.models).toEqual([
            'gpt-4o',
            'llama-3.3-70b-versatile',
            'mixtral-8x7b',
        ])
    })

    it('drops rows whose id is missing, blank, or not a string', () => {
        const data = {
            data: [
                { id: 'kept' },
                { id: '' },
                { id: '   ' },
                { id: 42 },
                { id: null },
                {},
            ],
        }
        const result = filterAndStructureModelsPayload('openai', data, [])
        expect(result.models).toEqual(['kept'])
    })

    it('drops active:false (Groq marks deprecated this way)', () => {
        const data = {
            data: [
                { id: 'alive-model' },
                { id: 'dead-model', active: false },
                { id: 'other-alive', active: true },
            ],
        }
        const result = filterAndStructureModelsPayload('groq', data, [])
        expect(result.models).toEqual(['alive-model', 'other-alive'])
    })

    it('drops the non-chat id regex matches (whisper/embed/tts/…)', () => {
        const data = {
            data: [
                { id: 'gpt-4o' },
                { id: 'whisper-large-v3' },
                { id: 'tts-1' },
                { id: 'text-embedding-3-small' },
                { id: 'playai-tts' },
                { id: 'llama-guard-4' },
                { id: 'omni-moderation-latest' },
                { id: 'dalle-3' },
                { id: 'stable-diffusion-xl' },
                { id: 'gpt-realtime-mini' },
                { id: 'gpt-4o-audio-preview' },
                { id: 'image-gen-2' },
                { id: 'orpheus-tts' },
            ],
        }
        const result = filterAndStructureModelsPayload('openai', data, [])
        expect(result.models).toEqual(['gpt-4o'])
    })

    it('honours the blacklist (case-sensitive exact id match)', () => {
        const data = {
            data: [
                { id: 'gpt-4o' },
                { id: 'gpt-4-deprecated' },
                { id: 'claude-sonnet-5-5' },
            ],
        }
        const result = filterAndStructureModelsPayload(
            'anthropic',
            data,
            ['gpt-4-deprecated', 'this-id-not-in-payload'],
        )
        expect(result.models).toEqual(['claude-sonnet-5-5', 'gpt-4o'])
    })

    it('maps context_window / max_completion_tokens / owned_by into meta', () => {
        const data = {
            data: [
                {
                    id: 'gpt-4o',
                    context_window: 128000,
                    max_completion_tokens: 16384,
                    owned_by: 'openai',
                },
                {
                    id: 'thin-model',
                    // no metadata fields → all undefined
                },
            ],
        }
        const result = filterAndStructureModelsPayload('openai', data, [])
        expect(result.meta?.['gpt-4o']).toEqual({
            context: 128000,
            maxOut: 16384,
            ownedBy: 'openai',
        })
        expect(result.meta?.['thin-model']).toEqual({
            context: undefined,
            maxOut: undefined,
            ownedBy: undefined,
        })
    })

    it('rejects a filtered id even if its meta looks complete', () => {
        // Blacklisted id must not leak into meta either, else the
        // picker tooltip resurrects the "ghost model" bug.
        const data = {
            data: [
                { id: 'kept', context_window: 10 },
                { id: 'banned', context_window: 20 },
            ],
        }
        const result = filterAndStructureModelsPayload('openai', data, ['banned'])
        expect(result.models).toEqual(['kept'])
        expect(result.meta).toEqual({ kept: { context: 10, maxOut: undefined, ownedBy: undefined } })
    })
})
