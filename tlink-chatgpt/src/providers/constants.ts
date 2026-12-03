/**
 * Chat-request timeout + retry budget shared by every provider
 * client and by the component's own fetchPayload default values.
 * Kept in one place so a change in one propagates everywhere.
 */

export const CHAT_REQUEST_TIMEOUT_MS = 45_000
export const CHAT_REQUEST_MAX_RETRIES = 1
export const CHAT_REQUEST_RETRY_BASE_DELAY_MS = 1200
