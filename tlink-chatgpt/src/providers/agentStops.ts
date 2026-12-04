/**
 * When an OpenAI-shaped agent turn must not run its tool calls: the reply
 * was cut off, filtered, or a call's arguments arrived incomplete (a stream
 * that broke off mid-call; a truncated argument string would otherwise run
 * as `{}`).
 */

/** Why this turn must not run its tool calls (from finish_reason), or undefined. */
export function openAiStopNotice (finishReason: string): string | undefined {
    if (finishReason === 'length') {
        return 'The reply was cut off at the Max Tokens limit before it finished, so nothing from it was run. Raise **Max Tokens** in Settings → Generation and resend.'
    }
    if (finishReason === 'content_filter') {
        return 'The provider\'s content filter stopped the reply, so nothing from it was run.'
    }
    return undefined
}

/** Names of tool calls whose arguments are present but not a complete JSON object. */
export function incompleteToolCalls (toolCalls: unknown[]): string[] {
    const broken: string[] = []
    for (const call of toolCalls) {
        const fn = (call as { function?: { name?: unknown, arguments?: unknown } } | null)?.function
        const args = fn?.arguments
        if (typeof args !== 'string' || !args.trim()) {
            continue
        }
        let parsed: unknown = null
        try {
            parsed = JSON.parse(args)
        } catch {
            parsed = null
        }
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            broken.push(typeof fn?.name === 'string' && fn.name ? fn.name : 'unnamed')
        }
    }
    return broken
}
