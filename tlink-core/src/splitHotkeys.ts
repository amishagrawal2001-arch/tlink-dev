// The split keys used to be bound twice: the core defaults gave ⌘-D (Ctrl-Shift-D
// on Linux and Windows) to split-bottom, and the terminal plugin added the same
// key to split-right. The lists are merged, so that key always split right, the
// other split-right key did the same, and nothing split down. Configs that saved
// their hotkeys still hold those merged lists.

const FIXES = [
    { oldRight: ['⌘-D', '⌘-Shift-D'], oldBottom: ['⌘-D'], right: ['⌘-D'], bottom: ['⌘-Shift-D'] },
    { oldRight: ['Ctrl-Shift-D', 'Ctrl-Shift-S'], oldBottom: ['Ctrl-Shift-D'], right: ['Ctrl-Shift-D'], bottom: ['Ctrl-Shift-S'] },
]

function sameKeys (value: unknown, keys: string[]): boolean {
    if (!Array.isArray(value) || value.length !== keys.length) {
        return false
    }
    const have = value.map(key => String(key).toLowerCase()).sort()
    return keys.map(key => key.toLowerCase()).sort().every((key, i) => key === have[i])
}

/**
 * Gives saved split keys that still hold the old double binding the new
 * defaults: the shared key keeps splitting right, the other one splits down.
 * Keys the user changed are left alone. Returns whether anything changed.
 */
export function fixDoubleBoundSplitKeys (hotkeys: Record<string, unknown> | undefined | null): boolean {
    if (!hotkeys || typeof hotkeys !== 'object') {
        return false
    }
    for (const fix of FIXES) {
        if (sameKeys(hotkeys['split-right'], fix.oldRight) && sameKeys(hotkeys['split-bottom'], fix.oldBottom)) {
            hotkeys['split-right'] = [...fix.right]
            hotkeys['split-bottom'] = [...fix.bottom]
            return true
        }
    }
    return false
}
