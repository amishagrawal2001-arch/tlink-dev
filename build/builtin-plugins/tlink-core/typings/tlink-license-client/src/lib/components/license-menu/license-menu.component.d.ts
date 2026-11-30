import { EventEmitter, OnDestroy, OnInit, ElementRef } from '@angular/core';
import { TlinkLicenseService } from '../../tlink-license.service';
import { LicenseInfo } from '../../models/license.models';
export declare class LicenseMenuComponent implements OnInit, OnDestroy {
    private licenseService;
    private elRef;
    showInfo: EventEmitter<void>;
    showActivation: EventEmitter<void>;
    showDeactivation: EventEmitter<void>;
    showServerSettings: EventEmitter<void>;
    buyLicense: EventEmitter<void>;
    open: boolean;
    info: LicenseInfo | null;
    badgeLabel: string;
    badgeClass: string;
    private _sub?;
    constructor(licenseService: TlinkLicenseService, elRef: ElementRef);
    ngOnInit(): void;
    ngOnDestroy(): void;
    onDocumentClick(event: MouseEvent): void;
    toggleMenu(): void;
    onAction(action: string): void;
    private _updateBadge;
}
