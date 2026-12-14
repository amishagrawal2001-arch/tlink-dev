/**
 * Problem reports: what "Report a problem" sends to the Tyllink server
 * (POST {apiRoot}/support/reports, see TlinkLicenseService.submitProblemReport).
 *
 * Pure logic, no Angular: the errors this session logged, the scrubbing that
 * takes passwords and keys out of them, and the report itself. The dialog
 * shows the user exactly what formatProblemReport() prints before sending.
 */

export interface RecentError {
    /** ISO-8601 */
    time: string
    level: 'error' | 'warn'
    message: string
}

export interface ProblemReportAppInfo {
    name: string
    version: string
    platform: string
    arch: string
    osRelease: string
    locale: string
    plugins: string[]
}

export interface ProblemReportLicenseInfo {
    deviceId?: string | null
    licenseId?: string | null
    productCode?: string | null
    status?: string | null
    licenseType?: string | null
    deviceFingerprint?: string | null
}

export interface ProblemReportInput {
    clientReportId: string
    description: string
    contactEmail?: string | null
    includeDiagnostics: boolean
    app: ProblemReportAppInfo
    license: ProblemReportLicenseInfo
    recentErrors: RecentError[]
    /** Written as "~" in error messages, so they don't carry the account name. */
    homeDir?: string | null
}

/** The request body, in the server's snake_case. */
export interface ProblemReportPayload {
    client_report_id: string
    description: string
    contact_email: string | null
    app: {
        name: string
        version: string
        platform: string
        arch: string
        os_release: string
        locale: string
        plugins: string[]
    }
    license: {
        device_id: string | null
        license_id: string | null
        product_code: string | null
        status: string | null
        license_type: string | null
        device_fingerprint: string | null
    } | null
    diagnostics: {
        recent_errors: RecentError[]
    } | null
}

export const MAX_DESCRIPTION_LENGTH = 10000
export const MAX_RECENT_ERRORS = 100
export const MAX_ERROR_LENGTH = 2000
/** The server refuses bodies over 256 KB; stay well under it. */
export const MAX_PAYLOAD_BYTES = 240 * 1024

const REMOVED = '[removed]'

/**
 * Take passwords, keys and tokens out of diagnostic text (error messages,
 * stack traces). Not a general secret detector: the user also sees the text
 * before it's sent. Order matters: "Bearer <token>" goes before the generic
 * "authorization: value" rule, which then leaves it alone.
 */
