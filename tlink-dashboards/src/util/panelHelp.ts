/**
 * The user's open/closed choice for a side panel's help section, or null
 * if they haven't made one (the panel then decides, e.g. open while empty).
 * Per window profile, in localStorage; storage errors mean "no choice".
 */
export function readHelpOpen (panel: string): boolean|null {
    try {
        const value = window.localStorage.getItem(`tlink.panelHelp.${panel}`)
        return value === 'open' ? true : value === 'closed' ? false : null
    } catch {
        return null
    }
}

export function writeHelpOpen (panel: string, open: boolean): void {
    try {
        window.localStorage.setItem(`tlink.panelHelp.${panel}`, open ? 'open' : 'closed')
    } catch {
        // Not remembered; the toggle still works for this session.
    }
}
