const FIRST_DELAY = 1000
const LONGEST_DELAY = 30000

/** A connection that lasted this long was a working one: after it, the delays start over. */
export const STABLE_CONNECTION_MS = 10000

/** How long to wait before the next automatic try, after `tries` of them in a row: 1, 2, 4, 8, 16, then 30 s. */
export function reconnectDelay (tries: number): number {
    return Math.min(FIRST_DELAY * 2 ** tries, LONGEST_DELAY)
}
