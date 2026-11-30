import { OnDestroy } from '@angular/core';
import { Observable } from 'rxjs';
import { TlinkLicenseConfig } from './tlink-license.config';
import { LicenseStatus, LicenseType, BillingType, LicenseInfo, ActivationResult, ServerTestResult, ReasonCode } from './models/license.models';
import { FingerprintService } from './services/fingerprint.service';
import { LicenseTokenStorageService } from './services/tokenStorage.service';
export declare class TlinkLicenseService implements OnDestroy {
    private fingerprint;
    private storage;
    licenseStatus: LicenseStatus;
    userEmail: string | null;
    licenseType: LicenseType | null;
    billingType: BillingType | null;
    deviceId: string | null;
    licenseId: string | null;
    startDate: string | null;
    endDate: string | null;
    accessExpiresAt: number;
    refreshExpiresAt: number;
    lastReasonCode: ReasonCode | null;
    lastServerContactAt: Date | null;
    offlineGrace: boolean;
    /** ms epoch when a local trial started (null if not on trial). */
    trialStartAt: number | null;
    /** True while running on the local trial (no server session). */
    isLocalTrial: boolean;
    /** Reactive license state stream. */
    private readonly info$;
    readonly licenseInfo$: Observable<LicenseInfo>;
    private readonly config;
    private accessToken;
    private refreshToken;
    private heartbeatTimer;
    private refreshTimer;
    /**
     * When each plugin webpack-bundles its own copy of this file (tlink-core
     * and tlink-settings both import via relative path), Angular's DI creates
     * separate class identities and therefore separate singletons. The first
     * instance to boot registers itself on globalThis; subsequent instances
     * mirror state from it and forward mutating calls. Eliminates the "two
     * instances" bug without restructuring package boundaries.
     */
    private proxy;
    constructor(config: TlinkLicenseConfig | null, fingerprint: FingerprintService, storage: LicenseTokenStorageService);
    ngOnDestroy(): void;
    private static readonly SENSITIVE_KEYS;
    private isSensitiveKey;
    private redactBody;
    /**
     * Recursively clones `value`, replacing any property whose key is
     * sensitive with a stub. Depth-capped (8 levels) so a pathological
     * payload can't spin us. Arrays and primitives pass through unchanged
     * except for element-level recursion.
     */
    private redactValue;
    private redactHeaders;
    private loggedFetch;
    get serverUrl(): string;
    set serverUrl(url: string);
    /**
     * Called once on app start. Tries to restore a valid session from keychain;
     * falls back to `unauthenticated` if none exists. The host app should then
     * show the activation dialog and call `activateLicense()` if needed.
     *
     * Returns the resolved LicenseStatus so the caller can hard-block.
     */
    bootstrap(): Promise<LicenseStatus>;
    /**
     * Decides what to do when there's no server-issued license. Either starts
     * a fresh 30-day trial, continues an in-progress one, or (if the trial
     * already expired on a previous launch) blocks with status = expired.
     */
    private resolveTrial;
    /**
     * Whole days left in the local trial, or 0 if not on trial / expired.
     * Floor (not ceil) so "1d left" never over-promises: if only 40 minutes
     * remain, we show 0 and let the UI nudge with "less than a day".
     */
    get trialDaysRemaining(): number;
    /**
     * Hours left in the trial — for the "< 1 day" edge case where the day
     * counter has already hit 0 but we haven't actually expired yet. Callers
     * should show this when `trialDaysRemaining === 0` and the trial is still
     * technically running, so users get a last-chance warning instead of an
     * abrupt flip.
     */
    get trialHoursRemaining(): number;
    /**
     * Public accessor for this machine's fingerprint hash. Used by the Settings
     * UI to show users a copy-able value they can send to their admin so an
     * offline activation code can be minted *bound to this specific device*.
     * Returns null until the first compute completes; UI should handle that
     * by falling back to "—" until it resolves.
     */
    getDeviceFingerprint(): Promise<string>;
    activateLicense(email: string, password: string): Promise<ActivationResult>;
    /**
     * User-triggered refresh from the License management UI. Hits
     * `/api/licenses/refresh` right now (instead of waiting for the ~13-minute
     * preemptive timer), re-applies the envelope, re-schedules the next
     * refresh, and reports the outcome for the caller to toast.
     */
    /**
     * Self-service: lists the signed-in user's own devices (all products).
     * Uses the license access token — not the admin token — so a regular
     * end-user can see their own seats without admin help.
     * On 401 we try one inline refresh; if still 401, the session is truly
     * dead and we drop to unauthenticated so the user is prompted to re-sign-in.
     */
    listMyDevices(): Promise<any[]>;
    /**
     * Self-service: deactivate one of the user's own devices.
     * Returns true on success. Not reversible. Same 401-then-refresh-then-drop
     * behaviour as listMyDevices().
     */
    deactivateMyDevice(activationId: string): Promise<boolean>;
    /**
     * Wraps loggedFetch with "one retry after token refresh" semantics for
     * access-token-only endpoints. If the call returns 401 we attempt a
     * refresh; if the refresh succeeds we retry once with the new token. If
     * it still fails, we treat the session as dead and call handleInvalid()
     * so the UI bounces back to sign-in. Network errors return null.
     */
    private authedFetch;
    refreshLicense(): Promise<ActivationResult>;
    deactivateLicense(skipServerCall?: boolean): Promise<void>;
    /** True when the app should refuse to operate (hard-block). */
    get shouldBlockApp(): boolean;
    /** True when a trial banner should be shown. */
    get showTrialBanner(): boolean;
    /**
     * Feature gate. TRIAL and TEAM always allow. PAID + INDIVIDUAL only allows
     * features not listed in `teamOnlyFeatures`.
     */
    isFeatureAvailable(feature: string): boolean;
    testServerConnection(url?: string): Promise<ServerTestResult>;
    getLicenseInfo(): LicenseInfo;
    private static readonly OFFLINE_KEY_STORAGE;
    /**
     * Returns the RSA public key used to verify offline activation blobs.
     *
     * Offline activation is for users who CAN'T reach the license server, so
     * the key can't come from the server at redeem time. Priority:
     *   1. `config.offlinePublicKey` — baked in at build time (production).
     *   2. localStorage seed — in dev, we allow a one-time fetch so devs don't
     *      need to paste the PEM into config. Never relied on in prod.
     */
    private getOfflinePublicKey;
    /**
     * Dev-convenience: if the config didn't bake in a public key, try to
     * fetch it from the license server while we have network. This only runs
     * once per install (cached in localStorage). In production deployments
     * the key should be pinned via `config.offlinePublicKey`.
     */
    private seedOfflinePublicKeyFromServer;
    /**
     * Redeems a signed offline activation code. Verifies the RS256 signature
     * with Node's crypto module (no external JWT lib needed) and promotes the
     * local session to `active` using the claims in the blob.
     *
     * The public key is ideally pre-fetched while the user was online; if we
     * can't fetch it now and we don't have it cached, redemption fails.
     */
    redeemOfflineCode(code: string): Promise<ActivationResult>;
    /** Uses the stored refresh_token to obtain a fresh access/refresh pair. */
    private callRefresh;
    private callHeartbeat;
    private applyEnvelope;
    private applyHeartbeat;
    private hydrateFromBundle;
    private persist;
    private reset;
    private isAccessExpired;
    private isWithinGrace;
    private humanReason;
    /**
     * Short label shown on the dock sign-in pill. Callers still render the
     * pill with their own chrome/icon; this just gives them a state-specific
     * string so the UX can distinguish "trial is fine, sign in to upgrade"
     * from "your session is dead, you need to re-auth".
     */
    get dockPillLabel(): string;
    /**
     * Longer descriptive text for the pill's hover tooltip. Always ends in a
     * call-to-action so the user knows what clicking the pill will do.
     */
    get dockPillTooltip(): string;
    private snapshot;
    private emit;
    private startHeartbeat;
    private stopHeartbeat;
    private scheduleRefresh;
    private refreshTick;
    private heartbeatTick;
    private handlingInvalid;
    private handleInvalid;
    private stopTimers;
}
