import { BaseTerminalTabComponent } from '../api/baseTerminalTab.component';
import { TerminalDecorator } from '../api/decorator';
import { ConfigService, HostAppService, LogService, NotificationsService, PlatformService } from 'tlink-core';
export declare class SessionRecorderDecorator extends TerminalDecorator {
    private config;
    private hostApp;
    private platform;
    private notifications;
    private logger;
    private states;
    private recordingActive;
    constructor(log: LogService, config: ConfigService, hostApp: HostAppService, platform: PlatformService, notifications: NotificationsService);
    attach(terminal: BaseTerminalTabComponent<any>): void;
    detach(terminal: BaseTerminalTabComponent<any>): void;
    isRecording(terminal: BaseTerminalTabComponent<any>): boolean;
    startRecording(terminal: BaseTerminalTabComponent<any>): Promise<string | null>;
    stopRecording(terminal: BaseTerminalTabComponent<any>): Promise<string | null>;
    private enqueueWrite;
    private getRecordingDirectory;
    private pad2;
}
