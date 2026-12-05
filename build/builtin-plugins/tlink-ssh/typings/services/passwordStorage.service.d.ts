import { VaultService, LogService, ConfigService } from 'tlink-core';
import { SSHProfile } from '../api';
export declare const VAULT_SECRET_TYPE_PASSWORD = "ssh:password";
export declare const VAULT_SECRET_TYPE_PASSPHRASE = "ssh:key-passphrase";
type SavedPasswordRecord = {
    password: string;
    username?: string;
};
export declare class PasswordStorageService {
    private vault;
    private configService;
    private logger;
    constructor(vault: VaultService, configService: ConfigService, log: LogService);
    /**
     * Helper for keytar operations used only by migrateAllToVault().
     * Not used for normal password save/load flows.
     */
    private tryKeytarRead;
    private tryKeytarWrite;
    savePassword(profile: SSHProfile, password: string, username?: string): Promise<void>;
    /**
     * Persist password directly into the config store's profile entry and flush to disk.
     * This is the primary persistence mechanism that survives app restarts regardless
     * of keytar/vault availability.
     */
    private persistPasswordToConfig;
    deletePassword(profile: SSHProfile, username?: string): Promise<void>;
    loadPassword(profile: SSHProfile, username?: string): Promise<string | null>;
    loadAnyPassword(profile: SSHProfile): Promise<SavedPasswordRecord | null>;
    savePrivateKeyPassword(id: string, password: string): Promise<void>;
    deletePrivateKeyPassword(id: string): Promise<void>;
    loadPrivateKeyPassword(id: string): Promise<string | null>;
    migrateAllToVault(): Promise<number>;
    private getAllKeytarServiceNames;
    private parseKeytarServiceToVaultKey;
    private getVaultKeysForConnection;
    private getVaultKeyForPrivateKey;
    private normalizeAccount;
    private normalizeHost;
    private normalizePort;
    private getHostCandidates;
    private getUserCandidates;
    private getPortCandidates;
}
export {};
