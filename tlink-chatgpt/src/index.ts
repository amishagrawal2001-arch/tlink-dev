/* eslint-disable @typescript-eslint/explicit-module-boundary-types */
import { CommonModule } from '@angular/common'
import { NgModule, Injectable } from '@angular/core'
import { FormsModule } from '@angular/forms'
import { NgbModule } from '@ng-bootstrap/ng-bootstrap'
import TlinkCorePlugin, { Command, CommandProvider, ConfigProvider, HotkeyProvider, HotkeysService, ProfileProvider } from 'tlink-core'

import { ChatTabComponent } from './components/chatTab.component'
import { ChatGPTConfigProvider } from './config'
import { ChatGPTProfilesService } from './profiles'
import { ChatGPTHotkeyProvider, ChatLauncherService } from './launcher'

@Injectable()
export class ChatGPTCommandProvider extends CommandProvider {
    constructor (
        private launcher: ChatLauncherService,
    ) {
        super()
    }

    async provide (): Promise<Command[]> {
        return [
            {
                id: 'tlink-chatgpt:open',
                label: 'AI Chat',
                icon: '<i class="fas fa-comments"></i>',
                run: async () => { this.launcher.open() },
            },
        ]
    }
}

@NgModule({
    imports: [
        CommonModule,
        FormsModule,
        NgbModule,
        TlinkCorePlugin,
    ],
    providers: [
        { provide: CommandProvider, useClass: ChatGPTCommandProvider, multi: true },
        { provide: ConfigProvider, useClass: ChatGPTConfigProvider, multi: true },
        { provide: ProfileProvider, useExisting: ChatGPTProfilesService, multi: true },
        { provide: HotkeyProvider, useClass: ChatGPTHotkeyProvider, multi: true },
    ],
    declarations: [
        ChatTabComponent,
    ],
})
// eslint-disable-next-line @typescript-eslint/no-extraneous-class -- Angular @NgModule pattern
export default class ChatGPTModule {
    constructor (hotkeys: HotkeysService, launcher: ChatLauncherService) {
        hotkeys.hotkey$.subscribe(hotkey => {
            void launcher.handleHotkey(hotkey)
        })
    }
}

export { ChatTabComponent, ChatLauncherService }