export function scrubDiagnostics (text: string): string {
    return text
        .replace(/-----BEGIN [A-Z ]*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY(?: BLOCK)?-----|$)/g, '[private key removed]')
        .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{6,}/gi, `$1 ${REMOVED}`)
        .replace(/\beyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}/g, REMOVED)
        .replace(/\b(?:sk-(?:ant-|proj-)?[A-Za-z0-9_-]{16,}|(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|(?:AKIA|ASIA)[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{30,}|glpat-[A-Za-z0-9_-]{16,}|npm_[A-Za-z0-9]{30,}|hf_[A-Za-z0-9]{30,})\b/g, REMOVED)
        // scheme://user:password@host
        .replace(/\b([a-z][a-z0-9+.-]*:\/\/[^\s/:@]+:)[^\s/@]+@/gi, `$1${REMOVED}@`)
        // ?token=… &password=… in URLs
        .replace(/([?&](?:access_token|refresh_token|id_token|token|api[_-]?key|apikey|key|secret|password|passwd|pass|pwd|auth|signature|sig)=)[^&\s#"']+/gi, `$1${REMOVED}`)
        // password=…, "secret": "…", token: …
        .replace(/(\b(?:password|passwd|pwd|passphrase|secret|client[_-]?secret|token|access[_-]?token|refresh[_-]?token|api[_-]?key|access[_-]?key|private[_-]?key|authorization|community)\b["']?\s*[:=]\s*["']?)(?!\[removed\]|(?:Bearer|Basic) \[removed\])[^\s"',;}]{2,}/gi, `$1${REMOVED}`)
}

/** One console argument as text: errors by their stack, objects as (short) JSON. */
export function describeLogPart (part: unknown): string {
    if (part instanceof Error) {
        return part.stack ?? `${part.name}: ${part.message}`
    }
    if (typeof part === 'string') {
        return part
    }
    if (part === null || part === undefined || typeof part !== 'object') {
        return String(part)
    }
    try {
        const json = JSON.stringify(part)
        return json.length > 500 ? json.slice(0, 500) + '…' : json
    } catch {
        return Object.prototype.toString.call(part)
    }
}

/**
 * A console call's arguments as one line. A "%c" format string's CSS
 * arguments are styling, not content, so they're dropped with the "%c".
 */
export function describeLogCall (parts: unknown[]): string {
    const rest = [...parts]
    let head = ''
    if (typeof rest[0] === 'string' && rest[0].includes('%c')) {
        const format = rest.shift() as string
        const styles = (format.match(/%c/g) ?? []).length
        rest.splice(0, styles)
        head = format.replace(/%c/g, '')
    }
    return [head, ...rest.map(describeLogPart)].filter(x => x !== '').join(' ').trim()
}

/** The last errors and warnings this session logged, oldest first. */
export class RecentErrorLog {
    private entries: RecentError[] = []

    constructor (
        private readonly max = MAX_RECENT_ERRORS,
        private readonly maxLength = MAX_ERROR_LENGTH,
    ) { }

    add (level: RecentError['level'], parts: unknown[], now = new Date()): void {
        let message = describeLogCall(parts)
        if (!message) {
            return
        }
        if (message.length > this.maxLength) {
            message = message.slice(0, this.maxLength) + '…'
        }
        this.entries.push({ time: now.toISOString(), level, message })
        if (this.entries.length > this.max) {
            this.entries.splice(0, this.entries.length - this.max)
        }
    }

    list (): RecentError[] {
        return this.entries.map(e => ({ ...e }))
    }

    clear (): void {
        this.entries = []
    }
}

interface ConsoleLike {
    error: (...args: any[]) => void
    warn: (...args: any[]) => void
}

interface ErrorEventTarget {
    addEventListener: (type: string, listener: (event: any) => void) => void
}

/**
 * Record console.error / console.warn calls and uncaught errors into `log`.
 * The console still prints everything as before. Returns an undo function.
 */
export function installRecentErrorCapture (log: RecentErrorLog, target: ConsoleLike, events?: ErrorEventTarget): () => void {
    const originalError = target.error
    const originalWarn = target.warn
    let inside = false
    const record = (level: RecentError['level'], args: any[]) => {
        // A console call made while recording (for example by a getter on a
        // logged object) mustn't recurse.
        if (inside) {
            return
        }
        inside = true
        try {
            log.add(level, args)
        } catch {
            // Never let error capture break logging.
        } finally {
            inside = false
        }
    }
    target.error = function (...args: any[]) {
        record('error', args)
        return originalError.apply(this, args)
    }
    target.warn = function (...args: any[]) {
        record('warn', args)
        return originalWarn.apply(this, args)
    }
    events?.addEventListener('error', (event: any) => {
        record('error', [event?.error ?? event?.message ?? 'Uncaught error'])
    })
    events?.addEventListener('unhandledrejection', (event: any) => {
        record('error', ['Unhandled promise rejection:', event?.reason])
    })
    return () => {
        target.error = originalError
        target.warn = originalWarn
    }
}

/** A plausible email address (the server validates it properly). */
export function isPlausibleEmail (value: string): boolean {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim())
}

function byteLength (text: string): number {
    return typeof TextEncoder !== 'undefined' ? new TextEncoder().encode(text).length : text.length
}

/** The request body: trimmed, limited, and scrubbed. */
export function buildProblemReport (input: ProblemReportInput): ProblemReportPayload {
    const email = (input.contactEmail ?? '').trim()
    const payload: ProblemReportPayload = {
        client_report_id: input.clientReportId,
        description: input.description.trim().slice(0, MAX_DESCRIPTION_LENGTH),
        contact_email: email || null,
        app: {
            name: input.app.name,
            version: input.app.version,
            platform: input.app.platform,
            arch: input.app.arch,
            os_release: input.app.osRelease,
            locale: input.app.locale,
            plugins: [...input.app.plugins],
        },
        license: null,
        diagnostics: null,
    }
    if (!input.includeDiagnostics) {
        return payload
    }
    payload.license = {
        device_id: input.license.deviceId ?? null,
        license_id: input.license.licenseId ?? null,
        product_code: input.license.productCode ?? null,
        status: input.license.status ?? null,
        license_type: input.license.licenseType ?? null,
        device_fingerprint: input.license.deviceFingerprint ?? null,
    }
    const home = (input.homeDir ?? '').replace(/[/\\]+$/, '')
    // The home folder itself, not a longer name that starts the same way.
    const homePattern = home.length > 1
        ? new RegExp(home.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?=[/\\\\]|$|[^\\w.-])', 'g')
        : null
    const errors = input.recentErrors.slice(-MAX_RECENT_ERRORS).map(e => ({
        time: e.time,
        level: e.level,
        message: scrubDiagnostics(homePattern ? e.message.replace(homePattern, '~') : e.message).slice(0, MAX_ERROR_LENGTH),
    }))
    payload.diagnostics = { recent_errors: [] }
    // Oldest errors go first if the report would be too big.
    let total = byteLength(JSON.stringify(payload))
    const sizes = errors.map(e => byteLength(JSON.stringify(e)) + 1)
    total += sizes.reduce((a, b) => a + b, 0)
    let drop = 0
    while (drop < errors.length && total > MAX_PAYLOAD_BYTES) {
        total -= sizes[drop]
        drop++
    }
    payload.diagnostics.recent_errors = errors.slice(drop)
    return payload
}

/**
 * What the app sends besides the user's own words, as the user reads it in
 * the dialog. Also the bottom half of the report that "Copy report" copies.
 */
export function formatDiagnostics (payload: ProblemReportPayload): string {
    const lines: string[] = []
    const a = payload.app
    lines.push(`App: ${a.name} ${a.version}`)
    lines.push(`System: ${a.platform} ${a.arch}, OS ${a.os_release}, ${a.locale}`)
    lines.push(`Plugins added: ${a.plugins.length ? a.plugins.join(', ') : 'none'}`)
    if (payload.license) {
        const l = payload.license
        lines.push(`License: ${l.status ?? 'unknown'}${l.license_type ? ` (${l.license_type})` : ''}`)
        lines.push(`License ID: ${l.license_id ?? '-'}`)
        lines.push(`Device ID: ${l.device_id ?? '-'}`)
        lines.push(`Device fingerprint: ${l.device_fingerprint ?? '-'}`)
    }
    if (payload.diagnostics) {
        const errors = payload.diagnostics.recent_errors
        lines.push('')
        lines.push(errors.length ? `Recent errors and warnings (${errors.length}):` : 'Recent errors and warnings: none')
        for (const e of errors) {
            lines.push(`[${e.time}] ${e.level}: ${e.message}`)
        }
    }
    return lines.join('\n')
}

/** The whole report as text, for "Copy report" when it can't be sent. */
export function formatProblemReport (payload: ProblemReportPayload): string {
    return [
        `${payload.app.name} problem report ${payload.client_report_id}`,
        '',
        'What happened:',
        payload.description,
        '',
        `Email for replies: ${payload.contact_email ?? '-'}`,
        formatDiagnostics(payload),
    ].join('\n')
}

/** Why a report wasn't sent, in words the user can act on. */
export function describeSendError (error: unknown): string {
    const e = error as { code?: string, status?: number, retryAfter?: number | null, detail?: string | null } | null
    const status = Number(e?.status)
    if (e?.code === 'TIMEOUT') {
        return 'The Tyllink server took too long to answer.'
    }
    if (!status) {
        return 'Couldn\'t reach the Tyllink server. Check your network connection.'
    }
    if (status === 404 || status === 405) {
        return 'The Tyllink server doesn\'t take problem reports yet.'
    }
    if (status === 413) {
        return 'The report is too large. Untick "Include diagnostics" and try again.'
    }
    if (status === 429) {
        const minutes = Math.ceil(Number(e?.retryAfter) / 60)
        return minutes > 0
            ? `Too many reports from this device. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.`
            : 'Too many reports from this device. Try again later.'
    }
    if (status === 400 || status === 422) {
        return e?.detail ? `The server didn't accept the report: ${e.detail}` : 'The server didn\'t accept the report.'
    }
    return `The Tyllink server had a problem (${status}).`
}

/** The capture every window uses: started when tlink-core loads. */
export const recentErrors = new RecentErrorLog()
