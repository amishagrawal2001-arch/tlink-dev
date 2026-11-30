import { OnInit } from '@angular/core';
import { ProfileSettingsComponent, NotificationsService, HostAppService, Platform, PlatformService } from 'tlink-core';
import { RDPProfile } from '../api';
import { RDPService } from '../services/rdp.service';
import { RDPPasswordStorageService } from '../services/passwordStorage.service';
/** @hidden */
export declare class RDPProfileSettingsComponent implements ProfileSettingsComponent<RDPProfile>, OnInit {
    private rdpService;
    private passwordStorage;
    private notifications;
    private hostApp;
    private platform;
    profile: RDPProfile;
    showPassword: boolean;
    testing: boolean;
    testResult: {
        success: boolean;
        error?: string;
        latencyMs?: number;
    } | null;
    sessionLogEnabled: boolean;
    sessionLogInputEvents: boolean;
    rdpHandlerInstalled: boolean;
    xquartzInstalled: boolean;
    currentPlatform: Platform;
    constructor(rdpService: RDPService, passwordStorage: RDPPasswordStorageService, notifications: NotificationsService, hostApp: HostAppService, platform: PlatformService);
    ngOnInit(): void;
    installXQuartz(): void;
    installRDPClient(): void;
    testConnection(): Promise<void>;
    saveToKeychain(): Promise<void>;
    clearFromKeychain(): Promise<void>;
    exportProfile(): void;
    importProfile(): void;
    onSessionLogToggle(enabled: boolean): void;
    onSessionLogInputToggle(enabled: boolean): void;
}
