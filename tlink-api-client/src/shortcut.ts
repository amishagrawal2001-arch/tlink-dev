/** A key with this computer's own modifier, as the user guide writes it: Cmd+Enter on a Mac, Ctrl+Enter elsewhere. */
export function shortcut (key: string, platform = navigator.platform): string {
    return `${/^mac/i.test(platform) ? 'Cmd' : 'Ctrl'}+${key}`
}
