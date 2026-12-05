/**
 * Chat-request timeout + retry budget shared by every provider
 * client and by the component's own fetchPayload default values.
 * Kept in one place so a change in one propagates everywhere.
 */

/** Max wait for the response headers of a streamed request. */
export const CHAT_REQUEST_TIMEOUT_MS = 45_000
/** Max gap between chunks once a response has started. */
export const CHAT_STREAM_IDLE_TIMEOUT_MS = 45_000
/** Max wait for a non-streamed reply (agent mode, Gemini): headers arrive only after generation. */
export const CHAT_NONSTREAM_TIMEOUT_MS = 120_000
export const CHAT_REQUEST_MAX_RETRIES = 1
export const CHAT_REQUEST_RETRY_BASE_DELAY_MS = 1200
