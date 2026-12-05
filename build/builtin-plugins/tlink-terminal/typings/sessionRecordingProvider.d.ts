import { AppService, Command, CommandProvider, TranslateService } from 'tlink-core';
import { TerminalDecorator } from './api/decorator';
export declare class SessionRecordingCommandProvider extends CommandProvider {
    private app;
    private translate;
    private recorder;
    constructor(app: AppService, translate: TranslateService, decorators: TerminalDecorator[]);
    provide(): Promise<Command[]>;
    private getActiveTerminal;
    private openRecordingPicker;
    private openReplayTab;
}
