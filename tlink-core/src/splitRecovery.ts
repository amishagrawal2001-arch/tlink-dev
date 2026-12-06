/**
 * True when a saved tab token holds at least one tab: any token other than
 * a split (`app:split-tab`), or a split with a tab at any depth. A split
 * whose tabs can't be saved (AI Chat has no recovery provider) serialised
 * with no children; restoring that gave a blank tab with no title, which
 * was saved again and came back on every start.
 */
export function splitTokenHasTabs (token: unknown): boolean {
    if (!token || typeof token !== 'object') {
        return false
    }
    const { type, children } = token as { type?: unknown, children?: unknown }
    if (type !== 'app:split-tab') {
        return true
    }
    return Array.isArray(children) && children.some(child => splitTokenHasTabs(child))
}
