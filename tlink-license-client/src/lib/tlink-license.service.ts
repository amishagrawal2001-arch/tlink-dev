import { Inject, Injectable, OnDestroy, Optional } from '@angular/core'
import { BehaviorSubject, Observable } from 'rxjs'
import {
    TlinkLicenseConfig,
    TLINK_LICENSE_CONFIG,
    DEFAULT_LICENSE_CONFIG,
} from './tlink-license.config'
import {
    LicenseStatus,
    LicenseType,
    BillingType,
    LicenseInfo,
    LicenseEnvelope,
    HeartbeatEnvelope,
    ActivationResult,
    ServerTestResult,
    ReasonCode,
} from './models/license.models'
import { FingerprintService } from './services/fingerprint.service'
import { LicenseTokenStorageService, StoredLicenseBundle } from './services/tokenStorage.service'
import { licenseKind, refreshRetryDelayMs, serverTime } from './license-policy'

// localStorage keys for the user-editable serverUrl and productCode
// overrides (Settings → License → License Server). Fall back to the
// build-time config when unset.
const STORAGE_KEY_SERVER_URL = 'tlink-license-server-url'
const STORAGE_KEY_PRODUCT_CODE = 'tlink-license-product-code'
// Last signed-in email — kept in localStorage (NOT the keychain) so the
// Settings UI can pre-fill the email field after a restart even when the
// keychain bundle was cleared (offline grace expired, refresh failed, user
// signed out). Passwords are deliberately NEVER persisted.
const STORAGE_KEY_LAST_EMAIL = 'tlink-license-last-email'

@Injectable({ providedIn: 'root' })
export class TlinkLicenseService implements OnDestroy {

    // ─── Public state (observable via licenseInfo$) ────────────────────────

    licenseStatus: LicenseStatus = 'unknown'
    userEmail: string | null = null
    licenseType: LicenseType | null = null
    billingType: BillingType | null = null
    deviceId: string | null = null
    licenseId: string | null = null
    startDate: string | null = null
    endDate: string | null = null
    accessExpiresAt = 0                     // ms epoch
    refreshExpiresAt = 0                    // ms epoch
    lastReasonCode: ReasonCode | null = null
    lastServerContactAt: Date | null = null
    offlineGrace = false
    /** ms epoch when a local trial started (null if not on trial). */
    trialStartAt: number | null = null
    /** True while running on the local trial (no server session). */
    isLocalTrial = false
    /** Why the saved sign-in or code could not be used at start, for the user. */
    problem: string | null = null

    /** Reactive license state stream. */
    private readonly info$ = new BehaviorSubject<LicenseInfo>(this.snapshot())
    readonly licenseInfo$: Observable<LicenseInfo> = this.info$.asObservable()

    // ─── Private state ────────────────────────────────────────────────────

    private readonly config: Required<TlinkLicenseConfig>
    private accessToken: string | null = null
    private refreshToken: string | null = null
    private heartbeatTimer: ReturnType<typeof setInterval> | null = null
    private refreshTimer: ReturnType<typeof setTimeout> | null = null

    // Heartbeat observability — exposed via getters so the Settings UI can
    // surface "your client has heartbeated N times, last at T, status OK".
    // Helps users (and us) confirm the license server is reachable on
    // schedule without poking through dev-tools logs.
    private heartbeatCount = 0
    private heartbeatSuccessCount = 0
    private heartbeatFailureCount = 0
    private heartbeatLastAt: Date | null = null
    private heartbeatLastStatus: 'ok' | 'unreachable' | 'invalid' | null = null
    private heartbeatLastReason: ReasonCode | null = null
    private heartbeatLastDurationMs: number | null = null
    private heartbeatLastError: string | null = null
    /**
     * Ring buffer of the last N heartbeat round-trip times in ms. The
     * Settings UI renders this as a tiny sparkline next to the chip
     * stats so users can see the network shape over time at a glance:
     * stable bars = healthy server, growing bars = degrading latency,
     * gaps = unreachable. Keeps the most recent SAMPLES entries; older
     * ticks fall off.
     */
    private static readonly HEARTBEAT_HISTORY_SIZE = 24
    private heartbeatHistory: number[] = []
    /**
     * Number of consecutive failed heartbeats required before we flip
     * `offlineGrace = true` (showing the yellow OFFLINE GRACE banner).
     * A single transient blip — DNS hiccup, brief server reboot, VPN
     * dropout — should NOT alarm a user whose license endDate is months
     * in the future. Three misses at the default 4h cadence ≈ 12h of
     * sustained unreachability before we change the badge.
     */
    private static readonly OFFLINE_GRACE_TRIGGER_FAILURES = 3

    /**
     * Reason codes that mean "your license is genuinely dead" —
     * clearing the local session on these is correct. Anything
     * outside this set (SIGNATURE_INVALID from a merely-expired
     * refresh token, INVALID_REQUEST from a server hiccup, an
     * empty reason, etc.) is treated as transient at bootstrap:
     * we keep the cached state and let the user re-authenticate
     * without wiping their whole session.
     *
     * Note: this set intentionally does NOT include
     * SIGNATURE_INVALID / INVALID_CREDENTIALS. Those can be
     * triggered by an expired refresh_token or a temporarily-
     * wrong password on a stale device — clearing the session
     * on those wipes a paying user's local state and forces a
     * re-activate that they may not have their password for
     * mid-year. The heartbeat path DOES include them (see below)
     * because at heartbeat time we know the access_token was
     * fresh, so those codes there really do mean revocation.
     */
    private static readonly BOOTSTRAP_REVOCATION_CODES = new Set<string>([
        'LICENSE_EXPIRED', 'SEAT_REVOKED', 'DEVICE_LIMIT_REACHED',
        'DEVICE_MISMATCH', 'PRODUCT_NOT_ENTITLED', 'APP_VERSION_BLOCKED',
    ])

    /**
     * Wider revocation set used by the heartbeat path. Includes
     * SIGNATURE_INVALID + INVALID_CREDENTIALS because at heartbeat
     * time the access_token was freshly-minted server-side; a
     * SIGNATURE_INVALID there really is the server rejecting our
     * signed token (revocation), not merely a stale refresh_token.
     * A refresh never answers with those two: see callRefresh.
     */
    private static readonly HEARTBEAT_REVOCATION_CODES = new Set<string>([
        'LICENSE_EXPIRED', 'SEAT_REVOKED', 'DEVICE_LIMIT_REACHED',
        'DEVICE_MISMATCH', 'SIGNATURE_INVALID', 'PRODUCT_NOT_ENTITLED',
        'APP_VERSION_BLOCKED', 'INVALID_CREDENTIALS',
    ])

    /**
     * Running tally of consecutive heartbeat failures. Reset to 0 on
     * any successful heartbeat / refresh / activate (i.e. every code
     * path that goes through applyHeartbeat / applyEnvelope).
     */
    private consecutiveHeartbeatFailures = 0
    /**
     * Set to true when the server returns 422 with a "missing email" /
     * "missing password" detail — indicating the heartbeat endpoint is
     * actually a re-authentication endpoint (AWS API-Gateway shape) and
     * doesn't support token-only check-ins. Once flipped, we stop the
     * timer and skip future ticks; the user stays signed in on the
     * tokens they got at activate-time. They'll need to sign in again
     * if those expire / get revoked.
     */
    private heartbeatDisabledByServer = false

    // ─── Clock rollback protection (audit #1) ────────────────────────────
    //
    // We persist a monotonic high-water-mark of the unix-seconds timestamp
    // we've observed on every successful server contact and offline verify.
    // verifyOfflineBlob then uses max(now, hwm, iat) when checking `exp` so
    // an attacker who rolls the OS clock back can't resurrect an expired
    // offline code. The HWM lives in its own keychain account (not inside
    // the token bundle) so it survives sign-out — rollback detection
    // should work across a sign-out / re-redeem cycle.

    /** Last-seen unix-seconds timestamp, monotonic. null until bootstrap loads it. */
    private clockHwmSeconds: number | null = null
    /** Last persisted HWM value — used to debounce keychain writes. */
    private clockHwmPersistedSeconds = 0
    /**
     * Writes-debounce interval. Keychain writes are cheap but not free;
     * bumping on every heartbeat (default 4h) is already fine, but
     * network paths can also fire on every refresh. 15 min is a
     * worst-case bound on how much HWM precision a crash can lose.
     */
    private static readonly CLOCK_HWM_PERSIST_INTERVAL_SECONDS = 15 * 60
    /**
     * Tolerance for legitimate backward motion (NTP correction after a
     * drift-ahead, timezone-independent anyway since we use UTC
     * seconds). 5 minutes is slack-but-not-exploitable.
     */
    private static readonly CLOCK_ROLLBACK_TOLERANCE_SECONDS = 5 * 60
    /**
     * True once we've seen the local clock behind the persisted HWM by
     * more than the tolerance. Exposed via a getter so the UI can
     * surface a banner and shouldBlockApp can refuse new sessions.
     */
    private _clockRollbackDetected = false

    /**
     * When each plugin webpack-bundles its own copy of this file (tlink-core
     * and tlink-settings both import via relative path), Angular's DI creates
     * separate class identities and therefore separate singletons. The first
     * instance to boot registers itself on globalThis; subsequent instances
     * mirror state from it and forward mutating calls. Eliminates the "two
     * instances" bug without restructuring package boundaries.
     */
    private proxy: TlinkLicenseService | null = null

    constructor (
    @Optional() @Inject(TLINK_LICENSE_CONFIG) config: TlinkLicenseConfig | null,
        private fingerprint: FingerprintService,
        private storage: LicenseTokenStorageService,
    ) {
        this.config = { ...DEFAULT_LICENSE_CONFIG, ...(config ?? {}) } as Required<TlinkLicenseConfig>
        if (this.config.keepItemsIn) {
            this.storage.keepItemsIn(this.config.keepItemsIn)
        }

        // eslint-disable-next-line no-undef, @typescript-eslint/no-explicit-any
        const g = globalThis as any
        const primary = g.__tlinkLicenseServicePrimary as TlinkLicenseService | undefined
        if (primary && primary !== this) {
            // Secondary instance: shadow the primary's state, forward writes.
            this.proxy = primary
            // Use the primary's build-time config as well. This copy is built
            // without TLINK_LICENSE_CONFIG (each bundle has its own token), so its
            // own config is the library defaults, whose serverUrl is a local dev
            // server: Settings › License showed that address, and Save stored it.
            this.config = primary.config
            const apply = (info: LicenseInfo) => {
                this.licenseStatus = info.status
                this.userEmail = info.userEmail
                this.licenseType = info.licenseType
                this.billingType = info.billingType
                this.deviceId = info.deviceId
                this.licenseId = info.licenseId
                this.startDate = info.startDate
                this.endDate = info.endDate
                this.lastReasonCode = info.lastReasonCode
                this.lastServerContactAt = info.lastServerContactAt
                this.offlineGrace = info.offlineGrace
                this.isLocalTrial = info.isLocalTrial
                this._clockRollbackDetected = info.clockRollbackDetected
                this.problem = info.problem
                this.info$.next(info)
            }
            apply(primary.getLicenseInfo())
            primary.licenseInfo$.subscribe(apply)
        } else {
            g.__tlinkLicenseServicePrimary = this
            this.forgetSavedLibraryDefaultServerUrl()
        }
    }

    /**
     * Until the fix above, Settings › License in release builds showed the
     * library's local dev server as the server URL, and pressing Save stored it,
     * which sent sign-in to 127.0.0.1. Once, drop a saved URL that is exactly
     * that address when this build's own default is a different server.
     */
    private forgetSavedLibraryDefaultServerUrl (): void {
        const libraryDefault = DEFAULT_LICENSE_CONFIG.serverUrl
        const doneKey = 'tlink-license-server-url-library-default-checked'
        try {
            if (this.config.serverUrl === libraryDefault || localStorage.getItem(doneKey)) {return}
            localStorage.setItem(doneKey, '1')
            if (localStorage.getItem(STORAGE_KEY_SERVER_URL)?.trim() === libraryDefault) {
                localStorage.removeItem(STORAGE_KEY_SERVER_URL)
            }
        } catch {
            // No localStorage (tests, odd hosts): nothing saved to fix.
        }
    }

    ngOnDestroy (): void {
        this.stopTimers()
    }

    // ─── HTTP logging helper ──────────────────────────────────────────────
    //
    // Every license API call goes through this wrapper so we get a consistent
    // DevTools console view:
    //   [license:http] → POST http://.../activate  {email, product_code, …}
    //   [license:http] ← 200 POST /activate        {license_status: VALID, …}
    // Passwords and tokens are redacted.

    // Field names whose value we always scrub before logging. Checked
    // case-insensitively; a `==` token/secret suffix also matches so things
    // like `access_token`, `refreshToken`, `api_key`, `client_secret` all
    // get caught regardless of casing/separator.
    private static readonly SENSITIVE_KEYS = [
        'password',
        'refresh_token',
        'access_token',
        'token',
        'authorization',
        'secret',
        'api_key',
        'apikey',
        'client_secret',
    ]

    private isSensitiveKey (k: string): boolean {
        const kk = k.toLowerCase().replace(/[-_]/g, '')
        return TlinkLicenseService.SENSITIVE_KEYS.some(s => kk === s.replace(/[-_]/g, '') || kk.endsWith(s.replace(/[-_]/g, '')))
    }

    private redactBody (body: any): any {
        return this.redactValue(body, 0)
    }

    /**
     * Returns true when tokens should print in FULL (unredacted).
     *
     * Default: false — tokens are redacted to head/tail by default.
     * Opt in to full-token logging for debugging via:
     *
     *   window.__tlinkLicenseLogFullTokens = true
     *
     * Rationale: full access / refresh tokens in DevTools leak via
     * copy-paste, screenshare and attached issue logs. Audit
     * finding #9 called out the previous opt-out posture as a live-token leak vector — this is the flipped
     * default. Local debugging can still opt in on demand.
     */
    private fullTokenLoggingEnabled (): boolean {
        try {
            // eslint-disable-next-line no-undef
            const g: any = typeof globalThis !== 'undefined' ? globalThis
                : typeof window !== 'undefined' ? window
                    : {}
            return Boolean(g.__tlinkLicenseLogFullTokens)
        } catch {
            return false
        }
    }

