import { HostAppService } from 'tlink-core';
import { RDPProfile } from '../api';
export declare class RDPService {
    private hostApp;
    private exec;
    constructor(hostApp: HostAppService);
    /**
     * Best-effort check/start XQuartz and return a DISPLAY value (macOS only)
     */
    private ensureXQuartzDisplay;
    /**
     * Get the path to bundled xfreerdp executable
     * Returns null if not found
     */
    private getBundledXFreeRDPPath;
    /**
     * Get the path to xfreerdp executable
     * Checks bundled version first, then system-installed
     * Returns null if not found
     */
    getFreeRDPPath(): Promise<string | null>;
    /**
     * Execute a command with custom environment variables (fallback if platform doesn't support it)
     * For GUI applications like xfreerdp, we use spawn with detached:true so it runs independently
     */
    /**
     * Test TCP connectivity to an RDP host.
     */
    testConnection(host: string, port: number, timeoutMs?: number): Promise<{
        success: boolean;
        error?: string;
        latencyMs?: number;
    }>;
    private execWithEnv;
    /**
     * Build the xfreerdp argument list for a given profile.
     * If securityOverride is provided, it replaces the profile's security settings.
     */
    private buildFreeRDPArgs;
    /**
     * Build environment variables for xfreerdp launch
     */
    private buildFreeRDPEnv;
    /**
     * Generate a .rdp file and open it with the system's default RDP handler.
     * On macOS this uses Microsoft Remote Desktop or any other registered handler.
     * Falls back to this method when FreeRDP is unavailable or fails.
     */
    /**
     * Check if a system RDP handler is available (e.g. Microsoft Remote Desktop on macOS)
     */
    hasSystemRDPHandler(): Promise<boolean>;
    launchRDPFile(profile: RDPProfile, password?: string): Promise<void>;
    /**
     * Launch FreeRDP (xfreerdp) as external executable.
     * If auto-negotiation fails with CONNECT_CANCELLED or AUTHENTICATION_FAILED,
     * retries with /sec:tls then /sec:rdp before giving up.
     */
    launchFreeRDP(profile: RDPProfile, parentWindow?: string | null, password?: string): Promise<void>;
}
