const FIRST_DELAY = 1000
const LONGEST_DELAY = 30000

/** A connection that lasted this long was a working one: after it, the delays start over. */
export const STABLE_CONNECTION_MS = 10000

/** A session that ends this soon after its login script ran: the login probably failed (devices wait a minute or so for another one). */
export const FAILED_LOGIN_MS = 120000

/** Failed logins in a row before the tab waits for a key: many devices lock the account after a few. */
export const MAX_FAILED_LOGINS = 3

/** Sessions in a row that ended soon after the login before the tab waits for a key: something on the device ends them. */
export const MAX_SHORT_SESSIONS = 5

/** How long to wait before the next automatic try, after `tries` of them in a row: 1, 2, 4, 8, 16, then 30 s. */
export function reconnectDelay (tries: number): number {
    return Math.min(FIRST_DELAY * 2 ** tries, LONGEST_DELAY)
}
