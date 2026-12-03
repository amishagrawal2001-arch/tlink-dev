/**
 * Pure transform: raw /models payload → { models, meta }. Shared
 * filter: drops ids that aren't chat-completion models (whisper /
 * orpheus / playai / guard / safeguard / moderation / embeddings /
 * dalle / image-gen / audio / realtime / stable-diffusion), drops
 * active:false entries (Groq marks deprecated this way), and drops
 * anything on the per-provider persisted blacklist.
 *
 * Kept as a free function (not a method) so it can be unit-tested
 * against a fixture payload without instantiating the component.
 */

import type { ProviderModelsResult } from './chatProvider'

const NON_CHAT_PATTERN =
    /whisper|\btts\b|orpheus|playai|guard|moderation|embed(?:ding)?s?\b|dall-?e|stable-diffusion|realtime|\baudio\b|image-?gen/i

interface RawModel {
    id?: string
    active?: boolean
    context_window?: number
    max_completion_tokens?: number
    owned_by?: string
}

export function filterAndStructureModelsPayload (
    _provider: string,
    // Raw payload shape varies across providers — keep it loose at
    // the boundary, narrow inside.
    data: unknown,
    blacklist: readonly string[],
): ProviderModelsResult {
    const blacklistSet = new Set(blacklist)
    // Callers hand us raw JSON.parse output or null, so guard the
    // cast — a `data as {...}` on null throws at `.data` access.
    if (data === null || typeof data !== 'object') {
        return { models: [], meta: {} }
    }
    const rows = (data as { data?: RawModel[] }).data
    const filtered = Array.isArray(rows)
        ? rows.filter((m): m is RawModel & { id: string } => {
            if (typeof m.id !== 'string' || !m.id.trim()) { return false }
            if (m.active === false) { return false }
            if (NON_CHAT_PATTERN.test(m.id)) { return false }
            if (blacklistSet.has(m.id)) { return false }
            return true
        })
        : []
    const models = Array.from(new Set(filtered.map(m => m.id))).sort()
    const meta: Record<string, { context?: number, maxOut?: number, ownedBy?: string }> = {}
    for (const m of filtered) {
        meta[m.id] = {
            context: typeof m.context_window === 'number' ? m.context_window : undefined,
            maxOut: typeof m.max_completion_tokens === 'number' ? m.max_completion_tokens : undefined,
            ownedBy: typeof m.owned_by === 'string' ? m.owned_by : undefined,
        }
    }
    return { models, meta }
}
