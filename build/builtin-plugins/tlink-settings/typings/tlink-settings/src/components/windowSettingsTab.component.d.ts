import { NgZone } from '@angular/core';
import { ConfigService, Theme, HostAppService, Screen, PlatformService } from 'tlink-core';
declare const BaseComponent: any;
/** @hidden */
export declare class WindowSettingsTabComponent extends BaseComponent {
    config: ConfigService;
    hostApp: HostAppService;
    platform: PlatformService;
    zone: NgZone;
    themes: Theme[];
    docking?: any;
    screens: Screen[];
    Platform: any;
    isFluentVibrancySupported: boolean;
    true: any;
    constructor(config: ConfigService, hostApp: HostAppService, platform: PlatformService, zone: NgZone, themes: Theme[], docking?: any);
    saveConfiguration(requireRestart?: boolean): void;
}
export {};
