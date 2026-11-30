import { EventEmitter } from '@angular/core';
import { TlinkLicenseService } from '../../tlink-license.service';
import { TlinkLicenseConfig } from '../../tlink-license.config';
export declare class ActivationDialogComponent {
    licenseService: TlinkLicenseService;
    visible: boolean;
    blocking: boolean;
    activated: EventEmitter<void>;
    closed: EventEmitter<void>;
    email: string;
    password: string;
    message: string;
    success: boolean;
    activating: boolean;
    purchaseUrl: string;
    offlineMode: boolean;
    offlineCode: string;
    constructor(licenseService: TlinkLicenseService, config?: TlinkLicenseConfig);
    activate(): Promise<void>;
    redeem(): Promise<void>;
    close(): void;
    onOverlayClick(event: MouseEvent): void;
}
