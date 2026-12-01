import { EventEmitter, OnDestroy, OnInit } from '@angular/core';
import { TlinkLicenseService } from '../../tlink-license.service';
import { LicenseInfo } from '../../models/license.models';
export declare class TrialBannerComponent implements OnInit, OnDestroy {
    private licenseService;
    upgrade: EventEmitter<void>;
    info: LicenseInfo | null;
    visible: boolean;
    message: string;
    icon: string;
    bannerClass: string;
    showUpgrade: boolean;
    private sub?;
    constructor(licenseService: TlinkLicenseService);
    ngOnInit(): void;
    ngOnDestroy(): void;
    private update;
}
