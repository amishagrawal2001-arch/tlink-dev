/**
 * Secret scrubber - scan user text for credentials / tokens / keys
 * before a message is sent to a cloud AI provider.
 *
 * This is distinct from the Network Context redactor (IPs/hostnames)
 * in chatTab.component.ts: that one supports blind-mode redaction for
 * leaking network topology; this one catches things that are
 * unambiguously *dangerous* to leak to a third party, regardless of
 * whether blind mode is on.
 *
 * Scope: catch high-confidence credential shapes only. We would rather
 * miss an exotic token than redact "sunny" inside "my API is sunny
 * today". Each pattern has a distinctive prefix / structural anchor.
 *
 * Trust model: the scrubber only runs for non-local providers — on the
 * typed prompt (with a confirmation dialog) and on everything else sent
 * (terminal context, history, agent tool results). Localhost endpoints
 * get the text verbatim - local is trusted.
 */

export type SecretKind =
    | 'aws_access_key'
    | 'aws_secret_key'
    | 'openai_key'
    | 'anthropic_key'
    | 'github_token'
    | 'slack_token'
    | 'stripe_key'
    | 'google_api_key'
    | 'jwt'
    | 'private_key'
    | 'url_password'
    | 'env_secret'
    | 'device_secret_hash'
    | 'device_password'
    | 'cisco_type7'
    | 'snmp_community'
    | 'aaa_key'
    | 'pre_shared_key'
    | 'auth_header'
    | 'gitlab_token'
    | 'npm_token'
    | 'huggingface_token'
    | 'sendgrid_key'
    | 'azure_key'
    | 'kube_credential'
    | 'docker_auth'
    | 'cli_password'
    | 'typed_password'

/** Kinds that are passwords someone typed or pasted (the send warning says where those belong). */
export const PASSWORD_KINDS: ReadonlySet<SecretKind> = new Set<SecretKind>(['typed_password', 'cli_password', 'device_password', 'url_password'])

export interface SecretMatch {
    kind: SecretKind
    label: string         // human-friendly name for the UI
    start: number
    end: number
    preview: string       // short, safe-to-show-in-UI fragment (first 4 + last 4 chars)
}

interface PatternDef {
    kind: SecretKind
    label: string
    // Exec-style RegExp so we can read .index + match[0] without
    // worrying about matchAll iterator quirks.
    pattern: RegExp
    // Redact only capture group 1 (the secret value), keeping the keyword
    // around it so the model still sees e.g. `enable secret [REDACTED:…]`.
    valueOnly?: boolean
    // A second look at the value, for patterns whose keyword alone isn't
    // enough (prose like "the password policy requires…").
    accept?: (value: string) => boolean
}

