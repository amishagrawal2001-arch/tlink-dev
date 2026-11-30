import { AppService, Command, CommandContext, CommandProvider, ConfigService, TabContextMenuItemProvider, ToolbarButtonProvider, TranslateService } from '../api';
import { SelectorService } from './selector.service';
import { ProfilesService } from './profiles.service';
export declare class CommandService {
    private selector;
    private config;
    private app;
    private translate;
    private profilesService;
    protected contextMenuProviders: TabContextMenuItemProvider[];
    private toolbarButtonProviders;
    private commandProviders;
    private lastCommand;
    constructor(selector: SelectorService, config: ConfigService, app: AppService, translate: TranslateService, profilesService: ProfilesService, contextMenuProviders: TabContextMenuItemProvider[], toolbarButtonProviders: ToolbarButtonProvider[], commandProviders: CommandProvider[]);
    getCommands(context: CommandContext): Promise<Command[]>;
    run(id: string, context: CommandContext): Promise<void>;
    showPalette(): Promise<void>;
    showSelector(): Promise<void>;
}
