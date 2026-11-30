import { BaseTerminalTabComponent } from '../api/baseTerminalTab.component';
import { TerminalDecorator } from '../api/decorator';
import { ConfigService, LogService, NotificationsService, HostAppService } from 'tlink-core';
export declare class OutputAnalyzerDecorator extends TerminalDecorator {
    private config;
    private notifications;
    private hostApp;
    private logger;
    private lastNotificationTime;
    private lineBuffer;
    constructor(log: LogService, config: ConfigService, notifications: NotificationsService, hostApp: HostAppService);
    attach(terminal: BaseTerminalTabComponent<any>): void;
    detach(terminal: BaseTerminalTabComponent<any>): void;
    private analyzeOutput;
    private showSuggestion;
}
