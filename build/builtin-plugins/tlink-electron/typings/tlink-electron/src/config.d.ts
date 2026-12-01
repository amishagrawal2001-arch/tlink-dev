import { ConfigProvider } from 'tlink-core';
/** @hidden */
export declare class ElectronConfigProvider extends ConfigProvider {
    platformDefaults: {
        [x: number]: {
            hotkeys: {
                'toggle-window': string[];
                'new-window': string[];
            };
        };
    };
    defaults: {
        lastSeenVersion: string;
        showWhatsNew: boolean;
    };
}
