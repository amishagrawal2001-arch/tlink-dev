import { Injector, OnDestroy } from '@angular/core';
import { ConfigService, HostAppService, NotificationsService, ProfilesService, VaultService } from 'tlink-core';
import { SSHProfile } from '../api';
import { PasswordStorageService } from '../services/passwordStorage.service';
interface SavedCredentialEntry {
    profile: SSHProfile;
    name: string;
    hasSavedPassword: boolean;
}
interface DuplicateGroup {
    key: string;
    profiles: SSHProfile[];
}
/** @hidden */
export declare class SSHSettingsTabComponent implements OnDestroy {
    config: ConfigService;
    hostApp: HostAppService;
    private injector;
    private notifications;
    private profilesService;
    private passwordStorage;
    private vault;
    Platform: any;
    defaultX11Display: string;
    reimporting: boolean;
    lastImportInfo: {
        count: number;
        time: string;
    } | null;
    savedCredentials: SavedCredentialEntry[];
    loadingCredentials: boolean;
    storageBackend: string;
    migrating: boolean;
    migrationResult: string | null;
    duplicateGroups: DuplicateGroup[];
    scanningDuplicates: boolean;
    true: any;
    private importers;
    private autoImportTimer;
    constructor(config: ConfigService, hostApp: HostAppService, injector: Injector, notifications: NotificationsService, profilesService: ProfilesService, passwordStorage: PasswordStorageService, vault: VaultService);
    ngOnDestroy(): void;
    private setupAutoImport;
    onAutoImportChanged(): void;
    private clearAutoImport;
    private silentReimport;
    reimportSSHConfig(): Promise<void>;
    private updateStorageBackend;
    loadSavedCredentials(): Promise<void>;
    forgetCredential(entry: SavedCredentialEntry): Promise<void>;
    get vaultEnabled(): boolean;
    migrateToVault(): Promise<void>;
    scanForDuplicates(): Promise<void>;
    removeDuplicate(group: DuplicateGroup, profile: SSHProfile): Promise<void>;
}
export {};
