export type TimeoutKind = 'first-byte' | 'idle'

export interface RequestTimers {
    /** Response headers arrived: stop the first-byte timer, start the stall timer. */
    headersReceived: () => void
    /** Body bytes arrived: restart the stall timer. */
    bytesReceived: () => void
    clear: () => void
    readonly firedKind: TimeoutKind | null
}

/**
 * Two-phase request timeout. `firstByteMs` bounds the wait for a response
 * (for a non-streamed request that includes generation time); after that,
 * `idleMs` bounds the gap between chunks. A single total timeout used to
 * cut off long but healthy streamed replies at 45 s.
 */
export function createRequestTimers (firstByteMs: number, idleMs: number, onTimeout: (kind: TimeoutKind) => void): RequestTimers {
    let timer: ReturnType<typeof setTimeout> | undefined = undefined
    let fired: TimeoutKind | null = null
    const arm = (kind: TimeoutKind, ms: number): void => {
        clearTimeout(timer)
        timer = setTimeout(() => {
            fired = kind
            onTimeout(kind)
        }, ms)
    }
    arm('first-byte', firstByteMs)
    return {
        headersReceived: () => arm('idle', idleMs),
        bytesReceived: () => {
            if (fired === null) {
                arm('idle', idleMs)
            }
        },
        clear: () => clearTimeout(timer),
        get firedKind () {
            return fired
        },
    }
}

export function describeTimeout (kind: TimeoutKind | null, firstByteMs: number, idleMs: number): string {
    return kind === 'idle'
        ? `The response stalled — no data from the provider for ${Math.round(idleMs / 1000)}s`
        : `Request timed out after ${Math.round(firstByteMs / 1000)}s waiting for a response`
}
