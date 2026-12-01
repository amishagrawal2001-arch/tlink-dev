import { ConfigService, HostAppService } from 'tlink-core';
import type { Command } from 'tlink-core';
declare const CommandProviderRuntime: any;
export declare class ButtonBarCommandProvider extends CommandProviderRuntime {
    private config;
    constructor(config: ConfigService, hostApp: HostAppService);
    provide(): Promise<Command[]>;
    private toggleButtonBar;
}
export {};