/** Not a stand-in: `<password>`, `$PASS`, `****`, `your-password`, an already-masked value. */
function notPlaceholder (value: string): boolean {
    return !/^(?:[<[{($%*•/~]|\.{3}|https?:)|redacted|example|placeholder|^(?:your|my|the)?[-_]?(?:pass(?:word|wd)?|secret|pwd)$|^x{3,}$/i.test(value)
}

/**
 * Looks like a password rather than a word: at least two of lower case,
 * upper case, digits and symbols ("Lab2pass9", "hunter2"), so "the password
 * policy requires" or "the default password is admin" stay as they are.
 */
function looksLikePassword (value: string): boolean {
    if (value.length < 4 || value.length > 128 || !notPlaceholder(value)) {
        return false
    }
    return [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter(kind => kind.test(value)).length >= 2
}

// The keyword for a password in prose, and an optional "for root" after it.
// The lookahead keeps "for <name>" whole: never a value cut out of "qfx-01".
const PASSWORD_WORD = String.raw`\b(?:password|passwd|pwd|passcode|passphrase)\b(?:[ \t]+(?:for|of)[ \t]+[^\s,;:]+(?=[\s,;:]|$))?[ \t]*`

const PATTERNS: PatternDef[] = [
    // AWS access key: AKIA + 16 uppercase alnum (also AGPA, AIDA, etc. for other IAM types)
    { kind: 'aws_access_key', label: 'AWS access key', pattern: /\b(?:AKIA|AGPA|AIDA|AROA|AIPA|ANPA|ANVA|ASIA)[0-9A-Z]{16}\b/g },
    // AWS secret: harder to catch without context; require "aws_secret" or "AWS_SECRET_ACCESS_KEY" nearby.
    { kind: 'aws_secret_key', label: 'AWS secret key', pattern: /(?:aws[_-]?secret[_-]?(?:access[_-]?)?key|AWS_SECRET_ACCESS_KEY)["'\s:=]+["']?([A-Za-z0-9/+=]{40})["']?/gi },
    // OpenAI: sk-<alnum>{>=20} (older) or sk-proj-<...> (newer project keys)
    { kind: 'openai_key', label: 'OpenAI API key', pattern: /\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}\b/g },
    // Anthropic: sk-ant-<...>
    { kind: 'anthropic_key', label: 'Anthropic API key', pattern: /\bsk-ant-[A-Za-z0-9_-]{20,}\b/g },
    // GitHub classic + fine-grained PATs + OAuth / app tokens
    { kind: 'github_token', label: 'GitHub token', pattern: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}\b/g },
    { kind: 'github_token', label: 'GitHub fine-grained PAT', pattern: /\bgithub_pat_[A-Za-z0-9_]{80,}\b/g },
    // Slack tokens: xoxb-..., xoxp-..., xoxa-..., xoxr-...
    { kind: 'slack_token', label: 'Slack token', pattern: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g },
    // Stripe live/test keys
    { kind: 'stripe_key', label: 'Stripe key', pattern: /\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{20,}\b/g },
    // Google API key: AIza + 35 chars
    { kind: 'google_api_key', label: 'Google API key', pattern: /\bAIza[0-9A-Za-z_-]{35}\b/g },
    // GitLab personal/project/deploy/runner/CI tokens.
    { kind: 'gitlab_token', label: 'GitLab token', pattern: /\bgl(?:pat|ptt|dt|rt|cbt|imt|oas|soat|ffct|agent)-[A-Za-z0-9_.-]{20,}/g },
    { kind: 'npm_token', label: 'npm token', pattern: /\bnpm_[A-Za-z0-9]{36}\b/g },
    { kind: 'huggingface_token', label: 'Hugging Face token', pattern: /\bhf_[A-Za-z0-9]{30,}\b/g },
    { kind: 'sendgrid_key', label: 'SendGrid API key', pattern: /\bSG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{20,}/g },
    // Azure storage / Service Bus connection strings.
    { kind: 'azure_key', label: 'Azure account key', pattern: /\b(?:AccountKey|SharedAccessKey)=([A-Za-z0-9+/=]{20,})/g, valueOnly: true },
    // kubeconfig: client key and certificate, bearer and OIDC tokens.
    {
        kind: 'kube_credential',
        label: 'kubeconfig credential',
        pattern: /^[ \t]*-?[ \t]*(?:client-key-data|client-certificate-data|token|id-token|refresh-token|access-token):[ \t]*["']?([^\s"']{16,})/gim,
        valueOnly: true,
    },
    // ~/.docker/config.json: "auth" is base64 user:password.
    { kind: 'docker_auth', label: 'Docker registry credential', pattern: /"(?:auth|identitytoken|registrytoken|password)"\s*:\s*"([^"\s]{8,})"/gi, valueOnly: true },
    // JWT: three base64url chunks separated by dots, first one starts with "eyJ"
    { kind: 'jwt', label: 'JWT token', pattern: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g },
    // PEM private keys - match the header line, we'll expand to the full block later
    { kind: 'private_key', label: 'PEM private key', pattern: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----[\s\S]+?-----END (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----/g },
    // Credentials in URLs: scheme://user:password@host
    { kind: 'url_password', label: 'URL credentials', pattern: /\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@]+:([^\s/:@]+)@/gi },
    // .env-style lines: KEY=value where KEY smells secret and value is non-trivial.
    // Deliberately conservative - require a known-secret substring in the key name
    // and a plausible value (8+ chars, no spaces).
    {
        kind: 'env_secret',
        label: 'Environment secret',
        pattern: /\b(?:API[_-]?KEY|SECRET[_-]?KEY|ACCESS[_-]?TOKEN|AUTH[_-]?TOKEN|PRIVATE[_-]?KEY|CLIENT[_-]?SECRET|DB[_-]?PASSWORD|DATABASE[_-]?URL|BEARER[_-]?TOKEN|PASSWORD)\s*[:=]\s*["']?([^\s"'`]{8,})["']?/gi,
    },
    // Shell assignments: DB_PASS=, MYSQL_PWD=, *_PASSWORD=, *_SECRET=, *_TOKEN=.
    // Upper-case names with a prefix only, so `PWD=/home/bob` stays.
    {
        kind: 'env_secret',
        label: 'Environment secret',
        pattern: /\b(?:(?:[A-Z][A-Z0-9]*_)+(?:PASS|PASSWD|PWD|PASSWORD|SECRET|TOKEN)|PGPASSWORD)=["']?([^\s"'`$;&|][^\s"'`;&|]{3,})/g,
        valueOnly: true,
    },
    // Passwords on command lines and in ~/.netrc.
    { kind: 'cli_password', label: 'Password', pattern: /\bmachine\s+\S+(?:\s+(?:login|account)\s+\S+)*\s+password\s+(\S+)/gi, valueOnly: true },
    { kind: 'cli_password', label: 'Password', pattern: /\bdefault\s+login\s+\S+(?:\s+account\s+\S+)?\s+password\s+(\S+)/gi, valueOnly: true },
    { kind: 'cli_password', label: 'Password', pattern: /\b(?:mysql|mysqldump|mysqladmin|mariadb)\b[^\n]*?\s-p["']?([^\s"'-][^\s"']*)/g, valueOnly: true },
    { kind: 'cli_password', label: 'Password', pattern: /--(?:password|passwd|pass|token|secret|api-key|apikey|access-token|auth-token)=["']?([^\s"']{3,})/gi, valueOnly: true },
    { kind: 'cli_password', label: 'Password', pattern: /\bcurl\b[^\n]*?\s(?:-u|--user)[ \t]*["']?[^\s:"']*:([^\s"']+)/g, valueOnly: true },
    // sshpass's own options only, so a later `ssh -p 2222` is left alone.
    { kind: 'cli_password', label: 'Password', pattern: /\bsshpass(?:\s+-[fdP][ \t]*\S+|\s+-[evhV])*\s+-p[ \t]*["']?([^\s"']+)/g, valueOnly: true },
    // ---- Passwords typed in a chat message ----
    // A user/password pair after a cue: "user login/password, root/Lab2pass9",
    // "username/password: admin/admin", "user and password are root:x".
    {
        kind: 'typed_password',
        label: 'Password',
        pattern: /\b(?:user(?:name)?|login)(?:[ \t]*(?:\/|,|and|&)?[ \t]*(?:user(?:name)?|login))?[ \t]*(?:\/|,|and|&)[ \t]*pass(?:word|wd)?\b[ \t]*[:=,-]*[ \t]*(?:(?:is|are)[ \t]+)?[^\s/:,;]+[ \t]*[/:][ \t]*([^\s,;]+)/gi,
        valueOnly: true,
        accept: notPlaceholder,
    },
    // "credentials: root/Lab2pass9" (no spaces around the slash, so
    // "credentials are in /etc/x" stays).
    { kind: 'typed_password', label: 'Password', pattern: /\b(?:creds|credentials)\b[ \t]*[:=-]?[ \t]*(?:(?:is|are)[ \t]+)?[^\s/:,;]+[/:]([^\s,;/]+)/gi, valueOnly: true, accept: looksLikePassword },
    // "the password for root is Lab2pass9", "password: x", "pwd Lab2pass9".
    { kind: 'typed_password', label: 'Password', pattern: new RegExp(PASSWORD_WORD + String.raw`(?:(?:is|was|=|:|-)[ \t]*)?["'“‘]?([^\s"'“”‘’,;]{4,})`, 'gi'), valueOnly: true, accept: looksLikePassword },
    // In quotes it's meant literally, word or not: password is "admin".
    { kind: 'typed_password', label: 'Password', pattern: new RegExp(PASSWORD_WORD + String.raw`(?:(?:is|was|=|:)[ \t]*)?["“‘']([^"”’'\n]{3,64})["”’']`, 'gi'), valueOnly: true, accept: notPlaceholder },
    // Short forms need a separator: "pass: x", "pw is x", "pass- x". A dash
    // only with a space after it, so pseudowire names ("pw-ether1") stay; and
    // not upper-case PASS, so test output ("PASS: test_foo1") stays; nor the
    // verb ("should pass: it_works_2"). No slash in the value: "user/pass:
    // admin/admin" is the pair pattern's, which keeps the user name.
    { kind: 'typed_password', label: 'Password', pattern: /(?<!\b(?:should|will|would|could|must|can|did|does|to|not)[ \t]+)\b(?:[Pp]ass|[Pp][Ww])\b(?:[ \t]+(?:for|of)[ \t]+[^\s,;:]+(?=[\s,;:]|$))?[ \t]*(?:[:=]|-[ \t]|\b(?:is|was)\b)[ \t]*["'“‘]?([^\s"'“”‘’,;/]{4,})/g, valueOnly: true, accept: looksLikePassword },
    // "user root pass Lab2pass9", "login admin pw Lab2pass9".
    { kind: 'typed_password', label: 'Password', pattern: /\b(?:user(?:name)?|login)\b[ \t]*[:=]?[ \t]*[^\s,;:/]+,?[ \t]+(?:pass(?:word|wd)?|pw|pwd)\b[ \t]*[:=]?[ \t]*["'“‘]?([^\s"'“”‘’,;]{4,})/gi, valueOnly: true, accept: looksLikePassword },
    // ---- Network-device secrets (show configuration / show running-config output) ----
    // crypt-style hashes and encrypted secrets: Junos $9$ and $1$/$5$/$6$,
    // Cisco type 5/8/9, EOS sha512 — whole token is the secret.
    { kind: 'device_secret_hash', label: 'Encrypted password / device secret', pattern: /\$(?:1|2[aby]?|5|6|8|9|y)\$[A-Za-z0-9./+=$-]{6,}/g },
    // Cisco type 7 (reversible): `password 7 0822455D0A16`, `key 7 …`.
    { kind: 'cisco_type7', label: 'Cisco type 7 password', pattern: /\b(?:password|secret|key)\s+7\s+([0-9A-Fa-f]{4,})\b/gi, valueOnly: true },
    // Config-line passwords: `enable password x`, `username u privilege 15 secret x`.
    // Skips a type digit and hash-algorithm word.
    {
        kind: 'device_password',
        label: 'Device password',
        pattern: /^[ \t]*(?:enable\s+(?:password|secret)|username\s+\S+(?:\s+privilege\s+\d+)?\s+(?:password|secret))\s+(?:\d\s+)?(?:sha512\s+|sha256\s+|md5\s+)?(\S+)/gim,
        valueOnly: true,
    },
    // A bare `password x` / `secret "x"` line, the value last on it as in a
    // config, so a sentence like "password is required for …" isn't one.
    {
        kind: 'device_password',
        label: 'Device password',
        pattern: /^[ \t]*(?:password|secret)[ \t]+(?:\d[ \t]+)?(?:sha512[ \t]+|sha256[ \t]+|md5[ \t]+)?(\S+)[ \t;]*$/gim,
        valueOnly: true,
    },
    { kind: 'device_password', label: 'Device password', pattern: /\bneighbor\s+\S+\s+password\s+(?:\d\s+)?(\S+)/gi, valueOnly: true },
    { kind: 'device_password', label: 'Device password', pattern: /\bplain-text-password-value\s+"?([^\s";]+)/gi, valueOnly: true },
    { kind: 'snmp_community', label: 'SNMP community', pattern: /^[ \t]*snmp-server\s+community\s+(\S+)/gim, valueOnly: true },
    { kind: 'snmp_community', label: 'SNMP community', pattern: /\bset\s+snmp\s+community\s+"?([^\s"]+)/gi, valueOnly: true },
    { kind: 'snmp_community', label: 'SNMP community', pattern: /^[ \t]*community\s+"?([^\s";{]+)"?\s*\{/gim, valueOnly: true },
    { kind: 'aaa_key', label: 'TACACS/RADIUS key', pattern: /^[ \t]*(?:tacacs-server|radius-server)\s+(?:host\s+\S+\s+)?key\s+(?:\d\s+)?(\S+)/gim, valueOnly: true },
    { kind: 'aaa_key', label: 'TACACS/RADIUS key', pattern: /^[ \t]*key\s+(?:\d\s+)?(\S+)[ \t]*$/gim, valueOnly: true },
    { kind: 'pre_shared_key', label: 'Pre-shared key', pattern: /\bpre-shared-key\s+(?:ascii-text\s+|hexadecimal\s+|local\s+|remote\s+|\d\s+)?"?([^\s";]+)/gi, valueOnly: true },
    { kind: 'pre_shared_key', label: 'Pre-shared key', pattern: /\bcrypto\s+isakmp\s+key\s+(?:\d\s+)?(\S+)/gi, valueOnly: true },
    // HTTP auth headers and bearer tokens (curl -v output, API debugging).
    { kind: 'auth_header', label: 'Authorization token', pattern: /\bAuthorization:\s*(?:Bearer|Basic|Token)\s+([A-Za-z0-9._~+/=-]{8,})/gi, valueOnly: true },
    { kind: 'auth_header', label: 'Authorization token', pattern: /\bBearer\s+([A-Za-z0-9._~+/-]{20,}=*)/g, valueOnly: true },
]

function makePreview (raw: string): string {
    // Show first 4 and last 4 characters so the user can recognize
    // which secret was caught without exposing enough for a leak.
    if (raw.length <= 10) {
        return raw[0] + '*'.repeat(raw.length - 1)
    }
    return `${raw.slice(0, 4)}...${raw.slice(-4)}`
}

function kindToToken (kind: SecretKind): string {
    // Compact, ALL-CAPS tokens for the redaction placeholder.
    switch (kind) {
        case 'aws_access_key': return 'AWS_ACCESS_KEY'
        case 'aws_secret_key': return 'AWS_SECRET_KEY'
        case 'openai_key': return 'OPENAI_KEY'
        case 'anthropic_key': return 'ANTHROPIC_KEY'
        case 'github_token': return 'GITHUB_TOKEN'
        case 'slack_token': return 'SLACK_TOKEN'
        case 'stripe_key': return 'STRIPE_KEY'
        case 'google_api_key': return 'GOOGLE_API_KEY'
        case 'jwt': return 'JWT'
        case 'private_key': return 'PRIVATE_KEY'
        case 'url_password': return 'URL_PASSWORD'
        case 'env_secret': return 'ENV_SECRET'
        case 'device_secret_hash': return 'DEVICE_SECRET'
        case 'device_password': return 'DEVICE_PASSWORD'
        case 'cisco_type7': return 'TYPE7_PASSWORD'
        case 'snmp_community': return 'SNMP_COMMUNITY'
        case 'aaa_key': return 'AAA_KEY'
        case 'pre_shared_key': return 'PRE_SHARED_KEY'
        case 'auth_header': return 'AUTH_TOKEN'
        case 'gitlab_token': return 'GITLAB_TOKEN'
        case 'npm_token': return 'NPM_TOKEN'
        case 'huggingface_token': return 'HUGGINGFACE_TOKEN'
        case 'sendgrid_key': return 'SENDGRID_KEY'
        case 'azure_key': return 'AZURE_KEY'
        case 'kube_credential': return 'KUBE_CREDENTIAL'
        case 'docker_auth': return 'DOCKER_AUTH'
        case 'cli_password': return 'PASSWORD'
        case 'typed_password': return 'PASSWORD'
    }
}

export function detectSecrets (text: string): SecretMatch[] {
    if (!text) { return [] }
    const matches: SecretMatch[] = []
    for (const def of PATTERNS) {
        // Reset lastIndex because we reuse PatternDef instances across calls.
        def.pattern.lastIndex = 0
        let m: RegExpExecArray | null = null
        while ((m = def.pattern.exec(text)) !== null) {
            if (m[0].length === 0) {
                // Zero-width match - break to avoid infinite loop.
                def.pattern.lastIndex++
                continue
            }
            const value = def.valueOnly ? m[1] : undefined
            if (def.valueOnly && !value) {
                continue
            }
            const raw = value ?? m[0]
            if (def.accept && !def.accept(raw)) {
                continue
            }
            const start = value ? m.index + m[0].lastIndexOf(value) : m.index
            matches.push({
                kind: def.kind,
                label: def.label,
                start,
                end: start + raw.length,
                preview: makePreview(raw),
            })
        }
    }
    // Sort by start then by -length so outer (longer) matches win when
    // two patterns overlap (e.g. a JWT-shaped string also matching a
    // broader token pattern).
    matches.sort((a, b) => a.start - b.start || (b.end - b.start) - (a.end - a.start))
    // Drop matches fully contained by an earlier (equal or longer) one.
    const kept: SecretMatch[] = []
    for (const m of matches) {
        const last = kept[kept.length - 1] as SecretMatch | undefined
        if (last !== undefined && m.start >= last.start && m.end <= last.end) {
            continue
        }
        kept.push(m)
    }
    return kept
}

export function redactSecrets (text: string, matches?: SecretMatch[]): { redacted: string, matches: SecretMatch[] } {
    const found = matches ?? detectSecrets(text)
    if (!found.length) {
        return { redacted: text, matches: [] }
    }
    // Rebuild the string with placeholders. `found` is already sorted
    // and non-overlapping.
    let out = ''
    let cursor = 0
    for (const m of found) {
        out += text.slice(cursor, m.start)
        out += `[REDACTED:${kindToToken(m.kind)}]`
        cursor = m.end
    }
    out += text.slice(cursor)
    return { redacted: out, matches: found }
}

/**
 * Group matches by kind, returning a user-friendly summary like
 * "1 OpenAI API key, 2 JWT tokens".
 */
export function summarizeMatches (matches: SecretMatch[]): string {
    if (!matches.length) { return '' }
    const counts = new Map<string, number>()
    for (const m of matches) {
        counts.set(m.label, (counts.get(m.label) ?? 0) + 1)
    }
    const parts: string[] = []
    for (const [label, n] of counts) {
        parts.push(n === 1 ? `1 ${label}` : `${n} ${label}s`)
    }
    return parts.join(', ')
}

/**
 * Redact secrets in every string inside a JSON-like value (objects and
 * arrays are copied). Used on agent tool results before they are
 * serialized: once serialized, line breaks become `\n` escapes and the
 * line-anchored device-config patterns would no longer match.
 */
/**
 * `fn` applied to every string in a JSON-like value. Strings under a key in
 * `keepKeys` stay as they are (ids the model must be able to quote back).
 */
export function mapStringsDeep<T> (value: T, fn: (text: string) => string, keepKeys: ReadonlySet<string> = new Set()): T {
    if (typeof value === 'string') {
        return fn(value) as unknown as T
    }
    if (Array.isArray(value)) {
        return value.map(item => mapStringsDeep(item, fn, keepKeys)) as unknown as T
    }
    if (value !== null && typeof value === 'object') {
        const out: Record<string, unknown> = {}
        for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
            out[key] = keepKeys.has(key) && typeof item === 'string' ? item : mapStringsDeep(item, fn, keepKeys)
        }
        return out as T
    }
    return value
}

export function redactSecretsDeep<T> (value: T): T {
    if (typeof value === 'string') {
        return redactSecrets(value).redacted as unknown as T
    }
    if (Array.isArray(value)) {
        return value.map(item => redactSecretsDeep(item)) as unknown as T
    }
    if (value !== null && typeof value === 'object') {
        const out: Record<string, unknown> = {}
        for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
            out[key] = redactSecretsDeep(item)
        }
        return out as T
    }
    return value
}
