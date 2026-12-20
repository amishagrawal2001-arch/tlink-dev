export type TabCloseAction = 'others' | 'right' | 'left'

/**
 * The "close several tabs" items worth showing for the tab at `index` of
 * `count` top-level tabs: only those that would close something.
 */
export function tabCloseActions (index: number, count: number): TabCloseAction[] {
    if (index < 0 || index >= count) {
        return []
    }
    const actions: TabCloseAction[] = []
    if (count > 1) {
        actions.push('others')
    }
    if (index < count - 1) {
        actions.push('right')
    }
    if (index > 0) {
        actions.push('left')
    }
    return actions
}
