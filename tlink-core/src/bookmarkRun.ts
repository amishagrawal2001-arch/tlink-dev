/** A split tab's focused pane, or the tab itself. */
function focusedPane (tab: unknown): unknown {
    const split = tab as { getFocusedTab?: unknown } | null
    if (typeof split?.getFocusedTab === 'function') {
        return split.getFocusedTab()
    }
    return tab ?? null
}

/**
 * Types a bookmark's command into the focused terminal and presses Enter,
 * the way the keyboard would: through the terminal tab's `sendInput` (the
 * same path as typed keys), each line ended with `\r`. A split tab runs it in
 * its focused pane. Returns false, typing nothing, when no terminal is
 * focused; a blank command types nothing and counts as run.
 */
export function runBookmarkCommand (activeTab: unknown, command: string): boolean {
    const terminal = focusedPane(activeTab) as { sendInput?: unknown } | null
    const sendInput = terminal?.sendInput
    if (typeof sendInput !== 'function') {
        return false
    }
    const lines = command.replace(/\r\n?/g, '\n').replace(/\n+$/, '')
    if (lines.trim()) {
        sendInput.call(terminal, lines.replace(/\n/g, '\r') + '\r')
    }
    return true
}

export const NO_TERMINAL_FOR_BOOKMARK = 'Click into a terminal first: a bookmark runs in the focused terminal.'
