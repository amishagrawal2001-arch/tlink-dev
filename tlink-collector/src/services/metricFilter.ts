/**
 * The profile's metric filter as a regex, shared by every source. An
 * invalid regex falls back to a plain substring match instead of
 * silently dropping everything.
 */
export function compileFilter (filter: string | null | undefined): RegExp | null {
    if (!filter) { return null }
    try {
        return new RegExp(filter)
    } catch {
        // Invalid regex: fall back to substring match wrapped in a safe regex.
        const escaped = filter.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        return new RegExp(escaped)
    }
}
