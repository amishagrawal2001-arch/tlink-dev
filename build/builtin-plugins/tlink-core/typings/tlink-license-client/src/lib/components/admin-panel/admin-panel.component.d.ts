import { EventEmitter, OnDestroy, OnInit } from '@angular/core';
import { TlinkLicenseService } from '../../tlink-license.service';
import { LicenseInfo } from '../../models/license.models';
import { FingerprintService } from '../../services/fingerprint.service';
export declare class AdminPanelComponent implements OnInit, OnDestroy {
    licenseService: TlinkLicenseService;
    private fingerprint;
    visible: boolean;
    closed: EventEmitter<void>;
    info: LicenseInfo | null;
    fingerprintShort: string;
    private sub?;
    constructor(licenseService: TlinkLicenseService, fingerprint: FingerprintService);
    ngOnInit(): Promise<void>;
    ngOnDestroy(): void;
    deactivate(): Promise<void>;
    close(): void;
    onOverlayClick(event: MouseEvent): void;
}
