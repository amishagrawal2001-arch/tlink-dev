/**
 * A terminal tab restored at start-up has no screen until it is first shown,
 * and until then its session keeps everything the device prints, while what
 * is typed there still reaches the device. A command sent to it would run
 * with no output coming back, and the output would only appear once the user
 * opens the tab.
 */

/** The parts of a terminal tab this looks at. */
export interface HeldOutputTab {
    frontendIsReady?: boolean
    session?: { open?: boolean } | null
}

/** Whether the tab is connected but keeps its output until its screen starts. */
export function terminalOutputHeld (tab: HeldOutputTab): boolean {
    // `false`, not falsy: objects that aren't real terminal tabs don't have it.
    return tab.frontendIsReady === false && !!tab.session?.open
}

/** How long a shown tab gets to start its screen. */
export const SCREEN_START_TIMEOUT_MS = 5000

/**
 * Show the tab, wait until its screen has started, then go back to what the
 * user had in front of them, whether or not it started. Returns whether it did.
 */
export async function startTerminalScreen (
    steps: { started: () => boolean, show: () => void, restore: () => void },
    timeoutMs = SCREEN_START_TIMEOUT_MS,
    pollMs = 100,
): Promise<boolean> {
    if (steps.started()) {
        return true
    }
    try {
        steps.show()
        const until = Date.now() + timeoutMs
        while (!steps.started() && Date.now() < until) {
            await new Promise(resolve => setTimeout(resolve, pollMs))
        }
        return steps.started()
    } finally {
        steps.restore()
    }
}

/** For the agent and the user: why nothing was sent. */
export function heldOutputMessage (title: string): string {
    return `Not sent: ${title} hasn't been opened since the app started, and it didn't start when AI Chat showed it, so what the device prints can't reach AI Chat. Click its tab once, then run the command again.`
}
