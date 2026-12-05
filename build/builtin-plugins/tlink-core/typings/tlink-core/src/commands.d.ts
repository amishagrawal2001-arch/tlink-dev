import { TranslateService } from '@ngx-translate/core';
import { HostAppService } from './api/hostApp';
import { AppService } from './services/app.service';
import { ProfilesService } from './services/profiles.service';
import { ConfigService } from './services/config.service';
import { CommandProvider, Command } from './api/commands';
import { BookmarksService } from './services/bookmarks.service';
import { SidePanelService } from './services/sidePanel.service';
/** @hidden */
export declare class CoreCommandProvider extends CommandProvider {
    private hostApp;
    private _app;
    private profilesService;
    private translate;
    private config;
    constructor(hostApp: HostAppService, _app: AppService, profilesService: ProfilesService, translate: TranslateService, config: ConfigService);
    activate(): Promise<void>;
    provide(): Promise<Command[]>;
    private cycleColorSchemeMode;
}
/** @hidden */
export declare class BookmarksCommandProvider extends CommandProvider {
    private bookmarksService;
    private sidePanel;
    private translate;
    private bookmarksPanelReg;
    constructor(bookmarksService: BookmarksService, sidePanel: SidePanelService, translate: TranslateService);
    provide(): Promise<Command[]>;
}
