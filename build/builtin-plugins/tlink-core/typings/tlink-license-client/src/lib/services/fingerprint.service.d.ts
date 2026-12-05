/**
 * Produces a stable per-machine hash that the license server treats as
 * `device_fingerprint_hash`. We combine whatever cross-platform identifiers
 * we can read without adding runtime deps:
 *   - platform-specific machine UUID (ioreg / /etc/machine-id / registry)
 *   - primary non-loopback MAC address
 *   - os.hostname(), platform, arch
 *
 * SHA256'd so the raw identifiers never leave the machine. Cached in memory
 * after the first compute — it doesn't change for the life of the process.
 */
export declare class FingerprintService {
    private cached;
    get(): Promise<string>;
    private tryRequire;
    private readMachineUuid;
    private primaryMac;
    private browserFallback;
    /** Also surface a few metadata fields the server records on activation. */
    getPlatform(): 'macos' | 'windows' | 'linux' | 'unknown';
    getOsVersion(): string;
    getPrimaryMac(): string;
}
