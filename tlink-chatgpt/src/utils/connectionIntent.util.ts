import { trimBothOf, trimEndOf } from './textEnds'

export type ConnectionProtocol = 'ssh' | 'telnet'

export interface ParsedSshCredentials {
    user?: string
    password?: string
    port?: number
}

export interface ParsedSshHost {
    host: string
    user?: string
    port?: number
}

export function cleanConnectionTarget (value: string): string | null {
    if (!value) {
        return null
    }
    let target = trimBothOf(value.trim(), /["'`]/)
    target = trimEndOf(target, /[?.!,;:\s]/)
    target = target.replace(/\s(?:please|pls|now)$/i, '').trim()
    return target.length ? target : null
}

/**
 * True when `value` is one of the syntax words that only name an
 * SSH/Telnet concept, not an actual host. Shared by parseHostTargets
 * (greedy last-resort regex fallback) and extractTargetWithLocalLlm
 * (the local 20B extractor loves to answer "ssh" for "open ssh
 * connection" when no device is named). Centralising the list keeps
 * the open-side and extractor guards from drifting apart.
 */
export function isBareConnectionSyntax (value: string | null | undefined): boolean {
    if (!value) {
        return false
    }
    const trimmed = value.trim()
    return /^(?:ssh|telnet)$/i.test(trimmed)
        || /^(?:connection|connections|session|sessions|tab|tabs|host|hosts|device|devices)$/i.test(trimmed)
        || /^(?:ssh|telnet)\s+(?:connection|connections|session|sessions|tab|tabs)$/i.test(trimmed)
}

export function stripLeadingStopwords (value: string): string {
    const stopwords = [
        'to',
        'with',
        'for',
        'at',
        'into',
        'on',
        'via',
        'using',
        'from',
        'host',
        'device',
        'server',
        'router',
        'switch',
        'named',
        'called',
    ]
    let result = value.trim()
    let changed = true
    while (changed) {
        changed = false
        for (const word of stopwords) {
            if (result.toLowerCase().startsWith(`${word} `)) {
                result = result.slice(word.length).trim()
                changed = true
            }
        }
    }
    return result
}

export function normalizeHostToken (value: string): string {
    let hostPart = value.trim()
    hostPart = hostPart.replace(/^(?:ssh|telnet)\s+/i, '')
    hostPart = hostPart.replace(/^(?:connections?|sessions?|tabs?|devices?|hosts?)\s+(?:to|with|for|at)\s+/i, '')
    hostPart = hostPart.replace(/^(?:connections?|sessions?|tabs?|devices?|hosts?)\s+/i, '')
    hostPart = hostPart.replace(/^(?:to|with|for|at|into|on|via|using|from)\s+/i, '')
    hostPart = stripLeadingStopwords(hostPart)
    return hostPart.trim()
}

export function stripCredentialSuffix (value: string): string {
    return value.replace(/\s+(?:user(?:name)?|pass(?:word)?)\b.*$/i, '').trim()
}

// Verbs/phrases that commonly follow "and" to introduce a follow-up
// action rather than another host. Used by stripTrailingActionClause
// to prevent "ssh foo and check interfaces" splitting into two hosts.
const TRAILING_ACTION_PATTERN = /\s+and\s+(?:then\s+)?(?:check|show|get|verify|run|execute|analyze|display|list|dump|monitor|watch|tail|look|see|print|describe|inspect|troubleshoot|diagnose|debug|capture|collect|test|ping|traceroute|trace|grep|find|open|start|stop|restart|reload|reboot|restart|save|commit|configure|set)\b.*$/i

export function stripTrailingActionClause (value: string): string {
    return value.replace(TRAILING_ACTION_PATTERN, '').trim()
}

export function splitTargets (value: string): string[] {
    if (!value) {
        return []
    }
    // Chop the "and <verb>…" tail BEFORE the " and " → "," rewrite,
    // so follow-up action clauses don't bleed into the host list.
    const trimmed = stripTrailingActionClause(value)
    const normalized = trimmed.replace(/\s+and\s+/gi, ',')
    return normalized
        .split(/[;,]/)
        .map(item => cleanConnectionTarget(item) ?? '')
        .filter(item => item.length > 0)
}

export function normalizeGroupTarget (value: string | null | undefined): string | null {
    const cleaned = cleanConnectionTarget(value ?? '')
    if (!cleaned) {
        return null
    }
    const target = cleaned
        .replace(/^profile\s+group\s*/i, '')
        .replace(/\s+profile\s+group$/i, '')
        .replace(/^group\s*/i, '')
        .replace(/\s+group$/i, '')
        .trim()
    if (!target) {
        return null
    }
    if (/^(group|profile|profile\s+group|all|devices?)$/i.test(target)) {
        return null
    }
    return target
}

/** Longest request the patterns below are tried on: enough for well over 100 device names. */
const MAX_REQUEST_LENGTH = 4000

/** A request with each run of spaces as one, so that the patterns below stay quick on any text. */
function singleSpaced (prompt: string): string {
    return prompt.trim().replace(/[^\S\r\n]+/g, ' ')
}

export function parseGroupTarget (request: string): string | null {
    const prompt = singleSpaced(request)
    if (prompt.length > MAX_REQUEST_LENGTH) {
        return null
    }
    const patterns = [
        /all\s+devices?\s+(?:in|under)\s+(?<target>.+?)\s+profile\s+group\b/i,
        /(?:in|under)\s+(?<target>.+?)\s+profile\s+group\b/i,
        /(?<target>.+?)\s+profile\s+group\b/i,
        /all\s+devices?\s+(?:in|under)\s+(?:profile\s+group|group|profile)\s*[:=]?\s+(?<target>.+)$/i,
        /profile\s+group\s*[:=]?\s+(?<target>.+)$/i,
        /device\s+in\s+(?:group\/profile|group|profile)\s*[:=]?\s+(?<target>.+)$/i,
        /for\s+(?:device\s+in\s+)?(?:group\/profile|group|profile)\s*[:=]?\s+(?<target>.+)$/i,
        /(?:group\/profile|group|profile(?!\s+group))\s*[:=]?\s+(?<target>.+)$/i,
    ]

    for (const pattern of patterns) {
        const match = prompt.match(pattern)
        if (!match) {
            continue
        }
        const raw = match.groups?.target ?? match[1]
        const cleaned = normalizeGroupTarget(raw)
        if (cleaned) {
            return cleaned
        }
    }

    return null
}

export function parseHostTargets (request: string, protocol: ConnectionProtocol): string[] {
    const prompt = singleSpaced(request)
    if (prompt.length > MAX_REQUEST_LENGTH) {
        return []
    }
    const patterns = protocol === 'telnet'
        ? [
            /open\s+telnet\s+connection\s+(?:with|to)\s+(?<target>.+)$/i,
            /open\s+telnet\s+session\s+(?:with|to)\s+(?<target>.+)$/i,
            /\btelnet\s+(?<target>.+)$/i,
        ]
        : [
            /open\s+(?:an?\s+)?ssh\s+connection\s+(?:with|to)\s+(?<target>.+)$/i,
            /open\s+(?:an?\s+)?ssh\s+session\s+(?:with|to)\s+(?<target>.+)$/i,
            /open\s+(?:an?\s+)?ssh\s+connections?\s+(?<target>.+)$/i,
            /\bssh\s+(?:to|into)\s+(?<target>.+)$/i,
            /\bssh\s+connections?\s+(?<target>.+)$/i,
            /\bssh\s+(?<target>.+)$/i,
        ]

    const sharedPatterns = [
        /\bconnect\s+to\s+(?<target>.+)$/i,
        /for\s+device\s+(?<target>.+)$/i,
        /\bdevice\s+(?<target>.+)$/i,
    ]

    for (const pattern of [...patterns, ...sharedPatterns]) {
        const match = prompt.match(pattern)
        if (!match) {
            continue
        }
        const raw = match.groups?.target ?? match[1]
        const cleaned = stripCredentialSuffix(cleanConnectionTarget(raw) ?? '')
        // The last-resort `\bssh\s+(?<target>.+)$` pattern greedily
        // treats the bare word "connection"/"session" as a host name,
        // so "open ssh connection" gets routed as "ssh connection"
        // and opens a doomed connection to a host called "connection".
        // Fall through to the next pattern — none of them will match
        // either, and the empty result makes the handler prompt the
        // user for a real target. parseDisconnectTargets already has
        // the twin of this guard.
        if (isBareConnectionSyntax(cleaned)) {
            continue
        }
        return splitTargets(cleaned)
    }

    return []
}

export function parseDisconnectTargets (request: string, protocol: ConnectionProtocol): string[] {
    const prompt = singleSpaced(request)
    if (prompt.length > MAX_REQUEST_LENGTH) {
        return []
    }
    const action = '(?:close|disconnect|terminate|end|kill|stop)'
    const protocolToken = protocol === 'telnet' ? 'telnet' : 'ssh'
    const patterns = [
        new RegExp(`${action}\\s+(?:all\\s+)?${protocolToken}\\s+(?:connections?|sessions?|tabs?)\\s+(?:to|for|with)\\s+(?<target>.+)$`, 'i'),
        new RegExp(`${action}\\s+${protocolToken}\\s+(?:connections?|sessions?|tabs?)\\s+(?:to|for|with)\\s+(?<target>.+)$`, 'i'),
        new RegExp(`${action}\\s+${protocolToken}\\s+(?:to|from|for|with)\\s+(?<target>.+)$`, 'i'),
        new RegExp(`${action}\\s+(?:${protocolToken}\\s+)?(?:connection|session|tab)\\s+(?:to|for|with)\\s+(?<target>.+)$`, 'i'),
        new RegExp(`${action}\\s+${protocolToken}\\s+(?<target>.+)$`, 'i'),
        new RegExp(`${action}\\s+(?<target>.+)$`, 'i'),
    ]

    for (const pattern of patterns) {
        const match = prompt.match(pattern)
        if (!match) {
            continue
        }
        const raw = match.groups?.target ?? match[1]
        const cleaned = stripCredentialSuffix(cleanConnectionTarget(raw) ?? '')
        // eslint-disable-next-line @typescript-eslint/no-use-before-define
        const patternTarget = extractPatternTargetFromPhrase(cleaned) ?? cleaned
        if (!patternTarget
            // eslint-disable-next-line @typescript-eslint/no-use-before-define
            || isDisconnectAllPrompt(cleaned)
            || /^(?:connection|connections|session|sessions|tab|tabs)$/i.test(patternTarget)
            || /^(?:ssh|telnet)\s*(?:connection|connections|session|sessions|tab|tabs)?$/i.test(patternTarget)) {
            return []
        }
        return splitTargets(patternTarget)
    }

    return []
}

/** Stands in for a typed SSH password in stored chat history. */
export const MASKED_PASSWORD = '••••••'

export function parseSshCredentials (prompt: string): ParsedSshCredentials {
    const credentials: ParsedSshCredentials = {}

    const slashMatch = /user\s*\/\s*pass(?:word)?\s*(?:[:=]\s*)?(?<user>[^\s/]{1,256})\s*\/\s*(?<pass>[^\s,]+)/i.exec(prompt)
    if (slashMatch?.groups) {
        credentials.user = slashMatch.groups.user
        credentials.password = slashMatch.groups.pass
    }

    const combinedMatch = /user(?:name)?\s*(?:,\s*)?pass(?:word)?\s*[-:=]\s*(?<user>[^\s/]{1,256})\s*\/\s*(?<pass>[^\s,]+)/i.exec(prompt)
    if (combinedMatch?.groups) {
        credentials.user = combinedMatch.groups.user
        credentials.password = combinedMatch.groups.pass
    }

    if (!credentials.user) {
        const userMatch = /\buser(?:name)?\b\s*(?:[:=,-]\s*)?(?<user>[^\s,]+)/i.exec(prompt)
        if (userMatch?.groups?.user) {
            credentials.user = userMatch.groups.user
        }
    }

    if (!credentials.password) {
        const passMatch = /\bpass(?:word)?\b\s*(?:[:=,-]\s*)?(?<pass>[^\s,]+)/i.exec(prompt)
        if (passMatch?.groups?.pass) {
            credentials.password = passMatch.groups.pass
        }
    }

    const portMatch = /\bport\b\s*(?:[:=,-]\s*)?(?<port>\d{2,5})/i.exec(prompt)
    if (portMatch?.groups?.port) {
        credentials.port = Number(portMatch.groups.port)
    }

    // A stored message has its password masked; re-sending it (Regenerate)
    // must not try — or save to the keychain — the mask as a password.
    if (credentials.password === MASKED_PASSWORD) {
        delete credentials.password
    }

    return credentials
}

// Same shapes parseSshCredentials accepts, with the password value in group 2.
const PASSWORD_VALUE_PATTERNS = [
    /(user(?:name)?\s*(?:,\s*)?pass(?:word)?\s*[-:=]\s*[^\s/]{1,256}\s*\/\s*)([^\s,]+)/i,
    /(user\s*\/\s*pass(?:word)?\s*(?:[:=]\s*)?[^\s/]{1,256}\s*\/\s*)([^\s,]+)/i,
    /(\bpass(?:word)?\b\s*(?:[:=,-]\s*)?)([^\s,]+)/i,
]

/**
 * The prompt with a typed SSH password replaced by MASKED_PASSWORD, for
 * storing in chat history (config.yaml) and anything sent off the local
 * connect handler. Unchanged when no password was parsed.
 */
export function maskTypedCredentials (prompt: string): string {
    if (!parseSshCredentials(prompt).password) {
        return prompt
    }
    for (const pattern of PASSWORD_VALUE_PATTERNS) {
        if (pattern.test(prompt)) {
            return prompt.replace(pattern, (_match, lead: string) => `${lead}${MASKED_PASSWORD}`)
        }
    }
    return prompt
}

export function parseHostToken (value: string): ParsedSshHost | null {
    const cleaned = stripCredentialSuffix(cleanConnectionTarget(value) ?? '')
    if (!cleaned) {
        return null
    }

    let hostPart = normalizeHostToken(cleaned)
    let user: string | undefined = undefined
    let port: number | undefined = undefined

    if (hostPart.includes('@')) {
        const idx = hostPart.lastIndexOf('@')
        user = hostPart.slice(0, idx)
        hostPart = hostPart.slice(idx + 1)
    }

    if (hostPart.startsWith('[') && hostPart.includes(']')) {
        const end = hostPart.indexOf(']')
        const after = hostPart.slice(end + 1)
        if (after.startsWith(':')) {
            const parsed = Number(after.slice(1))
            if (Number.isFinite(parsed)) {
                port = parsed
            }
        }
        hostPart = hostPart.slice(1, end)
    } else {
        const parts = hostPart.split(':')
        if (parts.length === 2 && /^\d+$/.test(parts[1])) {
            port = Number(parts[1])
            ;[hostPart] = parts
        }
    }

    return hostPart ? { host: hostPart, user, port } : null
}

export function parseRegexLiteral (value: string): RegExp | null {
    if (!value.startsWith('/') || value.length < 2) {
        return null
    }
    const lastSlash = value.lastIndexOf('/')
    if (lastSlash <= 0) {
        return null
    }
    const pattern = value.slice(1, lastSlash)
    const rawFlags = value.slice(lastSlash + 1) || 'i'
    const flags = rawFlags.replace('g', '') || 'i'
    try {
        return new RegExp(pattern, flags)
    } catch {
        return null
    }
}

export function isPatternTarget (value: string): boolean {
    return value.includes('*') || value.includes('?') || !!parseRegexLiteral(value)
}

export function extractPatternTargetFromPhrase (value: string): string | null {
    const cleaned = cleanConnectionTarget(value)
    if (!cleaned) {
        return null
    }
    if (isPatternTarget(cleaned)) {
        return cleaned
    }

    const regexMatch = /(?:regex|regexp|pattern|matches|matching)\s+(?<pattern>\/.+\/[a-z]*)/i.exec(cleaned)
    if (regexMatch?.groups?.pattern) {
        return regexMatch.groups.pattern.trim()
    }

    const startsMatch = /(?:starts with|starting with|begins with|prefix(?: is)?)\s+(?<value>.+)$/i.exec(cleaned)
    if (startsMatch?.groups?.value) {
        const token = cleanConnectionTarget(startsMatch.groups.value)
        return token ? `${token}*` : null
    }

    const endsMatch = /(?:ends with|ending with|finishes with|suffix(?: is)?)\s+(?<value>.+)$/i.exec(cleaned)
    if (endsMatch?.groups?.value) {
        const token = cleanConnectionTarget(endsMatch.groups.value)
        return token ? `*${token}` : null
    }

    const containsMatch = /(?:contains|containing|includes|including|with string)\s+(?<value>.+)$/i.exec(cleaned)
    if (containsMatch?.groups?.value) {
        const token = cleanConnectionTarget(containsMatch.groups.value)
        return token ? `*${token}*` : null
    }

    return null
}

export function buildTargetMatcher (target: string): (value: string) => boolean {
    const regex = parseRegexLiteral(target)
    if (regex) {
        return value => regex.test(value)
    }
    if (target.includes('*') || target.includes('?')) {
        const escaped = target.replace(/[.+^${}()|[\]\\]/g, '\\$&')
        const pattern = `^${escaped.replace(/\*/g, '.*').replace(/\?/g, '.')}$`
        const wildcard = new RegExp(pattern, 'i')
        return value => wildcard.test(value)
    }
    const normalized = target.toLowerCase()
    return value => value.toLowerCase() === normalized
}

export function normalizeCloseTarget (value: string): string | null {
    const cleaned = cleanConnectionTarget(value) ?? ''
    if (!cleaned) {
        return null
    }
    const parsed = parseHostToken(cleaned)
    return parsed?.host ?? cleaned
}

export function normalizeOpenTargets (targets: string[]): { directTargets: string[], patternTargets: string[] } {
    const directTargets: string[] = []
    const patternTargets: string[] = []
    for (const target of targets) {
        const pattern = extractPatternTargetFromPhrase(target)
        if (pattern) {
            patternTargets.push(pattern)
            continue
        }
        if (isPatternTarget(target)) {
            patternTargets.push(target)
            continue
        }
        directTargets.push(target)
    }
    return { directTargets, patternTargets }
}

// Connect/disconnect prompts are handled locally, before the model sees
// them, so detection only fires on an explicit command at the start of a
// single-line prompt. Questions ("why did my BGP session end?", "how do I
// ssh to a box?") and pasted output (a Cisco config ends with `end`) go to
// the model instead.
const POLITE_PREFIX = /^(?:please\s+|kindly\s+|(?:can|could|would|will)\s+you\s+(?:please\s+)?)/i
const DISCONNECT_VERB = /^(close|disconnect|terminate|end|kill|stop)\b/i
const CONNECTION_NOUN = /\b(ssh|telnet|connections?|sessions?|tabs?)\b/i
const OPEN_PROTOCOL = /^(?:open|start|launch|establish|create)\s+(?:an?\s+)?(?:new\s+)?(?:ssh|telnet)\b/i
const PROTOCOL_FIRST = /^(?:ssh|telnet)\s+\S/i
const OPEN_GENERIC = /^(?:open|start|establish)\s+(?:an?\s+)?(?:new\s+)?(?:connection|session)s?\b/i
const CONNECT_TO = /^connect\s+(?:to\s+)?(\S+)/i
const RECONNECT_VERB = /^(?:reconnect|re-open|reopen)\b/i
const NOT_A_TARGET = new Set(['the', 'a', 'an', 'my', 'our', 'this', 'that', 'these', 'those', 'it', 'them', 'there', 'here'])

/**
 * The prompt as a local intent command (politeness prefix and trailing
 * punctuation removed), or null when it is multi-line — pasted output is
 * never a command.
 */
export function toIntentCommand (prompt: string): string | null {
    const trimmed = prompt.trim()
    if (!trimmed || /[\r\n]/.test(trimmed)) {
        return null
    }
    return trimEndOf(trimmed.replace(POLITE_PREFIX, ''), /[?.!\s]/).trim()
}

export function isDisconnectIntent (prompt: string): boolean {
    const command = toIntentCommand(prompt)
    const verb = command ? DISCONNECT_VERB.exec(command) : null
    if (!command || !verb) {
        return false
    }
    // "disconnect" is unambiguous; close/end/kill/stop/terminate also need a
    // connection noun ("stop the flapping", "kill the process" are not commands).
    return verb[1].toLowerCase() === 'disconnect' || CONNECTION_NOUN.test(command)
}

export function isReconnectIntent (prompt: string): boolean {
    return /\b(reconnect|re-open|reopen|retry|restart)\b/i.test(prompt)
}

export function isDisconnectAllPrompt (prompt: string): boolean {
    return /\ball\s+(?:the\s+|my\s+)?(?:open\s+)?(?:ssh\s+|telnet\s+)?(?:connections|sessions|tabs|devices)\b/i.test(prompt)
        || /\beverything\b/i.test(prompt)
}

export function isConnectionIntent (prompt: string): boolean {
    const command = toIntentCommand(prompt)
    if (!command) {
        return false
    }
    if (OPEN_PROTOCOL.test(command) || PROTOCOL_FIRST.test(command) || OPEN_GENERIC.test(command)) {
        return true
    }
    if (RECONNECT_VERB.test(command)) {
        return CONNECTION_NOUN.test(command) || /\b(?:to|with)\s+\S/i.test(command)
    }
    const connectTo = CONNECT_TO.exec(command)
    return !!connectTo && !NOT_A_TARGET.has(connectTo[1].toLowerCase())
}

export function isSshConnectionIntent (prompt: string): boolean {
    return isConnectionIntent(prompt) && !/\btelnet\b/i.test(prompt)
}

export function getConnectionProtocol (prompt: string): ConnectionProtocol | null {
    if (!isConnectionIntent(prompt)) {
        return null
    }
    return /\btelnet\b/i.test(prompt) ? 'telnet' : 'ssh'
}

export function getDisconnectProtocol (prompt: string): ConnectionProtocol | null {
    if (!isDisconnectIntent(prompt)) {
        return null
    }
    return /\btelnet\b/i.test(prompt) ? 'telnet' : 'ssh'
}
