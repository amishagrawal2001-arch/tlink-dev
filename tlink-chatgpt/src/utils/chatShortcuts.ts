/**
 * AI Chat's own shortcuts, clear of the app's hotkeys on each system:
 *
 * - Target terminal: ⌘⌥T on macOS, Ctrl+Alt+Shift+T on Windows and Linux.
 *   Ctrl+Alt+T was the app's "switch profile" there (both opened), and on
 *   macOS ⌥ turns T into †, so the old check never matched.
 * - Chat settings: ⌘⌥, on macOS, Ctrl+Alt+, on Windows and Linux.
 *   Ctrl/Cmd+Shift+, is the app's "combine tabs" on every system.
 *
 * The app's hotkeys don't wait for preventDefault, so a shared key does both.
 */
export type ChatShortcut = 'terminal-selector' | 'settings'

/** The parts of a KeyboardEvent the shortcuts look at. */
export interface ShortcutKeys {
    key: string
    code: string
    ctrlKey: boolean
    metaKey: boolean
    altKey: boolean
    shiftKey: boolean
}

/** Which of AI Chat's shortcuts `event` is on `platform` (Node's process.platform), if any. */
export function chatShortcutFor (event: ShortcutKeys, platform: string): ChatShortcut | null {
    const key = String(event.key || '').toLowerCase()
    if (platform === 'darwin') {
        // ⌥ changes the character, so the physical key.
        if (!event.metaKey || !event.altKey || event.ctrlKey || event.shiftKey) {
            return null
        }
        if (event.code === 'KeyT') {
            return 'terminal-selector'
        }
        return event.code === 'Comma' ? 'settings' : null
    }
    if (!event.ctrlKey || !event.altKey || event.metaKey) {
        return null
    }
    if (event.shiftKey && (event.code === 'KeyT' || key === 't')) {
        return 'terminal-selector'
    }
    // Not when Ctrl+Alt (AltGr on Windows) types a character with that key instead.
    if (!event.shiftKey && event.code === 'Comma' && key === ',') {
        return 'settings'
    }
    return null
}

/** How the page names a shortcut on `platform`. */
export function chatShortcutLabel (shortcut: ChatShortcut, platform: string): string {
    const mac = platform === 'darwin'
    if (shortcut === 'terminal-selector') {
        return mac ? '⌘⌥T' : 'Ctrl+Alt+Shift+T'
    }
    return mac ? '⌘⌥,' : 'Ctrl+Alt+,'
}
