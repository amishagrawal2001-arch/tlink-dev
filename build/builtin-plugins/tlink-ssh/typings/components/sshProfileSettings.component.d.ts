import { Injector } from '@angular/core';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { FileProvidersService, HostAppService, PartialProfile, ProfilesService, NotificationsService } from 'tlink-core';
import { LoginScriptsSettingsComponent } from 'tlink-terminal';
import { PasswordStorageService } from '../services/passwordStorage.service';
import { ForwardedPortConfig, SSHProfile } from '../api';
/** @hidden */
export declare class SSHProfileSettingsComponent {
    hostApp: HostAppService;
    private profilesService;
    private passwordStorage;
    private ngbModal;
    private fileProviders;
    private notifications;
    private injector;
    Platform: any;
    profile: SSHProfile;
    hasSavedPassword: boolean;
    testingConnection: boolean;
    testResult: {
        success: boolean;
        message: string;
    } | null;
    availableGroups: {
        id: string;
        name: string;
    }[];
    authMethodLabels: Record<string, string>;
    tabColors: ({
        name: string;
        value: null;
    } | {
        name: string;
        value: string;
    })[];
    private originalUsername;
    connectionMode: 'direct' | 'proxyCommand' | 'jumpHost' | 'socksProxy' | 'httpProxy';
    supportedAlgorithms: {
        kex: string[];
        serverHostKey: string[];
        cipher: string[];
        hmac: string[];
        compression: string[];
    };
    algorithms: Record<string, Record<string, boolean>>;
    jumpHosts: PartialProfile<SSHProfile>[];
    loginScriptsSettings: LoginScriptsSettingsComponent | null;
    constructor(hostApp: HostAppService, profilesService: ProfilesService, passwordStorage: PasswordStorageService, ngbModal: NgbModal, fileProviders: FileProvidersService, notifications: NotificationsService, injector: Injector);
    ngOnInit(): Promise<void>;
    getJumpHostLabel(p: PartialProfile<SSHProfile>): any;
    setPassword(): Promise<void>;
    clearSavedPassword(): void;
    testConnection(): Promise<void>;
    moveAuthMethod(index: number, direction: number): void;
    addPrivateKey(): Promise<void>;
    removePrivateKey(path: string): void;
    save(): void;
    private migrateSavedPasswordOnUsernameChange;
    onForwardAdded(fw: ForwardedPortConfig): void;
    onForwardRemoved(fw: ForwardedPortConfig): void;
    getConnectionDropdownTitle(): string;
}
