import { NgModule } from '@angular/core'
import { CommonModule } from '@angular/common'
import { FormsModule } from '@angular/forms'
import { NgbModule } from '@ng-bootstrap/ng-bootstrap'
import TlinkCoreModule, { ConfigProvider, HotkeyProvider, ProfileProvider, TabRecoveryProvider } from 'tlink-core'
import { SettingsTabProvider } from 'tlink-settings'

import { AllowViewerModalComponent } from './components/allowViewerModal.component'
import { ScreenShareSettingsTabComponent } from './components/screenShareSettingsTab.component'
import { VNCProfileSettingsComponent } from './components/vncProfileSettings.component'
import { VNCTabComponent } from './components/vncTab.component'
import { VNCConfigProvider } from './config'
import { VNCHotkeyProvider } from './hotkeys'
import { VNCProfilesService } from './profiles'
import { RecoveryProvider } from './recoveryProvider'
import { ScreenShareSettingsTabProvider } from './settings'

/** @hidden */
@NgModule({
    imports: [
        NgbModule,
        CommonModule,
        FormsModule,
        TlinkCoreModule,
    ],
    providers: [
        { provide: ConfigProvider, useClass: VNCConfigProvider, multi: true },
        { provide: TabRecoveryProvider, useClass: RecoveryProvider, multi: true },
        { provide: HotkeyProvider, useClass: VNCHotkeyProvider, multi: true },
        { provide: ProfileProvider, useExisting: VNCProfilesService, multi: true },
        { provide: SettingsTabProvider, useClass: ScreenShareSettingsTabProvider, multi: true },
    ],
    declarations: [
        AllowViewerModalComponent,
        ScreenShareSettingsTabComponent,
        VNCProfileSettingsComponent,
        VNCTabComponent,
    ],
})
// eslint-disable-next-line @typescript-eslint/no-extraneous-class
export default class VNCModule { }

export * from './api'
export { VNCTabComponent }
