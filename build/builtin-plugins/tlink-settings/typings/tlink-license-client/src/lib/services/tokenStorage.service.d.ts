export declare const VAULT_SECRET_TYPE_LICENSE = "tlink:license-tokens";
export declare const LICENSE_KEYTAR_SERVICE = "tlink-license-client";
export declare const LICENSE_KEYTAR_ACCOUNT = "tokens";
/** Separate account key for local trial state (independent of token bundle). */
export declare const LICENSE_TRIAL_ACCOUNT = "trial-start";
export interface StoredLicenseBundle {
    accessToken: string;
    refreshToken: string;
    userEmail: string;
    deviceId: string;
    licenseId: string;
    licenseType: string | null;
    billingType: string | null;
    startDate: string | null;
    endDate: string | null;
    /** ms since epoch of the last successful server contact. Used for grace. */
    lastServerContactAt: number;
}
/**
 * Persists access + refresh tokens (and last-known entitlement state) in the
 * OS keychain. Uses `tlink-core`'s VaultService when enabled, otherwise falls
 * back to `keytar`. Values are serialized as JSON under a single account.
 *
 * Vault/keytar imports are resolved lazily so this module stays usable in
 * non-Electron contexts (e.g. unit tests without native bindings compiled).
 */
export declare class LicenseTokenStorageService {
    private vault;
    private keytar;
    constructor();
    /** Inject VaultService externally once Angular has constructed it (optional). */
    setVault(vault: any): void;
    save(bundle: StoredLicenseBundle): Promise<void>;
    load(): Promise<StoredLicenseBundle | null>;
    clear(): Promise<void>;
    saveTrialStart(startMs: number): Promise<void>;
    loadTrialStart(): Promise<number | null>;
    clearTrial(): Promise<void>;
}