    /**
     * Recursively clones `value`, replacing any property whose key is
     * sensitive with a stub. Depth-capped (8 levels) so a pathological
     * payload can't spin us. Arrays and primitives pass through unchanged
     * except for element-level recursion.
     *
     * When __tlinkLicenseLogFullTokens is set on the window, this becomes
     * a passthrough — useful for debugging the activate/heartbeat/refresh
     * flow but never on by default.
     */
    private redactValue (value: any, depth: number): any {
        if (depth > 8 || value === null || value === undefined) {return value}
        if (this.fullTokenLoggingEnabled()) {return value}
        if (Array.isArray(value)) {return value.map(v => this.redactValue(v, depth + 1))}
        if (typeof value !== 'object') {return value}
        const out: any = {}
        for (const k of Object.keys(value)) {
            if (this.isSensitiveKey(k)) {
                const v = value[k]
                // Symmetric handling for access_token + refresh_token: both
                // show a short head/tail so log readers can correlate two
                // log events referencing the same token without exposing
                // the full secret. Used to be asymmetric (access full-
                // redacted, refresh prefix-only) which made debugging
                // rotation cycles painful.
                if (typeof v === 'string'
                    && (k.toLowerCase().includes('refresh_token') || k.toLowerCase().includes('access_token'))
                    && v.length > 24) {
                    out[k] = `${v.slice(0, 8)}…${v.slice(-8)} (${v.length}b)`
                } else if (k.toLowerCase() === 'authorization' && typeof v === 'string') {
                    out[k] = 'Bearer ***'
                } else {
                    out[k] = '***'
                }
            } else {
                out[k] = this.redactValue(value[k], depth + 1)
            }
        }
        return out
    }

    private redactHeaders (headers: Record<string, string> = {}): Record<string, string> {
        if (this.fullTokenLoggingEnabled()) {return { ...headers }}
        const copy: Record<string, string> = {}
        for (const k of Object.keys(headers)) {
            copy[k] = this.isSensitiveKey(k) ? (k.toLowerCase() === 'authorization' ? 'Bearer ***' : '***') : headers[k]
        }
        return copy
    }

    /**
     * Default per-request budget. A fetch with no AbortController hangs
     * forever if the socket accepts the connection but never responds —
     * exactly the class of fault a user-editable serverUrl (audit #7)
     * can produce intentionally. Each endpoint overrides this at the
     * call site; see the constants below.
     */
    private static readonly DEFAULT_FETCH_TIMEOUT_MS = 15_000
    /** Activation: a user is actively watching a spinner, give it room. */
    private static readonly FETCH_TIMEOUT_ACTIVATE_MS = 30_000
    private static readonly FETCH_TIMEOUT_REFRESH_MS = 15_000
    /** At start, a license that may run without the server doesn't wait longer than this for an answer. */
    private static readonly START_WAIT_MS = 3_000
    /** Heartbeat + validate run in the background, short-circuit faster. */
    private static readonly FETCH_TIMEOUT_HEARTBEAT_MS = 10_000
    /** Deactivate is best-effort fire-and-forget on sign-out. */
    private static readonly FETCH_TIMEOUT_DEACTIVATE_MS = 5_000
    /** Health probe used by testServerConnection — short so UI feedback is fast. */
    private static readonly FETCH_TIMEOUT_HEALTH_MS = 5_000
    /** A problem report can carry up to ~240 KB of diagnostics. */
    private static readonly FETCH_TIMEOUT_REPORT_MS = 20_000

