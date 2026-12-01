import { EventEmitter, OnDestroy, OnInit } from '@angular/core';
import { TlinkLicenseConfig } from '../../tlink-license.config';
export declare class SplashScreenComponent implements OnInit, OnDestroy {
    dismissed: EventEmitter<void>;
    visible: boolean;
    appName: string;
    appVersion: string;
    logoUrl: string;
    duration: number;
    private _timer?;
    constructor(config?: TlinkLicenseConfig);
    ngOnInit(): void;
    ngOnDestroy(): void;
}
