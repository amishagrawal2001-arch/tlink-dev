import { matchesAllowedPrefix } from './commandSafety'

// Words that make a line a request in English ("show me the down links",
// "ping the core router") rather than a command for the device.
const ENGLISH_WORDS = new Set([
    'a', 'an', 'the', 'me', 'my', 'us', 'our', 'you', 'your', 'i', 'it', 'its',
    'is', 'are', 'was', 'were', 'be', 'of', 'and', 'or', 'to', 'for', 'about', 'with',
    'what', 'which', 'why', 'how', 'where', 'when', 'whether', 'if',
    'can', 'could', 'would', 'should', 'please', 'all', 'any', 'some', 'this', 'that', 'them',
])

/**
 * True when the whole chat message is a command typed for the device
 * (`show interfaces terse`, `cli -c "show bgp summary"`) rather than a
 * question about one. Without agent mode nothing can run it, and a model
 * asked about it tends to invent the output, so the chat says so instead
 * of sending it. Deliberately narrow: one line, a known command prefix,
 * no question mark, no plain-English words outside quotes.
 */
export function isTypedCommand (text: string, allowedPrefixes: string[]): boolean {
    const line = text.trim()
    if (!line || /[\r\n]/.test(line) || line.length > 300 || line.endsWith('?')) {
        return false
    }
    const normalized = line.replace(/\s+/g, ' ')
    if (/^cli -c\s+\S/i.test(normalized)) {
        return true
    }
    if (!matchesAllowedPrefix(normalized, allowedPrefixes)) {
        return false
    }
    const unquoted = normalized.replace(/"[^"]*"|'[^']*'/g, ' ')
    return !unquoted.toLowerCase().split(/[^a-z]+/).some(word => ENGLISH_WORDS.has(word))
}

export interface AgentOffReplyInput {
    command: string
    /** True when the provider can run agent mode (it is only switched off). */
    agentSupported: boolean
    providerLabel: string
}

/**
 * The chat's own reply to a typed command while agent mode can't run it:
 * says nothing ran, and lists the command under "Suggested commands:" so
 * it becomes a card with a Run button.
 */
export function agentOffCommandReply (input: AgentOffReplyInput): string {
    const shown = input.command.includes('`') ? input.command : `\`${input.command}\``
    const why = input.agentSupported
        ? 'Agent mode is off'
        : `${input.providerLabel} can't run commands`
    const how = input.agentSupported
        ? 'turn on Agent mode (the Agent button at the top of this chat) and I\'ll run commands myself'
        : 'switch to a provider that supports Agent mode (OpenAI-compatible, Ollama, Groq or Anthropic)'
    return [
        `${why}, so nothing was run: I can't see the output of ${shown}, and I won't guess it.`,
        `Run it from the card below, or ${how}.`,
        '',
        'Suggested commands:',
        `- ${shown}`,
    ].join('\n')
}
