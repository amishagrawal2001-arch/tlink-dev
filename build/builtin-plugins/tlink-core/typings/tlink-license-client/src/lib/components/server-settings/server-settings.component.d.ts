import { EventEmitter } from '@angular/core';
import { TlinkLicenseService } from '../../tlink-license.service';
export declare class ServerSettingsComponent {
    private licenseService;
    visible: boolean;
    saved: EventEmitter<string>;
    closed: EventEmitter<void>;
    serverUrlInput: string;
    testing: boolean;
    testMessage: string;
    testOk: boolean;
    constructor(licenseService: TlinkLicenseService);
    testConnection(): Promise<void>;
    save(): void;
    close(): void;
    onOverlayClick(event: MouseEvent): void;
}
