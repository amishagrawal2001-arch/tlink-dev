import { ConfigProvider } from 'tlink-core';
/** @hidden */
export declare class TerminalConfigProvider extends ConfigProvider {
    defaults: {
        terminal: {
            autoOpen: boolean;
            useConPTY: boolean;
            environment: {};
            setComSpec: boolean;
        };
    };
    platformDefaults: {
        [x: number]: {
            terminal: {
                profile: string;
            };
            hotkeys: {
                'new-tab': string[];
            };
        };
    };
}
