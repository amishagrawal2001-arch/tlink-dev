import { OnInit, OnDestroy } from '@angular/core';
import { UpdaterService } from 'tlink-core';
export declare class UpdateBannerComponent implements OnInit, OnDestroy {
    private updater;
    showBanner: boolean;
    updateVersion: string;
    downloadProgress: number;
    private subs;
    constructor(updater: UpdaterService);
    ngOnInit(): void;
    ngOnDestroy(): void;
    installUpdate(): Promise<void>;
    dismiss(): void;
}
