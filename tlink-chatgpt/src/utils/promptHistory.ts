/**
 * Next ↑/↓ recall position. `cursor` -1 means "editing the draft".
 * direction -1 = older (↑), +1 = newer (↓). Going newer than the newest
 * entry returns to the draft; going older than the oldest stays on it.
 * (Both edges were swapped: ↓ from the newest was stuck, and ↑ past the
 * oldest jumped back to the draft.)
 */
export function stepPromptHistory (length: number, cursor: number, direction: -1 | 1): { cursor: number, restoreDraft: boolean } {
    if (!length) {
        return { cursor: -1, restoreDraft: false }
    }
    if (cursor === -1) {
        return direction === -1 ? { cursor: length - 1, restoreDraft: false } : { cursor: -1, restoreDraft: false }
    }
    const next = cursor + direction
    if (next >= length) {
        return { cursor: -1, restoreDraft: true }
    }
    return { cursor: Math.max(0, next), restoreDraft: false }
}
