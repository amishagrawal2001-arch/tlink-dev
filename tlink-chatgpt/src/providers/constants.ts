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
/**
 * A model server on this computer or the user's own reads the whole prompt
 * before it sends a byte: an agent request with four switches' health
 * findings took over 2 minutes with llama3.1:8b on a PC's CPU.
 */
export const LOCAL_FIRST_BYTE_TIMEOUT_MS = 600_000
const LOCAL_PROVIDERS = ['ollama', 'tabby']

/** The wait for a response's first byte: longer for a local model server. */
export function firstByteTimeout (provider: string, remoteMs: number): number {
    return LOCAL_PROVIDERS.includes(provider) ? Math.max(remoteMs, LOCAL_FIRST_BYTE_TIMEOUT_MS) : remoteMs
}
export const CHAT_REQUEST_MAX_RETRIES = 1
export const CHAT_REQUEST_RETRY_BASE_DELAY_MS = 1200