    // label + url + init + timeout: every license call passes all four.
    // eslint-disable-next-line @typescript-eslint/max-params
    private async loggedFetch (
        label: string,
        url: string,
        init: RequestInit = {},
        timeoutMs: number = TlinkLicenseService.DEFAULT_FETCH_TIMEOUT_MS,
    ): Promise<any> {
        const method = init.method ?? 'GET'
        const reqBody = init.body ? JSON.parse(init.body as string) : undefined
        // eslint-disable-next-line no-console
        console.info(
            `%c[license:http] → ${method} ${label}`,
            'color:#3b82f6;font-weight:600',
            { url, headers: this.redactHeaders(init.headers as any), body: this.redactBody(reqBody), timeoutMs },
        )
        const t0 = Date.now()
        // Audit #16 — every license request now carries an AbortController
        // so a stalled server (DNS black hole, slowloris, user-pointed-us
        // at evil.local) can't park a promise forever. The caller gets a
        // TIMEOUT-tagged error they can route to offline-grace instead of
        // an indeterminate "still trying" UI.
        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), timeoutMs)
        try {
            const res = await fetch(url, { ...init, signal: controller.signal })
            const bodyText = await res.text()
            let body: any = bodyText
            try { body = JSON.parse(bodyText) } catch { /* non-JSON */ }
            const ms = Date.now() - t0
            // eslint-disable-next-line no-console
            console.info(
                `%c[license:http] ← ${res.status} ${method} ${label} (${ms}ms)`,
                res.ok ? 'color:#16a34a;font-weight:600' : 'color:#dc2626;font-weight:600',
                this.redactBody(body),
            )
            // Reconstruct a Response-like object so callers can .json()/.ok it.
            return {
                ok: res.ok,
                status: res.status,
                headers: res.headers,
                json: async () => body,
                text: async () => bodyText,
            }
        } catch (e: any) {
            const ms = Date.now() - t0
            // Distinguish "we gave up waiting" from "the network said no".
            // Downstream callers (callRefresh, heartbeat) already map any
            // thrown error to offline-grace, but the log line tells ops
            // *why* without them having to open the devtools network tab.
            const timedOut = controller.signal.aborted && ms + 50 >= timeoutMs
            const msg = timedOut
                ? `request timed out after ${timeoutMs}ms`
                : (e?.message ?? String(e))
            // eslint-disable-next-line no-console
            console.error(
                `%c[license:http] ✗ ${method} ${label} (${ms}ms)`,
                'color:#dc2626;font-weight:600',
                msg,
            )
            const err = new Error(msg)
            // Preserve a stable discriminator the caller can switch on.
            // We keep throwing an Error subclass-less value (just tag it)
            // so existing `catch (e: any)` blocks don't break.
            ;(err as any).code = timedOut ? 'TIMEOUT' : (e?.code ?? 'NETWORK')
            ;(err as any).cause = e
            throw err
        } finally {
            clearTimeout(timer)
        }
    }

    // ─── Config / URL ─────────────────────────────────────────────────────
    //
    // serverUrl and productCode are user-overridable at runtime (via the
    // Settings → License UI) and fall back to the build-time config. Known
    // security trade-off: a user can point the client at a mock server that
    // always returns VALID/PAID/TEAM and self-grant any tier. The forward
    // fix is audit #7 — have the server sign every envelope with a key the
    // client verifies against a build-pinned public key — which makes the
    // URL + product code safe to leave user-editable.

    get serverUrl (): string {
        // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing
        return localStorage.getItem(STORAGE_KEY_SERVER_URL)?.trim() || this.config.serverUrl
    }

    set serverUrl (url: string) {
        localStorage.setItem(STORAGE_KEY_SERVER_URL, url)
    }

    /**
     * Product code sent to the license server during activate / validate.
     * Editable at runtime via the Settings UI so a user whose tenant uses
     * a non-default product slug doesn't have to rebuild the app to fix a
     * `PRODUCT_NOT_ENTITLED` rejection. Falls back to the build-time
     * default in `TlinkLicenseConfig`.
     */
    get productCode (): string {
        const stored = localStorage.getItem(STORAGE_KEY_PRODUCT_CODE)?.trim()
        // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing
        return stored || this.config.productCode
    }

    set productCode (code: string) {
        const trimmed = (code || '').trim()
        if (trimmed) {
            localStorage.setItem(STORAGE_KEY_PRODUCT_CODE, trimmed)
        } else {
            localStorage.removeItem(STORAGE_KEY_PRODUCT_CODE)
        }
    }

    /**
     * Last email a user successfully signed in with. Persisted to
     * localStorage so the Settings → License email field can pre-fill on
     * restart, even if the secured token bundle was cleared (offline grace
     * expired, sign-out, etc.). Empty string when nothing has been stored.
     *
     * Passwords are NEVER persisted — that's a deliberate boundary, not an
     * oversight. The user types the password each session.
     */
    get lastSignInEmail (): string {
        return localStorage.getItem(STORAGE_KEY_LAST_EMAIL) ?? ''
    }

    private rememberSignInEmail (email: string): void {
        const trimmed = (email || '').trim()
        if (trimmed) {
            localStorage.setItem(STORAGE_KEY_LAST_EMAIL, trimmed)
        }
    }

    /**
     * Derive the Tyllink API root (`…/api/v1`) from whatever the user
     * pasted into Settings › License server. Every URL builder hangs off
     * that root: licenses are `${apiRoot}/licenses/<action>`, health is
     * `${apiRoot}/health` (NOT under `/licenses`).
     *
     * Accepted base-URL shapes (trailing slashes ignored):
     *
     *   1. **Bare host** — `http://127.0.0.1:8000`, `https://api.example.com`.
     *      No path: the Tyllink backend's routes live under `/api/v1`, so
     *      that is appended. (The old local Express license server's
     *      `/api/licenses/...` shape is no longer supported.)
     *
     *   2. **`/api` only** — `http://host:8000/api`. Treated as `/api/v1`.
     *
     *   3. **API root** — `https://…/dev/api/v1`. Any other path without a
     *      `/licenses` segment is used as-is (gateways may add a stage
     *      prefix such as `/dev`).
     *
     *   4. **Licenses-rooted** — `https://…/api/v1/licenses`. The user
     *      pasted past the API root; `/licenses` is stripped.
     */
    private apiRootFromBase (rawBase: string): string {
        let base = rawBase.trim()
        while (base.endsWith('/')) {
            base = base.slice(0, -1)
        }
        // Pull the path component without depending on `URL` (which
        // throws on invalid inputs). Strip scheme + authority.
        const m = /^(?:[a-z][a-z0-9+.\-]*:\/\/)?[^/]*(\/.*)?$/i.exec(base)
        const path = m?.[1] ?? ''
        const licenses = path.search(/\/licenses(?:\/|$)/i)
        if (licenses >= 0) {return base.slice(0, base.length - path.length + licenses)}
        if (!path) {return `${base}/api/v1`}
        if (/\/api$/i.test(path)) {return `${base}/v1`}
        return base
    }

    /**
     * Build the URL for a license action (`activate`, `deactivate`,
     * `refresh`, `heartbeat`, `validate`, `public-key`).
     *
     * The Tyllink backend exposes a single `/licenses/validate` endpoint
     * that handles both the initial activate-with-credentials call AND
     * the token-refresh call (the request body distinguishes them —
     * password vs refresh_token), so `activate` and `refresh` are both
     * mapped to `validate`. `heartbeat` and `deactivate` have their own
     * routes.
     */
    licenseEndpoint (action: string): string {
        const apiRoot = this.apiRootFromBase(this.serverUrl)
        let cleanAction = String(action).replace(/^\/+/, '')
        if (cleanAction === 'refresh' || cleanAction === 'activate') {
            cleanAction = 'validate'
        }
        return `${apiRoot}/licenses/${cleanAction}`
    }

    /** Build the URL for the server health probe: `${apiRoot}/health`. */
    healthEndpoint (overrideBase?: string): string {
        return `${this.apiRootFromBase(overrideBase ?? this.serverUrl)}/health`
    }

    /** Where "Report a problem" sends reports: `${apiRoot}/support/reports`. */
    supportReportsEndpoint (): string {
        return `${this.apiRootFromBase(this.serverUrl)}/support/reports`
    }

    /**
     * Send a problem report to the Tyllink server (private to Tyllink, unlike
     * a GitHub issue). Signed in, it carries the access token so the server
     * can tie it to the account; otherwise it goes anonymously, which the
     * server accepts too: people on a trial or a broken license report
     * problems as well.
     *
     * Throws an Error with `.status` (HTTP status), `.retryAfter` (seconds,
     * for 429) and `.detail` (the server's message) on an HTTP error, or with
     * `.code` TIMEOUT / NETWORK when the server can't be reached.
     */
    async submitProblemReport (payload: object): Promise<{ id: string, receivedAt: string | null }> {
        if (this.proxy) {return this.proxy.submitProblemReport(payload)}
        const headers: Record<string, string> = { 'Content-Type': 'application/json' }
        if (this.accessToken && !this.isAccessExpired()) {
            headers.Authorization = `Bearer ${this.accessToken}`
        }
        const res = await this.loggedFetch('support/reports', this.supportReportsEndpoint(), {
            method: 'POST',
            headers,
            body: JSON.stringify(payload),
        }, TlinkLicenseService.FETCH_TIMEOUT_REPORT_MS)
        const body = await res.json().catch(() => null)
        if (!res.ok) {
            const detail = typeof body?.detail === 'string'
                ? body.detail
                : typeof body?.message === 'string' ? body.message : null
            const err = new Error(detail ?? `The server answered ${res.status}`)
            ;(err as any).status = res.status
            ;(err as any).detail = detail
            const retryAfter = Number(res.headers?.get?.('retry-after') ?? body?.retry_after)
            ;(err as any).retryAfter = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : null
            throw err
        }
        return {
            id: String(body?.id ?? ''),
            receivedAt: typeof body?.received_at === 'string' ? body.received_at : null,
        }
    }

    // ─── Bootstrap (call from app startup) ────────────────────────────────

    /**
     * Called once on app start. Tries to restore a valid session from keychain;
     * falls back to `unauthenticated` if none exists. The host app should then
     * show the activation dialog and call `activateLicense()` if needed.
     *
     * Returns the resolved LicenseStatus so the caller can hard-block.
     *
     * Idempotent: multiple call sites (appRoot.ngOnInit, app.service
     * tab-recovery gate) share a single in-flight promise so the bootstrap
     * only runs once per launch. Without this, two callers would race and
     * potentially apply duplicate envelopes to the keychain.
     */
    async bootstrap (): Promise<LicenseStatus> {
        if (this.proxy) {return this.proxy.bootstrap()}
        if (this.bootstrapPromise) {return this.bootstrapPromise}
        this.bootstrapPromise = this._bootstrap()
        return this.bootstrapPromise
    }

    private bootstrapPromise: Promise<LicenseStatus> | null = null
    /** Counts the user's own sign-ins, sign-outs and codes. */
    private signInChanges = 0

    private async _bootstrap (): Promise<LicenseStatus> {
        try {
            return await this.restoreSession()
        } catch (err) {
            // An unresolved state would refuse every session until the next start.
            // eslint-disable-next-line no-console
            console.error('[license:bootstrap] failed', err)
            if (this.licenseStatus === 'unknown') {
                this.licenseStatus = 'unauthenticated'
                this.problem = 'NexTerm could not check your license. Sign in again, or restart NexTerm.'
                this.emit()
            }
            return this.licenseStatus
        }
    }

    private async restoreSession (): Promise<LicenseStatus> {
        // Fire-and-forget — pin the RSA public key for offline activation codes
        // while we (probably) have network. Next launch can redeem a code even
        // if the server is blocked by firewall/VPN.
        this.seedOfflinePublicKeyFromServer().catch(() => { /* best-effort */ })

        // Load the clock high-water-mark BEFORE the first verify so a
        // rolled-back-clock launch can't resurrect an expired offline
        // blob. See bumpClockHwm / effectiveNowSeconds for the full
        // rollback-defense design (audit #1).
        await this.loadClockHwm()

        let bundle: StoredLicenseBundle | null = null
        try {
            bundle = await this.storage.load()
        } catch (err) {
            return this.startWithoutSavedSession(err)
        }

        // Offline-session path: a previous launch redeemed an offline activation
        // code. We stored the JWT blob in the accessToken slot and the sentinel
        // 'offline' in refreshToken. Re-verify the blob locally — no server
        // round-trip — and either re-apply or drop back to sign-in.
        if (bundle && bundle.refreshToken === TlinkLicenseService.OFFLINE_SESSION_SENTINEL) {
            const verified = await this.verifyOfflineBlob(bundle.accessToken)
            if (verified.ok) {
                // eslint-disable-next-line no-console
                console.info('%c[license:bootstrap] resumed offline session',
                    'color:#16a34a;font-weight:600',
                    {
                        endDate: verified.payload.end_date,
                        exp: verified.payload.exp,
                    })
                await this.applyOfflinePayload(verified.payload, bundle.accessToken, false)
                // Hydrate the rest of the bundle so the UI shows the cached
                // user + dates immediately. applyOfflinePayload set most of
                // this from the freshly-verified payload; we just sync the
                // remaining bookkeeping.
                this.lastServerContactAt = bundle.lastServerContactAt ? new Date(bundle.lastServerContactAt) : null
                // No heartbeat / refresh — there's no server to contact for
                // this session type. The blob's exp determines validity.
                return this.licenseStatus
            }
            // The code can't be used now. It stays saved: the reason may pass (a
            // clock set wrong, a machine id that can't be read), and it is checked
            // again at every start.
            // eslint-disable-next-line no-console
            console.warn('%c[license:bootstrap] stored offline session does not verify',
                'color:#dc2626;font-weight:700',
                { reason: verified.message })
            this.reset()
            return this.useTrialOrExplain(verified.message)
        }

        // Fast path: real license bundle exists — try to refresh against server.
        if (bundle) {
            this.hydrateFromBundle(bundle)
            this.licenseStatus = 'unknown'   // resolved below

            const answer = this.refreshSession()
            if (this.canRunWithoutServer()) {
                const slow = new Promise<'slow'>(resolve => setTimeout(() => resolve('slow'), TlinkLicenseService.START_WAIT_MS))
                if (await Promise.race([answer, slow]) === 'slow') {
                    // The server takes its time, and this license may run
                    // without it: open the app, and act on the answer when it comes.
                    this.licenseStatus = 'active'
                    this.emit()
                    this.startHeartbeat()
                    const change = this.signInChanges
                    void answer.then(envelope => {
                        // The user may have signed in or out meanwhile.
                        if (change === this.signInChanges) {void this.applyStartAnswer(envelope)}
                    })
                    return this.licenseStatus
                }
            }
            return this.applyStartAnswer(await answer)
        }

        // No prior bundle: first-time user path → trial.
        return this.resolveTrial()
    }

    /** What the server's answer at start (null: no answer) means for the saved session. */
    private async applyStartAnswer (envelope: LicenseEnvelope | null): Promise<LicenseStatus> {
        if (envelope?.license_status === 'VALID') {
            this.applyEnvelope(envelope)
            // Re-persist so the fresh tokens + (now server-sourced) email
            // make it back to the keychain. Self-heals bundles written by
            // older builds that didn't carry userEmail.
            await this.persist()
            this.scheduleRefresh()
            this.startHeartbeat()
            return this.licenseStatus
        }

        // No answer, or the server didn't accept the saved session. Within the
        // 48h window it stays active on cached state. Past it, a paid license
        // stays active until its end date, unless the server names a genuine
        // revocation: their endDate IS the local validity boundary, that's what
        // they paid for. An expired sign-in (SESSION_EXPIRED) is not a
        // revocation; the user is asked to sign in again when it suits them.
        // Server-side revocations propagate at the next successful contact.
        const reason = envelope?.reason_code ?? null
        const isRevocation = !!reason && TlinkLicenseService.BOOTSTRAP_REVOCATION_CODES.has(reason)
        const withinGrace = !!this.lastServerContactAt && this.isWithinGrace(this.lastServerContactAt.getTime())
        if (withinGrace || !isRevocation && this.isPaidWithinSubscription()) {
            // eslint-disable-next-line no-console
            console.warn('%c[license:bootstrap] license not confirmed by the server — staying active',
                'color:#f59e0b;font-weight:700',
                {
                    reason: reason ?? 'unreachable',
                    endDate: this.endDate,
                    billingType: this.billingType,
                    lastServerContactAt: this.lastServerContactAt?.toISOString() ?? null,
                    gracePeriodHours: this.config.gracePeriodHours,
                })
            this.offlineGrace = true
            this.licenseStatus = 'active'
            this.lastReasonCode = reason
            this.emit()
            this.startHeartbeat()
            if (!envelope) {this.retryRefreshLater()}
            return this.licenseStatus
        }

        // Real revocation OR server unreachable + not paid-within-
        // subscription. Wipe and drop to the sign-in dialog with the
        // reason preserved so the UI can show "device limit reached"
        // / "seat revoked" / etc. instead of a generic "trial expired".
        // eslint-disable-next-line no-console
        console.warn('%c[license:bootstrap] clearing session',
            'color:#dc2626;font-weight:700',
            {
                reason,
                isRevocation,
                endDate: this.endDate,
                billingType: this.billingType,
                envelope: envelope ? 'non-VALID' : 'unreachable',
            })
        this.stopTimers()
        await this.clearOwnSession()
        this.reset()
        if (envelope) {
            this.licenseStatus = reason === 'LICENSE_EXPIRED' ? 'expired' : 'invalid'
            this.lastReasonCode = reason
        } else {
            this.licenseStatus = 'unauthenticated'
            this.lastReasonCode = null
        }
        this.emit()
        return this.licenseStatus
    }

    /**
     * The keychain can't be read: there is none (some Linux desktops), or the
     * question macOS asks was answered with Deny. A saved sign-in stays where
     * it is. Someone who never signed in runs on the trial.
     */
    private async startWithoutSavedSession (err: unknown): Promise<LicenseStatus> {
        // eslint-disable-next-line no-console
        console.warn('[license:bootstrap] saved license not readable:', (err as Error).message)
        const problem = 'NexTerm could not read your saved license from the system keychain. Restart NexTerm and allow access, or sign in again.'
        if (!this.lastSignInEmail) {return this.useTrialOrExplain(problem)}
        this.licenseStatus = 'unauthenticated'
        this.lastReasonCode = null
        this.problem = problem
        this.emit()
        return this.licenseStatus
    }

    /** The trial while it lasts; after it, "sign in" with the reason the saved license isn't used. */
    private async useTrialOrExplain (problem: string): Promise<LicenseStatus> {
        if (await this.resolveTrial() !== 'active') {
            this.licenseStatus = 'unauthenticated'
            this.lastReasonCode = null
            this.problem = problem
            this.emit()
        }
        return this.licenseStatus
    }

    /**
     * Decides what to do when there's no server-issued license. Either starts
     * a fresh 30-day trial, continues an in-progress one, or (if the trial
     * already expired on a previous launch) blocks with status = expired.
     */
    private async resolveTrial (): Promise<LicenseStatus> {
        let startMs = await this.storage.loadTrialStart()
        if (startMs === null) {
            startMs = Date.now()
            await this.storage.saveTrialStart(startMs)
        }
        this.trialStartAt = startMs

        // Hours, not whole days: the last day of the trial counts too.
        if (this.trialHoursRemaining > 0) {
            // Enter trial: full features (TRIAL + INDIVIDUAL, server-equivalent).
            this.isLocalTrial = true
            this.billingType = 'TRIAL'
            this.licenseType = 'INDIVIDUAL'
            this.startDate = new Date(startMs).toISOString().slice(0, 10)
            this.endDate = new Date(startMs + this.config.trialDurationDays * 24 * 60 * 60 * 1000).toISOString().slice(0, 10)
            this.licenseStatus = 'active'
            this.emit()
            return this.licenseStatus
        }

        // Trial elapsed — block until sign-in.
        this.isLocalTrial = false
        this.licenseStatus = 'expired'
        this.lastReasonCode = 'LICENSE_EXPIRED'
        this.emit()
        return this.licenseStatus
    }

    /**
     * Days left in the local trial, to the nearest day, so that a new trial
     * says 30. 0 on the last day (the UI shows the hours then), and when not
     * on a trial.
     */
    get trialDaysRemaining (): number {
        // A secondary instance (another plugin's bundle) mirrors the primary
        // but not trialStartAt, so Settings showed "0 of 30 trial days left"
        // next to "Expires … · 28 days left". Ask the primary.
        if (this.proxy) {return this.proxy.trialDaysRemaining}
        if (!this.trialStartAt) {return 0}
        const endMs = this.trialStartAt + this.config.trialDurationDays * 24 * 60 * 60 * 1000
        const days = (endMs - Date.now()) / (24 * 60 * 60 * 1000)
        return days < 1 ? 0 : Math.round(days)
    }

    /** Trial time left, for the UI: "12 days", "1 day", and "5 hours" on the last day. */
    get trialLeft (): string {
        const days = this.trialDaysRemaining
        const [count, unit] = days > 0 ? [days, 'day'] : [this.trialHoursRemaining, 'hour']
        return `${count} ${unit}${count === 1 ? '' : 's'}`
    }

    /**
     * True when the server wants a new sign-in while the license goes on
     * working: the saved sign-in had expired, for example after a few days
     * without NexTerm.
     */
    get signInNeeded (): boolean {
        return this.licenseStatus === 'active' && !this.isLocalTrial && this.lastReasonCode === 'SESSION_EXPIRED'
    }

    /**
     * External URL to send users to for buying / upgrading a license.
     * Mirrors the field consumed by the activation dialog's "Get a
     * license" footer link — exposing it on the service so the bottom
     * shortcut bar can wire an Upgrade button without having to
     * re-inject TLINK_LICENSE_CONFIG everywhere.
     */
    get purchaseUrl (): string {
        return this.config.purchaseUrl
    }

    /**
     * True while the app should run in read-only mode: license is
     * expired or invalid, so new sessions should be blocked but
     * existing tabs stay viewable. Lets paying users whose card just
     * failed keep looking at their work instead of getting a wall.
     * Also drives the persistent "Reactivate" banner.
     */
    get isReadOnly (): boolean {
        return this.licenseStatus === 'expired' || this.licenseStatus === 'invalid'
    }

    /**
     * True when the current `active` session was activated via an offline
     * code (no server round-trip). Set exclusively by `applyOfflinePayload`
     * via the `'offline:'` deviceId prefix — nothing else in the codebase
     * writes that prefix, so it's a safe invariant. Used by the license
     * menu to surface an "Offline Code" chip so users and admins can tell
     * an offline session from an online one at a glance (an online session
     * briefly showing offlineGrace during server outages is NOT the same
     * thing).
     */
    get isOfflineSession (): boolean {
        return this.licenseStatus === 'active'
            && !!this.deviceId
            && this.deviceId.startsWith('offline:')
    }

    /**
     * Until when this computer's activation code works (ms), null without one.
     * The license itself often ends much later: a code has to be renewed.
     */
    get offlineCodeUntil (): number | null {
        if (this.proxy) {return this.proxy.offlineCodeUntil}
        return this.isOfflineSession && this.accessExpiresAt ? this.accessExpiresAt : null
    }

    /** The last week of an activation code: time to get the next one. */
    get offlineCodeEndsSoon (): boolean {
        const until = this.offlineCodeUntil
        return until !== null && until - Date.now() < 7 * 24 * 60 * 60 * 1000
    }

    /** The website where a user finds their licenses and activation codes, as they type it. */
    get accountSite (): string {
        try {
            return new URL(this.config.purchaseUrl).host
        } catch {
            return this.config.purchaseUrl
        }
    }

    /**
     * Hours left in the trial — for the "< 1 day" edge case where the day
     * counter has already hit 0 but we haven't actually expired yet. Callers
     * should show this when `trialDaysRemaining === 0` and the trial is still
     * technically running, so users get a last-chance warning instead of an
     * abrupt flip.
     */
    get trialHoursRemaining (): number {
        if (this.proxy) {return this.proxy.trialHoursRemaining}
        if (!this.trialStartAt) {return 0}
        const endMs = this.trialStartAt + this.config.trialDurationDays * 24 * 60 * 60 * 1000
        return Math.max(0, Math.ceil((endMs - Date.now()) / (60 * 60 * 1000)))
    }

    /**
     * Public accessor for this machine's fingerprint hash. Used by the Settings
     * UI to show users a copy-able value they can send to their admin so an
     * offline activation code can be minted *bound to this specific device*.
     * Returns null until the first compute completes; UI should handle that
     * by falling back to "—" until it resolves.
     */
    getDeviceFingerprint (): Promise<string> {
        if (this.proxy) {return this.proxy.getDeviceFingerprint()}
        return this.fingerprint.get()
    }

    /**
     * True once a verify/bootstrap/heartbeat has observed local time more
     * than CLOCK_ROLLBACK_TOLERANCE_SECONDS behind the persisted HWM.
     * Latches until the next successful server contact bumps HWM forward
     * past local now (which only happens if the user corrects their
     * clock and goes back online).
     */
    get clockRollbackDetected (): boolean {
        if (this.proxy) {return this.proxy.clockRollbackDetected}
        return this._clockRollbackDetected
    }

    /** Current persisted clock high-water-mark, in unix seconds. Exposed for UI. */
    get clockHwmUnixSeconds (): number | null {
        if (this.proxy) {return this.proxy.clockHwmUnixSeconds}
        return this.clockHwmSeconds
    }

    // ─── Clock rollback helpers ──────────────────────────────────────────

    /**
     * Returns the "effective now" for freshness/expiration checks. We
     * take the maximum of wall-clock now, the persisted HWM, and
     * (optionally) a blob's `iat` claim. An attacker who rolls the OS
     * clock back can't drag the effective now below what we've already
     * seen, so an expired offline code stays expired.
     */
    private effectiveNowSeconds (iatSeconds?: number): number {
        const nowSec = Math.floor(Date.now() / 1000)
        return Math.max(nowSec, this.clockHwmSeconds ?? 0, iatSeconds ?? 0)
    }

    /**
     * Bumps the in-memory HWM to max(current, sample), and persists to
     * keychain if the delta since last persist crosses the debounce
     * threshold. Called from every path that successfully observes a
     * real time (server success, offline verify success).
     *
     * Also fires the rollback flag: if we just observed that wall-clock
     * now is CLOCK_ROLLBACK_TOLERANCE_SECONDS behind the stored HWM,
     * something moved the OS clock backward.
     */
    private async bumpClockHwm (sampleSec?: number): Promise<void> {
        const nowSec = Math.floor(Date.now() / 1000)
        const sample = sampleSec ?? nowSec
        // Rollback check uses the pre-bump HWM — we want to alarm
        // when wall-clock now is behind what we've ALREADY persisted,
        // not after this call clamps it forward.
        if (this.clockHwmSeconds
            && nowSec + TlinkLicenseService.CLOCK_ROLLBACK_TOLERANCE_SECONDS < this.clockHwmSeconds) {
            this._clockRollbackDetected = true
        } else if (this._clockRollbackDetected
            && nowSec >= this.clockHwmSeconds!) {
            // Clock has caught back up; clear the flag. (A legit NTP
            // skew-and-correct would land here; so would an attacker
            // who fixed their clock after being blocked — which is
            // the correct outcome.)
            this._clockRollbackDetected = false
        }
        const next = Math.max(this.clockHwmSeconds ?? 0, sample)
        if (next === this.clockHwmSeconds) {return}
        this.clockHwmSeconds = next
        if (next - this.clockHwmPersistedSeconds >= TlinkLicenseService.CLOCK_HWM_PERSIST_INTERVAL_SECONDS
            || this.clockHwmPersistedSeconds === 0) {
            this.clockHwmPersistedSeconds = next
            try {
                await this.storage.saveClockHwm(next)
            } catch (err) {
                // eslint-disable-next-line no-console
                console.warn('[license] clock HWM persist failed:', (err as Error).message)
            }
        }
    }

    /**
     * The server just told us the time. That beats this computer's clock, and
     * corrects a mark left ahead by a clock that was once set fast: such a
     * mark refused offline codes until the date came round.
     */
    private async noteServerTime (seconds: number | null): Promise<void> {
        if (seconds === null) {return this.bumpClockHwm()}
        if ((this.clockHwmSeconds ?? 0) > seconds) {
            this.clockHwmSeconds = null
            this.clockHwmPersistedSeconds = 0
        }
        await this.bumpClockHwm(seconds)
        this._clockRollbackDetected = Date.now() / 1000 + TlinkLicenseService.CLOCK_ROLLBACK_TOLERANCE_SECONDS < seconds
    }

    /**
     * Loads the persisted HWM into memory. Called once at bootstrap
     * before any verify. If local wall-clock now is already behind the
     * stored HWM, latches `_clockRollbackDetected` immediately so the
     * UI can surface the warning before the user tries an offline
     * redeem.
     */
    private async loadClockHwm (): Promise<void> {
        try {
            this.clockHwmSeconds = await this.storage.loadClockHwm()
        } catch {
            this.clockHwmSeconds = null
        }
        if (this.clockHwmSeconds) {
            this.clockHwmPersistedSeconds = this.clockHwmSeconds
            const nowSec = Math.floor(Date.now() / 1000)
            if (nowSec + TlinkLicenseService.CLOCK_ROLLBACK_TOLERANCE_SECONDS < this.clockHwmSeconds) {
                this._clockRollbackDetected = true
                // eslint-disable-next-line no-console
                console.warn(
                    '[license] clock rollback detected at bootstrap — local now=%d, persisted hwm=%d (delta=%ds)',
                    nowSec, this.clockHwmSeconds, this.clockHwmSeconds - nowSec,
                )
            }
        }
    }

    // ─── Public API ───────────────────────────────────────────────────────

    async activateLicense (email: string, password: string): Promise<ActivationResult> {
        if (this.proxy) {return this.proxy.activateLicense(email, password)}
        if (!email.trim() || !password) {
            return { success: false, message: 'Email and password are required' }
        }

        let fp = ''
        try {
            fp = await this.fingerprint.get()
        } catch (e) {
            // Platform refused machine identity (audit #13). Can't activate
            // without a bound fingerprint; surface the support code so the
            // user can forward it to ops rather than retrying silently.
            return { success: false, message: (e as Error).message || 'Machine identity unavailable.' }
        }
        const body = {
            email: email.trim(),
            password,
            product_code: this.productCode,
            device_fingerprint_hash: fp,
            platform: this.fingerprint.getPlatform(),
            os_version: this.fingerprint.getOsVersion(),
            app_version: this.config.appVersion,
            mac_address: this.fingerprint.getPrimaryMac(),
        }

        try {
            const res = await this.loggedFetch('licenses/activate', this.licenseEndpoint('activate'), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body),
            }, TlinkLicenseService.FETCH_TIMEOUT_ACTIVATE_MS)
            const envelope = this.normalizeEnvelope(await res.json())

            if (envelope.license_status === 'VALID') {
                this.signInChanges += 1
                this.userEmail = email.trim()
                // Remember the email separately (localStorage, not keychain)
                // so the Settings UI can pre-fill it on next launch even if
                // the secured bundle gets wiped. Saved BEFORE applyEnvelope
                // so a downstream failure can't lose this UX win.
                this.rememberSignInEmail(this.userEmail)
                // Suppress the trial UI in this session, but leave the trial
                // marker on disk. The 30-day clock counts from install time —
                // not from the current session — so a sign-out / re-login cycle
                // can't mint a fresh trial window.
                this.isLocalTrial = false
                this.applyEnvelope(envelope)
                const saved = await this.persist()
                this.scheduleRefresh()
                this.startHeartbeat()
                return {
                    success: true,
                    message: saved
                        ? 'Activation successful'
                        : 'Signed in. NexTerm could not save the sign-in in the system keychain, so it will ask again at the next start.',
                    reasonCode: 'OK',
                }
            }

            this.lastReasonCode = envelope.reason_code
            this.emit()
            return { success: false, message: this.humanReason(envelope.reason_code), reasonCode: envelope.reason_code }
        } catch (e: any) {
            // Network error — distinguish from server-returned INVALID so the
            // user knows the app works on trial and where to look next.
            const onTrial = this.isLocalTrial && this.trialDaysRemaining > 0
            const trialHint = onTrial
                ? ` Your ${this.trialDaysRemaining}-day trial is still active.`
                : ''
            return {
                success: false,
                message:
                    `Cannot reach the license server at ${this.serverUrl}. ` +
                    `Check your network, VPN, or firewall — if your organisation blocks outbound HTTP, ` +
                    `activate with a code from ${this.accountSite} (My Entitlements) instead.${trialHint}`,
            }
        }
    }

    /**
     * User-triggered refresh from the License management UI. Hits
     * `/api/licenses/refresh` right now (instead of waiting for the ~13-minute
     * preemptive timer), re-applies the envelope, re-schedules the next
     * refresh, and reports the outcome for the caller to toast.
     */
    /**
     * Whether the app can list / remove the user's other devices itself.
     *
     * Always false against the Tyllink backend: its self-service routes
     * (`GET /devices/mine`, `DELETE /devices/mine/{id}`) require a website
     * sign-in (access) token plus an `X-Tenant-ID` header, and the desktop
     * license token is refused there. Users manage devices on the website
     * (My Entitlements › Your devices). Hosts should hide any device-list UI
     * when this is false.
     */
    readonly selfServiceDevicesSupported = false

    /**
     * Self-service device list. Not available to the desktop client (see
     * `selfServiceDevicesSupported`); returns [] without a network call.
     */
    async listMyDevices (): Promise<any[]> {
        if (this.proxy) {return this.proxy.listMyDevices()}
        return []
    }

    /**
     * Self-service device removal. Not available to the desktop client (see
     * `selfServiceDevicesSupported`); returns false without a network call.
     * To release *this* device's seat, use `deactivateLicense()`.
     */
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    async deactivateMyDevice (_activationId: string): Promise<boolean> {
        if (this.proxy) {return this.proxy.deactivateMyDevice(_activationId)}
        return false
    }

    async refreshLicense (): Promise<ActivationResult> {
        if (this.proxy) {return this.proxy.refreshLicense()}
        if (!this.refreshToken) {
            return { success: false, message: 'Not signed in — nothing to refresh.' }
        }
        // If the server already proved it doesn't support token-only
        // refresh (sticky flag set after a previous 422 detected
        // missing-credentials body), return a clear message instead of
        // making a doomed HTTP call. Caller's UI button can also bind
        // to `heartbeatDisabled` to hide / grey the button.
        if (this.heartbeatDisabledByServer) {
            return {
                success: false,
                message: 'This license server requires sign-in to refresh — your current tokens stay valid until you sign out.',
            }
        }
        const envelope = await this.refreshSession()
        if (!envelope) {
            // callRefresh might have set heartbeatDisabledByServer just now
            // if THIS call detected the missing-credentials shape. Return a
            // matching message so the user sees the same explanation
            // whether they hit the button before or after the auto-detect.
            // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
            if (this.heartbeatDisabledByServer) {
                return {
                    success: false,
                    message: 'This license server requires sign-in to refresh — your current tokens stay valid until you sign out.',
                }
            }
            return { success: false, message: 'License server unreachable.' }
        }
        if (envelope.license_status === 'VALID') {
            this.applyEnvelope(envelope)
            await this.persist()
            this.scheduleRefresh()
            return { success: true, message: 'License refreshed.', reasonCode: 'OK' }
        }
        // INVALID — only treat as a real revocation when the reason_code
        // matches a known revocation. Same policy as refreshTick /
        // heartbeatTick: a malformed INVALID with no/unknown reason
        // doesn't sign the user out. Returns an error message but keeps
        // the session.
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
        if (envelope.reason_code && TlinkLicenseService.HEARTBEAT_REVOCATION_CODES.has(envelope.reason_code)) {
            await this.handleInvalid(envelope.reason_code)
        } else {
            this.lastReasonCode = envelope.reason_code
            this.emit()
        }
        return { success: false, message: this.humanReason(envelope.reason_code), reasonCode: envelope.reason_code }
    }

    async deactivateLicense (skipServerCall = false): Promise<void> {
        if (this.proxy) {return this.proxy.deactivateLicense(skipServerCall)}
        // Best-effort server-side deactivate. If it fails (no network, expired
        // token), we still clear local state so the user can sign in again.
        // skipServerCall=true when the caller already deactivated this device
        // via /devices/:id/deactivate — the token is no longer valid for the
        // device-scoped /deactivate endpoint and calling it returns 403.
        if (!skipServerCall) {
            try {
                // Swallows FingerprintUnavailableError too — if we can't
                // compute the fp we obviously can't tell the server which
                // device to deactivate, but we still want to clear local
                // state. The outer catch handles both network + fp failures
                // identically (log + continue).
                const fp = await this.fingerprint.get()
                const res = await this.loggedFetch('licenses/deactivate', this.licenseEndpoint('deactivate'), {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${this.accessToken ?? ''}` },
                    body: JSON.stringify({ device_fingerprint_hash: fp }),
                }, TlinkLicenseService.FETCH_TIMEOUT_DEACTIVATE_MS)
                if (!res.ok) {
                    // Log — local state still clears below, but support wants to see WHY
                    // a deactivate was rejected (expired token vs revoked seat vs server 5xx).
                    // eslint-disable-next-line no-console
                    console.warn(`[license] server-side deactivate returned ${res.status}; clearing local state anyway`)
                }
            } catch (err) {
                // Network error or fingerprint-unavailable — same: log and keep going.
                // eslint-disable-next-line no-console
                console.warn('[license] server-side deactivate skipped:', (err as Error).message)
            }
        }
        this.stopTimers()
        this.signInChanges += 1
        try {
            await this.storage.clear()
        } catch (err) {
            // eslint-disable-next-line no-console
            console.warn('[license] saved session not deleted:', (err as Error).message)
        }
        this.reset()
        // Intentional sign-out → go straight to unauthenticated. We don't
        // resume the local trial here: trial is for first-time users who've
        // never signed in, not a fallback for a paid user who just signed out.
        this.licenseStatus = 'unauthenticated'
        this.emit()
    }

    /**
     * True when the app should refuse to start NEW sessions. This is the
     * gate `profiles.service.openNewTabForProfile` consults — existing tabs
     * stay read-only-but-visible, Settings stays reachable, but no new SSH,
     * RDP, gNMI, collector, serial, telnet session can be opened.
     *
     * Covers every non-active state: `expired` (trial / paid lapsed),
     * `invalid` (SEAT_REVOKED, DEVICE_LIMIT_REACHED, SIGNATURE_INVALID,
     * DEVICE_MISMATCH, …), and `unauthenticated` (sign-out AND the
     * expired-offline-code path, which drops to `unauthenticated` after
     * the bundle fails re-verification on relaunch). A brief `unknown`
     * state during bootstrap is also blocked — bootstrap resolves fast,
     * and letting a user race it would leak access.
     *
     * A user whose trial is still running is `active` (TRIAL billing),
     * so this doesn't gate fresh installs during their trial window.
     */
    get shouldBlockApp (): boolean {
        return this.licenseStatus !== 'active'
    }

    /**
     * Human-readable reason for the current block, keyed off licenseStatus
     * and lastReasonCode. The UI shows this verbatim when a new-session
     * open is refused.
     */
    get blockedReason (): string {
        if (!this.shouldBlockApp) {return ''}
        if (this.problem) {return this.problem}
        if (this.licenseStatus === 'expired') {
            return 'License expired — reactivate to open new sessions. Open tabs keep working.'
        }
        if (this.licenseStatus === 'invalid') {
            const code = this.lastReasonCode
            if (code === 'SEAT_REVOKED') {
                return 'Your seat was revoked — contact your admin to open new sessions.'
            }
            if (code === 'DEVICE_LIMIT_REACHED') {
                return 'Device limit reached — deactivate another device to open new sessions.'
            }
            if (code === 'DEVICE_MISMATCH') {
                return 'Your license is now in use on another computer — sign in again to use it here.'
            }
            if (code === 'SESSION_EXPIRED') {
                return 'Your sign-in has expired — sign in again to open new sessions.'
            }
            return 'License is invalid — reactivate to open new sessions.'
        }
        if (this.licenseStatus === 'unauthenticated') {
            return 'Sign in (or redeem an offline code) to open new sessions.'
        }
        return 'License state is resolving — try again in a moment.'
    }

    /** True when a trial banner should be shown. */
    get showTrialBanner (): boolean {
        return this.licenseStatus === 'active' && this.billingType === 'TRIAL'
    }

    /**
     * Feature gate. TRIAL and TEAM always allow. PAID + INDIVIDUAL only allows
     * features not listed in `teamOnlyFeatures`.
     */
    isFeatureAvailable (feature: string): boolean {
        if (this.licenseStatus !== 'active') {return false}
        if (this.billingType === 'TRIAL') {return true}
        if (this.licenseType === 'TEAM') {return true}
        // PAID + INDIVIDUAL:
        return !this.config.teamOnlyFeatures.includes(feature)
    }

    async testServerConnection (url?: string): Promise<ServerTestResult> {
        if (this.proxy) {return this.proxy.testServerConnection(url)}
        const raw = (url ?? this.serverUrl).trim()
        if (!/^https?:\/\/[^/\s]+/i.test(raw)) {
            return { reachable: false, message: 'URL must start with http:// or https:// (e.g. https://license.example.com/api/v1)' }
        }
        const healthUrl = this.healthEndpoint(raw)
        // A CSP block surfaces from fetch() as a bare "Failed to fetch",
        // indistinguishable from a refused connection. The browser does
        // fire a `securitypolicyviolation` event for it, so listen while
        // the probe runs to report the real cause.
        const csp = { blocked: false }
        const onCsp = (ev: any) => {
            const blocked = String(ev?.blockedURI ?? '')
            if (ev?.effectiveDirective === 'connect-src' && blocked && healthUrl.startsWith(blocked.replace(/\/+$/, ''))) {
                csp.blocked = true
            }
        }
        const doc: any = typeof document !== 'undefined' ? document : null
        doc?.addEventListener('securitypolicyviolation', onCsp)
        const t0 = Date.now()
        try {
            const res = await this.loggedFetch('health', healthUrl, { method: 'GET' }, TlinkLicenseService.FETCH_TIMEOUT_HEALTH_MS)
            const latencyMs = Date.now() - t0
            if (res.ok) {return { reachable: true, message: 'Server reachable', latencyMs }}
            if (res.status === 404) {
                return { reachable: false, message: `HTTP 404 at ${healthUrl} — wrong path; the server URL should end in /api/v1` }
            }
            return { reachable: false, message: `HTTP ${res.status} from ${healthUrl}` }
        } catch (e: any) {
            // The violation event is dispatched asynchronously; give it a tick.
            await new Promise(r => setTimeout(r, 0))
            if (csp.blocked) {
                return {
                    reachable: false,
                    message: `blocked by this app build's Content-Security-Policy (connect-src) — ${new URL(healthUrl).origin} isn't allowed. Use an https URL or a newer build.`,
                }
            }
            if (e?.code === 'TIMEOUT') {
                return { reachable: false, message: `no response from ${healthUrl} within ${TlinkLicenseService.FETCH_TIMEOUT_HEALTH_MS / 1000}s` }
            }
            const detail = e?.message && e.message !== 'Failed to fetch' ? ` (${e.message})` : ''
            return {
                reachable: false,
                message: `could not connect to ${healthUrl}${detail} — server not running, wrong host/port, or TLS/certificate error`,
            }
        } finally {
            doc?.removeEventListener('securitypolicyviolation', onCsp)
        }
    }

    getLicenseInfo (): LicenseInfo {
        return this.snapshot()
    }

    // ─── Offline activation code ─────────────────────────────────────────
    //
    // Flow:
    //   1. Admin mints a code: POST /api/users/:id/entitlements/:entId/offline-code
    //   2. Admin delivers the code out-of-band (email, Slack, QR, USB)
    //   3. User pastes it into the activation dialog -> redeemOfflineCode()
    //   4. Client verifies the RS256 signature against the server's public key
    //      (fetched once from /api/licenses/public-key and cached) and applies
    //      the entitlement locally. No network required after step 3.

    private static readonly OFFLINE_KEY_STORAGE = 'tlink-license-offline-public-key'

    /**
     * Returns the RSA public key used to verify offline activation blobs.
     *
     * Offline activation is for users who CAN'T reach the license server, so
     * the key can't come from the server at redeem time. Priority:
     *   1. `config.offlinePublicKey` — baked in at build time (production).
     *   2. localStorage seed — in dev, we allow a one-time fetch so devs don't
     *      need to paste the PEM into config. Never relied on in prod.
     */
    private getOfflinePublicKey (): string | null {
        const fromConfig = this.config.offlinePublicKey
        if (fromConfig && fromConfig.includes('BEGIN PUBLIC KEY')) {return fromConfig}
        try {
            const seeded = localStorage.getItem(TlinkLicenseService.OFFLINE_KEY_STORAGE)
            if (seeded && seeded.includes('BEGIN PUBLIC KEY')) {return seeded}
        } catch { /* localStorage unavailable */ }
        return null
    }

    /**
     * Dev-convenience: if the config didn't bake in a public key, try to
     * fetch it from the license server while we have network. This only runs
     * once per install (cached in localStorage). In production deployments
     * the key should be pinned via `config.offlinePublicKey`.
     */
    private async seedOfflinePublicKeyFromServer (): Promise<void> {
        if (this.config.offlinePublicKey) {return}   // already pinned
        try {
            if (localStorage.getItem(TlinkLicenseService.OFFLINE_KEY_STORAGE)) {return}
        } catch { /* ignore */ }
        try {
            const res = await this.loggedFetch('licenses/public-key', this.licenseEndpoint('public-key'), { method: 'GET' }, TlinkLicenseService.FETCH_TIMEOUT_HEALTH_MS)
            if (!res.ok) {return}
            const pem = await res.text()
            if (typeof pem === 'string' && pem.includes('BEGIN PUBLIC KEY')) {
                try { localStorage.setItem(TlinkLicenseService.OFFLINE_KEY_STORAGE, pem) } catch { /* ignore */ }
            }
        } catch { /* offline is fine — config.offlinePublicKey should be set for prod */ }
    }

    /**
     * Verify an offline activation JWT. Returns either the parsed payload
     * (signature good, alg=RS256, payload.typ === 'offline', not expired,
     * and — if the blob is fingerprint-bound — fingerprint matches this
     * device) OR an error message describing what went wrong.
     *
     * Shared between `redeemOfflineCode` (first redemption) and bootstrap
     * (re-verify on every relaunch). Idempotent — safe to call repeatedly.
     */
    private async verifyOfflineBlob (token: string): Promise<
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    { ok: true; payload: any } | { ok: false; message: string }
    > {
        if (!token || !token.startsWith('eyJ') || token.split('.').length !== 3) {
            return { ok: false, message: 'Invalid activation code format.' }
        }

        const publicKey = this.getOfflinePublicKey()
        if (!publicKey) {
            return {
                ok: false,
                message:
                    'This build of the app has no offline-verification key baked in. ' +
                    'Use an app build that includes the public key, or ' +
                    'run the app once on a machine that can reach the license server so the key can be seeded.',
            }
        }

        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        let payload: any = null
        try {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const crypto = (window as any).require?.('crypto') ?? require('crypto')
            const [headerB64, payloadB64, sigB64] = token.split('.')

            // Pin alg=RS256 explicitly. createVerify() will reject a mismatched
            // signature anyway, but an attacker-controlled header like
            // `{"alg":"none"}` has historically fooled lax JWT libs. Fail fast
            // and loud on any unexpected header rather than trust the verifier.
            const header = JSON.parse(Buffer.from(headerB64.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'))
            if (header?.alg !== 'RS256' || header?.typ !== 'JWT') {
                return { ok: false, message: 'Activation code has an unsupported signature algorithm.' }
            }

            const input = `${headerB64}.${payloadB64}`
            const signature = Buffer.from(sigB64.replace(/-/g, '+').replace(/_/g, '/'), 'base64')
            if (signature.length === 0) {
                return { ok: false, message: 'Activation code signature is missing.' }
            }
            const verifier = crypto.createVerify('RSA-SHA256')
            verifier.update(input)
            if (!verifier.verify(publicKey, signature)) {
                return { ok: false, message: 'Activation code signature is invalid or tampered.' }
            }
            payload = JSON.parse(Buffer.from(payloadB64.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'))
        } catch (e: any) {
            return { ok: false, message: 'Could not parse activation code: ' + (e?.message || 'unknown error') }
        }

        if (payload.typ !== 'offline') {
            return { ok: false, message: 'Wrong code type — not an offline activation code.' }
        }
        // Audit #1 — clock rollback. We don't trust wall-clock `now`
        // alone: we take the max of (now, persisted HWM, iat claim). An
        // attacker who rolls the OS clock back before an expired code's
        // `exp` can't drag the effective time below the last timestamp
        // we've already observed, so an expired code stays expired.
        const effectiveNowSec = this.effectiveNowSeconds(payload.iat)
        if (payload.exp && payload.exp < effectiveNowSec) {
            return { ok: false, message: `Activation code has expired. Get a new one at ${this.accountSite}, under My Entitlements.` }
        }
        // Also refuse outright if wall-clock now is well behind the
        // persisted HWM — the blob might not be expired yet, but we
        // don't want to issue a new local session under a tampered
        // clock either.
        const nowSec = Math.floor(Date.now() / 1000)
        if (this.clockHwmSeconds
            && nowSec + TlinkLicenseService.CLOCK_ROLLBACK_TOLERANCE_SECONDS < this.clockHwmSeconds) {
            this._clockRollbackDetected = true
            return {
                ok: false,
                message:
                    'System clock appears to have been set back. ' +
                    'Sync this machine\'s clock (System Settings → Date & Time → Set automatically) ' +
                    'and try again.',
            }
        }

        // Device binding is MANDATORY. A blob minted without a
        // device_fingerprint_hash claim used to be treated as "any device" —
        // one admin code then activated an unlimited number of machines by
        // email forwarding alone (audit #12). We now refuse any offline blob
        // that isn't bound to a specific device fingerprint. The server-side
        // mint endpoint should always emit the claim; a missing claim means
        // either the admin bypassed the normal mint flow or the blob was
        // crafted by hand, neither of which should resolve to an active
        // session.
        let fp = ''
        try {
            fp = await this.fingerprint.get()
        } catch (e) {
            // Platform refused to surface machine identity (audit #13).
            // We can't verify binding without it, so refuse the blob with
            // the support code the error carries.
            return { ok: false, message: (e as Error).message || 'Machine identity unavailable.' }
        }
        if (!payload.device_fingerprint_hash) {
            return {
                ok: false,
                message:
                    'This activation code is not made for one computer. Get a new one with this computer\'s ' +
                    `device fingerprint at ${this.accountSite}, under My Entitlements.`,
            }
        }
        if (payload.device_fingerprint_hash !== fp) {
            // Rollover path: accept the pre-stability-pass hash composition
            // too, so an offline code minted against the old fingerprint
            // keeps working after this upgrade. Log a nudge so ops knows
            // the user should ask the admin to re-mint on the new
            // fingerprint before we remove this fallback in a later
            // release.
            const legacyFp = await this.fingerprint.getLegacy()
            if (legacyFp && payload.device_fingerprint_hash === legacyFp) {
                // eslint-disable-next-line no-console
                console.warn(
                    '[license] offline code verifies against legacy fingerprint composition. ' +
                    'Ask the admin to re-mint on the new fingerprint (%s) before the next release.',
                    fp,
                )
                await this.bumpClockHwm(payload.iat)
                return { ok: true, payload }
            }
            return { ok: false, message: 'This activation code is for another computer. Get one with this computer\'s device fingerprint.' }
        }

        // Verified blob → bump HWM to at least `iat`. The blob was
        // server-signed at that time, so we've now observed real time
        // >= iat even if the local clock disagrees.
        await this.bumpClockHwm(payload.iat)
        return { ok: true, payload }
    }

    /**
     * Sentinel value stored in the `refreshToken` slot to mark a bundle
     * as an offline-redeemed session. Bootstrap looks for this to skip
     * the normal token-refresh flow and re-verify the blob locally
     * instead.
     */
    private static readonly OFFLINE_SESSION_SENTINEL = 'offline'

    /**
     * Redeems a signed offline activation code. Verifies the RS256 signature
     * with Node's crypto module (no external JWT lib needed) and promotes the
     * local session to `active` using the claims in the blob.
     *
     * The public key is ideally pre-fetched while the user was online; if we
     * can't fetch it now and we don't have it cached, redemption fails.
     */
    async redeemOfflineCode (code: string): Promise<ActivationResult> {
        if (this.proxy) {return this.proxy.redeemOfflineCode(code)}
        const token = code.trim()
        const verified = await this.verifyOfflineBlob(token)
        if (!verified.ok) {
            return { success: false, message: verified.message }
        }
        await this.applyOfflinePayload(verified.payload, token, true)
        return { success: true, message: 'Activated with offline code.', reasonCode: 'OK' }
    }

    /**
     * Apply a verified offline-blob payload to in-memory state, optionally
     * persisting the bundle. Shared by `redeemOfflineCode` (first redeem)
     * and bootstrap (re-verify on relaunch). On relaunch we don't need to
     * re-write the bundle — it's already stored verbatim.
     */
    private async applyOfflinePayload (
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        payload: any,
        token: string,
        persist: boolean,
    ): Promise<void> {
        const fp = await this.fingerprint.get()
        this.signInChanges += 1
        this.stopTimers()

        // Apply claims — no tokens are issued (this is a local session). We
        // stash a synthetic "device id" and a unique "license id" so the admin
        // panel / logs still show a session. lastServerContactAt stays null so
        // the grace-period UI reflects that we've never talked to the server.
        this.userEmail = payload.email || null
        this.licenseId = String(payload.license_id ?? '')
        this.deviceId = 'offline:' + fp.slice(0, 16)
        Object.assign(this, licenseKind(payload.license_type, payload.billing_type))
        this.startDate = payload.start_date ?? null
        this.endDate = payload.end_date ?? null
        // We deliberately keep accessToken/refreshToken empty in memory after
        // an offline redeem so the heartbeat and refresh code paths short-
        // circuit (they require both). The persisted bundle still carries
        // the JWT in the accessToken slot for bootstrap re-verification —
        // see hydrateOfflineSession.
        this.accessToken = null
        this.refreshToken = null
        // The offline session ends when the blob itself expires.
        this.accessExpiresAt = payload.exp ? payload.exp * 1000 : 0
        this.refreshExpiresAt = 0
        this.lastReasonCode = 'OK'
        this.problem = null
        this.isLocalTrial = false
        this.licenseStatus = 'active'
        this.offlineGrace = true
        this.emit()

        if (!persist) {return}

        // Persist so the session survives restarts (until the blob expires).
        // We stash the blob itself in place of tokens; bootstrap re-verifies
        // it on next launch and re-applies or drops back to sign-in.
        try {
            await this.storage.save({
                accessToken: token,        // store the blob here so we can re-verify on load
                refreshToken: TlinkLicenseService.OFFLINE_SESSION_SENTINEL,
                userEmail: this.userEmail ?? '',
                deviceId: this.deviceId,
                licenseId: this.licenseId,
                licenseType: this.licenseType,
                billingType: this.billingType,
                startDate: this.startDate,
                endDate: this.endDate,
                lastServerContactAt: 0,
            } as any)
        } catch {
            // Non-fatal — the session still works for this launch.
        }
    }

    // ─── Internal server calls ────────────────────────────────────────────

    /**
     * Build the refresh request body. The Tyllink /licenses/validate
     * endpoint that handles activation strictly validates a rich body — server
     * still uses `refresh_token` for identity, but won't dispatch the
     * route until email/product_code/etc. parse cleanly. We have all of
     * those except password (deliberately never persisted), and the
     * refresh_token replaces password as the auth secret.
     */
    /**
     * Slim 4-field body for the cloud /heartbeat endpoint —
     * { device_id, license_id, access_token, refresh_token }. The
     * server uses access_token when valid and falls back to
     * refresh_token to rotate. No fingerprint / email / product
     * code / platform metadata is needed.
     *
     * Synchronous because we don't need the fingerprint here. Kept as
     * a method (not a getter) for symmetry with buildTokenAuthBody and
     * because TypeScript inference is cleaner.
     */
    private buildHeartbeatBody (): Record<string, string> {
        return {
            device_id: this.deviceId ?? '',
            license_id: this.licenseId ?? '',
            access_token: this.accessToken ?? '',
            refresh_token: this.refreshToken ?? '',
        }
    }

    private async buildTokenAuthBody (): Promise<Record<string, any>> {
        const fp = await this.fingerprint.get()
        return {
            email: this.userEmail ?? '',
            refresh_token: this.refreshToken,
            product_code: this.productCode,
            device_fingerprint_hash: fp,
            device_id: this.deviceId ?? '',
            license_id: this.licenseId ?? '',
            platform: this.fingerprint.getPlatform(),
            os_version: this.fingerprint.getOsVersion(),
            app_version: this.config.appVersion,
            mac_address: this.fingerprint.getPrimaryMac(),
        }
    }

    /**
     * Refresh the session. When the server refuses it, another NexTerm window
     * may have signed in since: then the sign-in that window saved is used.
     */
    private async refreshSession (): Promise<LicenseEnvelope | null> {
        const envelope = await this.callRefresh()
        if (envelope && envelope.license_status !== 'VALID' && await this.takeSavedSession()) {
            return this.callRefresh()
        }
        return envelope
    }

    private async loadSavedSession (): Promise<StoredLicenseBundle | null> {
        try {
            return await this.storage.load()
        } catch {
            return null
        }
    }

    /** Switch to the saved session if it isn't the one this window uses. */
    private async takeSavedSession (): Promise<boolean> {
        const saved = await this.loadSavedSession()
        if (!saved || saved.refreshToken === this.refreshToken || saved.refreshToken === TlinkLicenseService.OFFLINE_SESSION_SENTINEL) {return false}
        this.hydrateFromBundle(saved)
        return true
    }

    /** Delete the saved session, unless another window has saved a different one since. */
    private async clearOwnSession (): Promise<void> {
        const saved = await this.loadSavedSession()
        if (saved?.refreshToken !== this.refreshToken) {return}
        try {
            await this.storage.clear()
        } catch (err) {
            // eslint-disable-next-line no-console
            console.warn('[license] saved session not deleted:', (err as Error).message)
        }
    }

    /** Uses the stored refresh_token to obtain a fresh access/refresh pair. */
    private async callRefresh (): Promise<LicenseEnvelope | null> {
        if (!this.refreshToken) {return null}
        try {
            const body = await this.buildTokenAuthBody()
            const res = await this.loggedFetch('licenses/refresh', this.licenseEndpoint('refresh'), {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    // Send the access token as a bearer too — AWS may
                    // authenticate via header AND validate body shape.
                    ...(this.accessToken ? { Authorization: `Bearer ${this.accessToken}` } : {}),
                },
                body: JSON.stringify(body),
            }, TlinkLicenseService.FETCH_TIMEOUT_REFRESH_MS)
            // Defense: non-2xx is NOT a license-revocation signal. Return
            // null and let the caller route through unreachable/grace.
            // ONLY auto-disable when the 422 specifically demands a
            // password (which we never have post-activate) — anything
            // else (missing email / product_code / device_fingerprint
            // hash) we now SEND in the rich body, so a 422 there is a
            // server-config bug rather than a fundamental incompatibility.
            if (!res.ok) {
                const bodyText = await res.text().catch(() => '')
                const demandsPassword = res.status === 422 &&
                    /"loc":\s*\[\s*"body",\s*"password"/i.test(bodyText)
                if (demandsPassword && !this.heartbeatDisabledByServer) {
                    this.heartbeatDisabledByServer = true
                    this.stopHeartbeat()
                    if (this.refreshTimer) {
                        clearTimeout(this.refreshTimer)
                        this.refreshTimer = null
                    }
                    // eslint-disable-next-line no-console
                    console.warn(
                        '%c[license:refresh] disabled — server requires password on every refresh',
                        'color:#f59e0b;font-weight:700',
                        { note: 'Tokens stay valid until you sign out. Re-enter password to get a fresh session.' })
                }
                // eslint-disable-next-line no-console
                console.error('%c[license:refresh] HTTP error — treating as transient (NOT logging out)',
                    'color:#dc2626;font-weight:700',
                    { status: res.status, body: bodyText })
                return null
            }
            const envelope = this.normalizeEnvelope(await res.json())
            // This call sends a token, never a password: "invalid credentials"
            // means the token has expired, not that the license was taken
            // away. (Newer servers say SESSION_EXPIRED themselves.)
            if (envelope.reason_code === 'INVALID_CREDENTIALS' || envelope.reason_code === 'SIGNATURE_INVALID') {
                envelope.reason_code = 'SESSION_EXPIRED'
            }
            return envelope
        } catch {
            return null
        }
    }

    private async callHeartbeat (): Promise<HeartbeatEnvelope | null> {
        // Pre-flight: missing credentials means the user isn't activated yet
        // (or activation got cleared). Surface this clearly so the user can
        // tell "heartbeat isn't running because there's no session" apart
        // from "heartbeat is running but failing".
        if (!this.accessToken || !this.deviceId || !this.licenseId) {
            // eslint-disable-next-line no-console
            console.warn('%c[license:heartbeat] skipped — no active session',
                'color:#f59e0b;font-weight:600',
                {
                    hasAccessToken: !!this.accessToken,
                    hasDeviceId: !!this.deviceId,
                    hasLicenseId: !!this.licenseId,
                    licenseStatus: this.licenseStatus,
                })
            return null
        }
        try {
            const url = this.licenseEndpoint('heartbeat')
            // Cloud /heartbeat expects the slim 4-field body returned by
            // /validate: { device_id, license_id, access_token,
            // refresh_token }. The server uses access_token when it's
            // still valid and falls through to refresh_token otherwise,
            // rotating both in the response. The previous "rich body"
            // shape (email, product_code, fingerprint, platform, app
            // version, MAC) is no longer required — the server is
            // self-sufficient with the IDs + tokens.
            const body: any = this.buildHeartbeatBody()
            // eslint-disable-next-line no-console
            console.info('%c[license:heartbeat] sending',
                'color:#3b82f6;font-weight:600',
                { url, accessExpired: this.isAccessExpired(), inlineRefresh: !!body.refresh_token })
            const res = await this.loggedFetch('licenses/heartbeat', url, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${this.accessToken}`,
                },
                body: JSON.stringify(body),
            }, TlinkLicenseService.FETCH_TIMEOUT_HEARTBEAT_MS)
            // Hard-stop: if the HTTP layer returned non-2xx, do NOT treat
            // the body as a license envelope. A 4xx/5xx means the server
            // rejected our REQUEST shape (or had an internal error) — it's
            // NOT a license-revocation signal. Returning null routes us
            // through the "unreachable" branch which is offline-grace
            // tolerant and won't sign the user out.
            if (!res.ok) {
                const bodyText = await res.text().catch(() => '')
                // Sticky-disable ONLY when the server demands a password —
                // we never persist passwords (security boundary), so a
                // password-required server can't be heartbeated without
                // re-prompting the user. Anything else (missing email /
                // product_code / device_fingerprint_hash) is now
                // populated in buildTokenAuthBody, so a 422 there is a
                // server-config issue we should retry not give up on.
                const demandsPassword = res.status === 422 &&
                    /"loc":\s*\[\s*"body",\s*"password"/i.test(bodyText)
                if (demandsPassword && !this.heartbeatDisabledByServer) {
                    this.heartbeatDisabledByServer = true
                    this.stopHeartbeat()
                    // eslint-disable-next-line no-console
                    console.warn(
                        '%c[license:heartbeat] disabled — server requires password on every check-in',
                        'color:#f59e0b;font-weight:700',
                        {
                            url,
                            note: 'Tokens stay valid until you sign out. Re-enter password to get a fresh session.',
                        })
                }
                // eslint-disable-next-line no-console
                console.error('%c[license:heartbeat] HTTP error — treating as transient (NOT logging out)',
                    'color:#dc2626;font-weight:700',
                    { status: res.status, body: bodyText })
                return null
            }
            const rawJson = await res.json()
            // Cloud /validate response is a full LicenseEnvelope, not the
            // slim HeartbeatEnvelope. normalizeHeartbeat is permissive
            // enough to pull the status + tokens out regardless.
            const envelope = this.normalizeHeartbeat(rawJson)
            // eslint-disable-next-line no-console
            // The response details go through redactValue so:
            //  - default: tokens render as "abcdef…uvwxyz (NNb)"
            //  - with __tlinkLicenseLogFullTokens: tokens render in full
            // We feed the raw envelope (not just booleans) so the log
            // is useful for cross-correlating server-side logs.
            console.info('%c[license:heartbeat] response',
                envelope.status === 'VALID' ? 'color:#16a34a;font-weight:600' : 'color:#dc2626;font-weight:600',
                this.redactValue({
                    status: envelope.status,
                    reason: envelope.reason_code,
                    access_token: envelope.access_token ?? null,
                    refresh_token: envelope.refresh_token ?? null,
                    access_expires_in_sec: envelope.access_expires_in_sec ?? null,
                    refresh_expires_in_sec: envelope.refresh_expires_in_sec ?? null,
                }, 0))
            return envelope
        } catch (e: any) {
            // eslint-disable-next-line no-console
            console.error('%c[license:heartbeat] FAILED',
                'color:#dc2626;font-weight:700',
                {
                    error: e?.message || String(e),
                    name: e?.name,
                    stack: e?.stack,
                })
            return null
        }
    }

    // ─── State helpers ────────────────────────────────────────────────────

    /**
     * Normalize a license-server JSON response into the client's canonical
     * `LicenseEnvelope` shape. Different deployments use slightly different
     * field semantics:
     *
     * The Tyllink server sends `license_type` as TRIAL, INDIVIDUAL or
     * ORGANISATION and no `billing_type`; older ones sent the two fields the
     * client uses, or PAID / TRIAL as `license_type`. See licenseKind.
     *
     * Also coerces `reason_code: null` → 'OK' when status is VALID so the
     * downstream `lastReasonCode` field stays typed.
     */
    private normalizeEnvelope (raw: any): LicenseEnvelope {
        const r = raw && typeof raw === 'object' ? raw : {}
        const { licenseType, billingType } = licenseKind(r.license_type, r.billing_type)

        const status: 'VALID' | 'INVALID' = r.license_status === 'VALID' ? 'VALID' : 'INVALID'
        const reasonCode: ReasonCode = r.reason_code ?? (status === 'VALID' ? 'OK' : 'INVALID_CREDENTIALS')

        return {
            license_status: status,
            reason_code: reasonCode,
            user_email: r.user_email ?? null,
            device_id: r.device_id ?? null,
            license_id: r.license_id ?? null,
            license_type: licenseType,
            billing_type: billingType,
            start_date: r.start_date ?? null,
            end_date: r.end_date ?? null,
            access_token: r.access_token ?? null,
            refresh_token: r.refresh_token ?? null,
            access_expires_in_sec: typeof r.access_expires_in_sec === 'number' ? r.access_expires_in_sec : null,
            refresh_expires_in_sec: typeof r.refresh_expires_in_sec === 'number' ? r.refresh_expires_in_sec : null,
        }
    }

    private normalizeHeartbeat (raw: any): HeartbeatEnvelope {
        const r = raw && typeof raw === 'object' ? raw : {}
        // Tolerant of both shapes:
        //   - new /heartbeat returns `status: VALID`
        //   - legacy /validate-aliased path returned `license_status: VALID`
        // During a server transition both can be in flight; we accept either.
        const statusValue = r.status ?? r.license_status
        return {
            status: statusValue === 'VALID' ? 'VALID' : 'INVALID',
            reason_code: r.reason_code ?? null,
            access_token: r.access_token,
            refresh_token: r.refresh_token,
            access_expires_in_sec: typeof r.access_expires_in_sec === 'number' ? r.access_expires_in_sec : undefined,
            refresh_expires_in_sec: typeof r.refresh_expires_in_sec === 'number' ? r.refresh_expires_in_sec : undefined,
        }
    }

    private applyEnvelope (e: LicenseEnvelope): void {
        // Diagnostic: applyEnvelope is the ONLY place endDate is refreshed
        // from the server. If a user reports "expired early", the console
        // trail of applyEnvelope logs shows exactly what the server sent
        // and when — no more guessing whether the server returned a short
        // date or the client mis-parsed it.
        // eslint-disable-next-line no-console
        console.info('%c[license:applyEnvelope]',
            'color:#2563eb;font-weight:600',
            {
                billingType: e.billing_type,
                startDate: e.start_date,
                endDate: e.end_date,
                reason: e.reason_code,
                status: e.license_status,
                refreshExpiresInSec: e.refresh_expires_in_sec,
                accessExpiresInSec: e.access_expires_in_sec,
                at: new Date().toISOString(),
            })
        this.accessToken = e.access_token
        this.refreshToken = e.refresh_token
        // Prefer the server-provided email; fall back to whatever was already
        // set (e.g. from activate() where the user typed it, or from hydrate).
        if (e.user_email) {this.userEmail = e.user_email}
        this.deviceId = e.device_id
        this.licenseId = e.license_id
        this.licenseType = e.license_type
        this.billingType = e.billing_type
        this.startDate = e.start_date
        this.endDate = e.end_date
        this.accessExpiresAt = e.access_expires_in_sec ? Date.now() + e.access_expires_in_sec * 1000 : 0
        this.refreshExpiresAt = e.refresh_expires_in_sec ? Date.now() + e.refresh_expires_in_sec * 1000 : 0
        this.lastReasonCode = e.reason_code
        this.lastServerContactAt = new Date()
        // Bump the rollback-defense HWM. Fire-and-forget: a keychain
        // persist failure doesn't fail the envelope application.
        void this.noteServerTime(serverTime(e.access_token, e.access_expires_in_sec))
        this.offlineGrace = false
        this.consecutiveHeartbeatFailures = 0
        this.refreshFailures = 0
        this.problem = null
        this.licenseStatus = 'active'
        // A successful envelope (activate / refresh / validate) PROVES the
        // server accepts our credentials right now. Clear any stale
        // sticky-disable from a prior session before we got the body
        // shape right. Without this, a user who was bitten by the old
        // over-eager disable logic would keep seeing "Heartbeat
        // disabled" forever even though everything works now.
        if (this.heartbeatDisabledByServer) {
            // eslint-disable-next-line no-console
            console.info('%c[license:heartbeat] re-enabled — server accepted our credentials',
                'color:#16a34a;font-weight:600')
            this.heartbeatDisabledByServer = false
            this.startHeartbeat()
        }
        this.emit()
    }

    /**
     * Manual escape hatch: clear the sticky heartbeat-disabled flag and
     * restart the timer. Useful from the Settings UI when the user
     * thinks the server has been fixed and wants to retry without
     * re-activating. No-op if the flag wasn't set.
     */
    resetHeartbeatBackoff (): void {
        if (this.proxy) {this.proxy.resetHeartbeatBackoff(); return}
        if (!this.heartbeatDisabledByServer) {return}
        this.heartbeatDisabledByServer = false
        this.heartbeatLastError = null
        this.heartbeatLastStatus = null
        this.startHeartbeat()
        this.emit()
        // eslint-disable-next-line no-console
        console.info('[license:heartbeat] backoff cleared by user')
    }

    private applyHeartbeat (h: HeartbeatEnvelope): void {
        if (h.access_token) {this.accessToken = h.access_token}
        if (h.refresh_token) {this.refreshToken = h.refresh_token}
        if (h.access_expires_in_sec) {this.accessExpiresAt = Date.now() + h.access_expires_in_sec * 1000}
        if (h.refresh_expires_in_sec) {this.refreshExpiresAt = Date.now() + h.refresh_expires_in_sec * 1000}
        this.lastReasonCode = h.reason_code
        this.lastServerContactAt = new Date()
        void this.noteServerTime(serverTime(h.access_token, h.access_expires_in_sec))
        this.offlineGrace = false
        this.consecutiveHeartbeatFailures = 0
        this.emit()
    }

    private hydrateFromBundle (b: StoredLicenseBundle): void {
        this.accessToken = b.accessToken
        this.refreshToken = b.refreshToken
        this.userEmail = b.userEmail
        this.deviceId = b.deviceId
        this.licenseId = b.licenseId
        // Sessions saved before 2.1.41 have no billing type.
        Object.assign(this, licenseKind(b.licenseType, b.billingType))
        this.startDate = b.startDate
        this.endDate = b.endDate
        this.lastServerContactAt = b.lastServerContactAt ? new Date(b.lastServerContactAt) : null
    }

    /** Save the session. False when it wasn't saved; it then works until NexTerm closes. */
    private async persist (): Promise<boolean> {
        if (!this.accessToken || !this.refreshToken || !this.userEmail || !this.deviceId || !this.licenseId) {
            return false
        }
        try {
            await this.storage.save({
                accessToken: this.accessToken,
                refreshToken: this.refreshToken,
                userEmail: this.userEmail,
                deviceId: this.deviceId,
                licenseId: this.licenseId,
                licenseType: this.licenseType,
                billingType: this.billingType,
                startDate: this.startDate,
                endDate: this.endDate,
                lastServerContactAt: this.lastServerContactAt?.getTime() ?? Date.now(),
            })
            return true
        } catch (err) {
            // eslint-disable-next-line no-console
            console.warn('[license] session not saved:', (err as Error).message)
            return false
        }
    }

    private reset (): void {
        this.accessToken = null
        this.refreshToken = null
        this.userEmail = null
        this.deviceId = null
        this.licenseId = null
        this.licenseType = null
        this.billingType = null
        this.startDate = null
        this.endDate = null
        this.accessExpiresAt = 0
        this.refreshExpiresAt = 0
        this.offlineGrace = false
        this.lastServerContactAt = null
        this.isLocalTrial = false
        this.trialStartAt = null
        this.consecutiveHeartbeatFailures = 0
        this.refreshFailures = 0
        this.problem = null
    }

    private isAccessExpired (): boolean {
        if (!this.accessExpiresAt) {return false}
        return Date.now() >= this.accessExpiresAt - this.config.refreshSkewSec * 1000
    }

    private isWithinGrace (lastContactMs: number): boolean {
        const ageHours = (Date.now() - lastContactMs) / (1000 * 60 * 60)
        return ageHours <= this.config.gracePeriodHours
    }

    /**
     * True for a paid (non-trial) user whose subscription `endDate` is
     * still in the future. For these users, `endDate` itself IS the
     * local validity boundary — server unreachability shouldn't kick
     * them out partway through a paid period. The 48h `gracePeriodHours`
     * window only governs how long we suppress the OFFLINE GRACE banner;
     * this method governs whether we hard-block at all.
     *
     * Server-side revocations (SEAT_REVOKED, DEVICE_LIMIT_REACHED, etc.)
     * still take effect the next time the device successfully contacts
     * the server. Until then the cached state stands — the same
     * tradeoff as any offline-tolerant system.
     */
    private isPaidWithinSubscription (): boolean {
        if (this.billingType !== 'PAID') {return false}
        if (this.isLocalTrial) {return false}
        // No end date: the license doesn't expire.
        if (!this.endDate) {return true}
        // endDate is YYYY-MM-DD; compare as midnight UTC. Add a 24h cushion
        // so the user keeps working through the last day of their period.
        const endMs = Date.parse(`${this.endDate}T23:59:59Z`)
        if (!Number.isFinite(endMs)) {return false}
        return Date.now() <= endMs
    }

    /** Whether this license may go on without an answer from the server. */
    private canRunWithoutServer (): boolean {
        return this.isPaidWithinSubscription()
            || !!this.lastServerContactAt && this.isWithinGrace(this.lastServerContactAt.getTime())
    }

    private humanReason (code: ReasonCode): string {
        switch (code) {
            case 'INVALID_CREDENTIALS': return 'Incorrect email or password.'
            case 'PRODUCT_NOT_ENTITLED': return 'This account has no license for this product.'
            case 'LICENSE_EXPIRED': return 'Your license has expired.'
            case 'SEAT_REVOKED': return 'Your seat was revoked. Please contact your admin.'
            case 'DEVICE_LIMIT_REACHED': return 'Maximum devices reached. Deactivate another device first.'
            case 'DEVICE_ALREADY_BOUND': return 'This device is already bound to a different account.'
            case 'APP_VERSION_BLOCKED': return 'This app version is blocked. Please update.'
            case 'TOO_MANY_ATTEMPTS': return 'Too many failed attempts. Try again in a few minutes.'
            case 'SIGNATURE_INVALID': return 'Session is invalid. Please sign in again.'
            case 'SESSION_EXPIRED': return 'Your sign-in has expired. Please sign in again.'
            case 'DEVICE_MISMATCH': return 'Your license is now in use on another computer. Sign in again to use it here.'
            case 'INVALID_REQUEST': return 'Invalid request.'
            default: return 'Activation failed.'
        }
    }

    /**
     * Short label shown on the dock sign-in pill. Callers still render the
     * pill with their own chrome/icon; this just gives them a state-specific
     * string so the UX can distinguish "trial is fine, sign in to upgrade"
     * from "your session is dead, you need to re-auth".
     */
    get dockPillLabel (): string {
        if (this.licenseStatus === 'expired') {return 'License expired'}
        if (this.licenseStatus === 'invalid') {
            if (this.lastReasonCode === 'SEAT_REVOKED') {return 'Seat revoked'}
            if (this.lastReasonCode === 'DEVICE_LIMIT_REACHED') {return 'Device limit reached'}
            if (this.lastReasonCode === 'DEVICE_ALREADY_BOUND') {return 'Device taken'}
            if (this.lastReasonCode === 'PRODUCT_NOT_ENTITLED') {return 'No entitlement'}
            if (this.lastReasonCode === 'APP_VERSION_BLOCKED') {return 'App update required'}
            return 'Session expired'
        }
        return 'Sign in'
    }

    /**
     * Longer descriptive text for the pill's hover tooltip. Always ends in a
     * call-to-action so the user knows what clicking the pill will do.
     */
    get dockPillTooltip (): string {
        if (this.problem) {return this.problem}
        if (this.lastReasonCode && this.lastReasonCode !== 'OK') {
            return this.humanReason(this.lastReasonCode) + ' Click to sign in.'
        }
        if (this.licenseStatus === 'expired') {return 'License expired — sign in to continue.'}
        if (this.licenseStatus === 'invalid') {return 'Your session is no longer valid — sign in again.'}
        if (this.isLocalTrial) {
            return `Trial: ${this.trialLeft} left — sign in to activate.`
        }
        return 'Sign in to activate your license.'
    }

    private snapshot (): LicenseInfo {
        return {
            status: this.licenseStatus,
            userEmail: this.userEmail,
            licenseType: this.licenseType,
            billingType: this.billingType,
            deviceId: this.deviceId,
            licenseId: this.licenseId,
            startDate: this.startDate,
            endDate: this.endDate,
            accessExpiresInSec: this.accessExpiresAt ? Math.max(0, Math.round((this.accessExpiresAt - Date.now()) / 1000)) : 0,
            lastReasonCode: this.lastReasonCode,
            lastServerContactAt: this.lastServerContactAt,
            offlineGrace: this.offlineGrace,
            isLocalTrial: this.isLocalTrial,
            trialDaysRemaining: this.trialDaysRemaining,
            clockRollbackDetected: this._clockRollbackDetected,
            problem: this.problem,
        }
    }

    private emit (): void {
        this.info$.next(this.snapshot())
    }

    // ─── Timers ───────────────────────────────────────────────────────────

    private startHeartbeat (): void {
        this.stopHeartbeat()
        this.heartbeatTimer = setInterval(() => this.heartbeatTick(), this.config.heartbeatIntervalMs)
    }

    private stopHeartbeat (): void {
        if (this.heartbeatTimer) {
            clearInterval(this.heartbeatTimer)
            this.heartbeatTimer = null
        }
    }

    private scheduleRefresh (): void {
        if (this.refreshTimer) {clearTimeout(this.refreshTimer)}
        if (!this.accessExpiresAt) {return}
        // Never at once: this runs right after a refresh.
        const ms = Math.max(60_000, this.accessExpiresAt - Date.now() - this.config.refreshSkewSec * 1000)
        this.refreshTimer = setTimeout(() => this.refreshTick(), ms)
    }

    private refreshFailures = 0

    /** No answer from the server: try again soon. Without a refresh, the sign-in expires. */
    private retryRefreshLater (): void {
        if (this.refreshTimer) {clearTimeout(this.refreshTimer)}
        this.refreshFailures += 1
        this.refreshTimer = setTimeout(() => this.refreshTick(), refreshRetryDelayMs(this.refreshFailures))
    }

    private async refreshTick (): Promise<void> {
        const envelope = await this.refreshSession()
        if (envelope?.license_status === 'VALID') {
            this.applyEnvelope(envelope)
            await this.persist()
            this.scheduleRefresh()
        } else if (envelope) {
            await this.applyRefusal(envelope.reason_code)
        } else if (!this.heartbeatDisabledByServer) {
            this.retryRefreshLater()
        }
    }

    /**
     * The server refused the session. A known revocation reason ends it. Any
     * other (an expired sign-in, a server bug) doesn't, as long as the license
     * may run without the server.
     */
    private async applyRefusal (reason: ReasonCode | null): Promise<void> {
        const revoked = reason !== null && TlinkLicenseService.HEARTBEAT_REVOCATION_CODES.has(reason)
        if (revoked || !this.canRunWithoutServer()) {
            await this.handleInvalid(reason)
            return
        }
        // eslint-disable-next-line no-console
        console.warn('[license] refused without a revocation reason — keeping the session', { reason })
        this.lastReasonCode = reason
        this.emit()
    }

    private async heartbeatTick (): Promise<void> {
        if (this.heartbeatDisabledByServer) {
            // Sticky off after a 422 "missing credentials" response —
            // server doesn't support token-only check-ins. Don't even
            // log on subsequent ticks; the warn at disable-time covered it.
            return
        }
        // Increment count + start timer up front so even an exception in
        // callHeartbeat() leaves the observability state consistent.
        this.heartbeatCount += 1
        const startedAt = Date.now()
        // eslint-disable-next-line no-console
        console.group(`%c[license:heartbeat] tick #${this.heartbeatCount}`,
            'color:#3b82f6;font-weight:600')
        let h: HeartbeatEnvelope | null = null
        try {
            h = await this.callHeartbeat()
        } catch (e: any) {
            this.heartbeatLastError = e?.message || String(e ?? '')
            // eslint-disable-next-line no-console
            console.error('[license:heartbeat] uncaught exception in callHeartbeat', e)
        }
        this.heartbeatLastAt = new Date()
        this.heartbeatLastDurationMs = Date.now() - startedAt
        // Push to the ring buffer for the sparkline. Cap at HISTORY_SIZE
        // so very long sessions don't grow this array unbounded.
        this.heartbeatHistory.push(this.heartbeatLastDurationMs)
        if (this.heartbeatHistory.length > TlinkLicenseService.HEARTBEAT_HISTORY_SIZE) {
            this.heartbeatHistory.shift()
        }
        this.emit()

        if (!h) {
            // Unreachable. Flip to offline-grace ONLY after several consecutive
            // misses — a single transient blip (DNS hiccup, server reboot,
            // VPN dropout) shouldn't alarm a user whose license endDate is
            // months in the future.
            this.heartbeatFailureCount += 1
            this.consecutiveHeartbeatFailures += 1
            this.heartbeatLastStatus = 'unreachable'
            this.heartbeatLastReason = null
            const withinGrace = !!(this.lastServerContactAt && this.isWithinGrace(this.lastServerContactAt.getTime()))
            const noSession = !this.accessToken || !this.deviceId || !this.licenseId
            const overFailureThreshold = this.consecutiveHeartbeatFailures >= TlinkLicenseService.OFFLINE_GRACE_TRIGGER_FAILURES
            // eslint-disable-next-line no-console
            console.warn(`%c[license:heartbeat] tick #${this.heartbeatCount} → UNREACHABLE`,
                'color:#f59e0b;font-weight:700',
                {
                    durationMs: this.heartbeatLastDurationMs,
                    error: this.heartbeatLastError,
                    // When duration is ~1ms with no error, the call short-
                    // circuited before HTTP. Surface why explicitly.
                    diagnostic: noSession
                        ? 'no-session (sign in first; heartbeat needs an active access_token + device_id + license_id)'
                        : (this.heartbeatLastError ? 'fetch threw (network / DNS / CORS)' : 'request returned non-OK or invalid JSON'),
                    lastServerContactAt: this.lastServerContactAt?.toISOString() ?? null,
                    gracePeriodHours: this.config.gracePeriodHours,
                    withinGrace,
                    consecutiveFailures: this.consecutiveHeartbeatFailures,
                    failureThreshold: TlinkLicenseService.OFFLINE_GRACE_TRIGGER_FAILURES,
                    overFailureThreshold,
                    serverUrl: this.serverUrl,
                    heartbeatUrl: this.licenseEndpoint('heartbeat'),
                })
            const paidWithinSubscription = this.isPaidWithinSubscription()
            if ((withinGrace || paidWithinSubscription) && overFailureThreshold) {
                // Sustained unreachability AND we have a reason to keep
                // trusting the cached state (either the 48h network grace
                // is intact, OR this is a paid user still within their
                // subscription endDate). Flip the offline-grace banner so
                // the UI communicates "we haven't reached the server in a
                // while" without kicking the user out.
                //
                // Below the failure threshold we stay silent: a single
                // network blip shouldn't trigger an alarm.
                if (!this.offlineGrace) {
                    this.offlineGrace = true
                    this.emit()
                }
            } else if (!withinGrace && !paidWithinSubscription && this.lastServerContactAt) {
                // Beyond 48h grace AND not protected by a paid endDate
                // → hard-block. (Trial users hit this; paid users within
                // their subscription period stay on the offlineGrace
                // path above and never get here.)
                // eslint-disable-next-line no-console
                console.error('[license:heartbeat] beyond grace window — clearing session')
                await this.handleInvalid(null)
            }
            // eslint-disable-next-line no-console
            console.groupEnd()
            return
        }
        if (h.status === 'VALID') {
            this.heartbeatSuccessCount += 1
            this.heartbeatLastStatus = 'ok'
            this.heartbeatLastReason = h.reason_code ?? null
            this.heartbeatLastError = null
            // eslint-disable-next-line no-console
            console.info(`%c[license:heartbeat] tick #${this.heartbeatCount} → OK`,
                'color:#16a34a;font-weight:700',
                {
                    durationMs: this.heartbeatLastDurationMs,
                    reason: h.reason_code,
                    rotatedAccessToken: !!h.access_token,
                    rotatedRefreshToken: !!h.refresh_token,
                })
            this.applyHeartbeat(h)
            await this.persist()
        } else {
            this.heartbeatFailureCount += 1
            this.heartbeatLastStatus = 'invalid'
            this.heartbeatLastReason = h.reason_code ?? null
            // Only ACTUALLY log the user out for license-revocation reason
            // codes. Anything else (server returned INVALID with no reason,
            // or with a code that means "your request was malformed" rather
            // than "your license is dead") is treated as transient. Loud
            // log either way so a real revocation is still obvious.
            const reason = h.reason_code ?? null
            // eslint-disable-next-line no-console
            console.error(`%c[license:heartbeat] tick #${this.heartbeatCount} → INVALID`,
                'color:#dc2626;font-weight:700',
                { durationMs: this.heartbeatLastDurationMs, reason })
            if (await this.takeSavedSession()) {
                await this.refreshTick()
            } else {
                await this.applyRefusal(reason)
            }
        }
        // eslint-disable-next-line no-console
        console.groupEnd()
    }

    // ─── Heartbeat observability (read-only getters for the Settings UI) ──

    /** Configured heartbeat interval in ms. Read from merged config. */
    get heartbeatIntervalMs (): number {
        if (this.proxy) {return this.proxy.heartbeatIntervalMs}
        return this.config.heartbeatIntervalMs
    }

    /** Total heartbeat attempts made this process run. Resets on app restart. */
    get heartbeatAttemptCount (): number {
        if (this.proxy) {return this.proxy.heartbeatAttemptCount}
        return this.heartbeatCount
    }

    get heartbeatSuccesses (): number {
        if (this.proxy) {return this.proxy.heartbeatSuccesses}
        return this.heartbeatSuccessCount
    }

    get heartbeatFailures (): number {
        if (this.proxy) {return this.proxy.heartbeatFailures}
        return this.heartbeatFailureCount
    }

    /** Wall-clock of the most recent heartbeat attempt, or null if none yet. */
    get heartbeatLastRunAt (): Date | null {
        if (this.proxy) {return this.proxy.heartbeatLastRunAt}
        return this.heartbeatLastAt
    }

    get heartbeatLastResult (): { status: 'ok' | 'unreachable' | 'invalid' | null; reason: ReasonCode | null; durationMs: number | null; error: string | null } {
        if (this.proxy) {return this.proxy.heartbeatLastResult}
        return {
            status: this.heartbeatLastStatus,
            reason: this.heartbeatLastReason,
            durationMs: this.heartbeatLastDurationMs,
            error: this.heartbeatLastError,
        }
    }

    /**
     * Manually fire a heartbeat right now. Useful from the Settings UI to
     * verify reachability without waiting up to `heartbeatIntervalMs` (4h
     * by default). Caller can `await` to know when the result is in.
     * Doesn't disturb the periodic timer.
     */
    async triggerHeartbeat (): Promise<void> {
        if (this.proxy) {return this.proxy.triggerHeartbeat()}
        await this.heartbeatTick()
    }

    /**
     * Recent heartbeat round-trip durations in ms (oldest → newest, up
     * to HEARTBEAT_HISTORY_SIZE samples). Used by the Settings UI to
     * render a tiny sparkline that visualises latency trend over time.
     */
    get heartbeatRecentDurations (): number[] {
        if (this.proxy) {return this.proxy.heartbeatRecentDurations}
        return [...this.heartbeatHistory]
    }

    /**
     * Configured trial duration in days. Settings UI multiplies this
     * by `trialDaysRemaining` to render a progress bar. Exposed as a
     * getter (rather than letting the UI peek at `config`) so the
     * config field stays private.
     */
    get trialDurationDays (): number {
        if (this.proxy) {return this.proxy.trialDurationDays}
        return this.config.trialDurationDays
    }

    /**
     * True after the server returned 422 "missing credentials" once —
     * meaning periodic heartbeat / refresh aren't supported on this
     * deployment. The Settings UI can use this to show a "disabled"
     * badge instead of letting the user wonder why "Run now" does
     * nothing on subsequent clicks.
     */
    get heartbeatDisabled (): boolean {
        if (this.proxy) {return this.proxy.heartbeatDisabled}
        return this.heartbeatDisabledByServer
    }

    /**
     * Public mirror of `isPaidWithinSubscription()` — UIs use this to
     * paint a calmer message when offlineGrace is active for a paid
     * user inside their subscription period. The internal helper
     * stays private; this getter re-exposes it through the proxy.
     */
    get paidAndWithinSubscription (): boolean {
        if (this.proxy) {return this.proxy.paidAndWithinSubscription}
        return this.isPaidWithinSubscription()
    }

    // Guards against concurrent invalidation: heartbeat + refresh + self-service
    // endpoints can all trip a 401 in the same few-millisecond window. Only the
    // first caller runs the async clear; subsequent callers short-circuit.
    private handlingInvalid: Promise<void> | null = null

    private async handleInvalid (reason: ReasonCode | null): Promise<void> {
        if (this.handlingInvalid) {return this.handlingInvalid}
        // Loud, self-diagnosing log at the exact moment we tear down the
        // session. The user's most-common report is "it expired early" —
        // this dump lets us confirm which path fired and with which reason
        // by just asking for the DevTools console.
        // eslint-disable-next-line no-console
        console.warn('%c[license:handleInvalid] tearing down session',
            'color:#dc2626;font-weight:700;font-size:12px',
            {
                reason,
                billingType: this.billingType,
                endDate: this.endDate,
                isLocalTrial: this.isLocalTrial,
                paidWithinSubscription: this.isPaidWithinSubscription(),
                lastReasonCode: this.lastReasonCode,
                at: new Date().toISOString(),
            })
        this.handlingInvalid = (async () => {
            try {
                this.stopTimers()
                await this.clearOwnSession()
                this.reset()
                this.licenseStatus = reason === 'LICENSE_EXPIRED' ? 'expired' : 'invalid'
                this.lastReasonCode = reason
                this.emit()
            } finally {
                this.handlingInvalid = null
            }
        })()
        return this.handlingInvalid
    }

    private stopTimers (): void {
        this.stopHeartbeat()
        if (this.refreshTimer) {
            clearTimeout(this.refreshTimer)
            this.refreshTimer = null
        }
    }
}
