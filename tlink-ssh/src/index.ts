import { NgModule } from '@angular/core'
import { CommonModule } from '@angular/common'
import { FormsModule } from '@angular/forms'
import { NgbModule } from '@ng-bootstrap/ng-bootstrap'
import { ToastrModule } from 'ngx-toastr'
import TlinkCoreModule, { ConfigProvider, TabRecoveryProvider, HotkeyProvider, TabContextMenuItemProvider, ProfileProvider } from 'tlink-core'
import { SettingsTabProvider } from 'tlink-settings'
import TlinkTerminalModule from 'tlink-terminal'

import { SSHProfileSettingsComponent } from './components/sshProfileSettings.component'
import { SSHPortForwardingModalComponent } from './components/sshPortForwardingModal.component'
import { SSHPortForwardingConfigComponent } from './components/sshPortForwardingConfig.component'
import { SSHSettingsTabComponent } from './components/sshSettingsTab.component'
import { SSHTabComponent } from './components/sshTab.component'
import { SFTPPanelComponent } from './components/sftpPanel.component'
import { SFTPDeleteModalComponent } from './components/sftpDeleteModal.component'
import { KeyboardInteractiveAuthComponent } from './components/keyboardInteractiveAuthPanel.component'
import { HostKeyPromptModalComponent } from './components/hostKeyPromptModal.component'
import { NetworkSnippetsModalComponent } from './components/networkSnippetsModal.component'
import { HelpModalComponent } from './components/helpModal.component'

import { SSHConfigProvider } from './config'
import { SSHSettingsTabProvider } from './settings'
import { RecoveryProvider } from './recoveryProvider'
import { SSHHotkeyProvider } from './hotkeys'
import { SFTPContextMenu } from './tabContextMenu'
import { SSHProfilesService } from './profiles'
import { SFTPContextMenuItemProvider } from './api/contextMenu'
import { CommonSFTPContextMenu } from './sftpContextMenu'
import { SFTPCreateDirectoryModalComponent } from './components/sftpCreateDirectoryModal.component'

/** @hidden */
@NgModule({
    imports: [
        NgbModule,
        CommonModule,
        FormsModule,
        ToastrModule,
        TlinkCoreModule,
        TlinkTerminalModule,
    ],
    providers: [
        { provide: ConfigProvider, useClass: SSHConfigProvider, multi: true },
        { provide: SettingsTabProvider, useClass: SSHSettingsTabProvider, multi: true },
        { provide: TabRecoveryProvider, useClass: RecoveryProvider, multi: true },
        { provide: HotkeyProvider, useClass: SSHHotkeyProvider, multi: true },
        { provide: TabContextMenuItemProvider, useClass: SFTPContextMenu, multi: true },
        { provide: ProfileProvider, useExisting: SSHProfilesService, multi: true },
        { provide: SFTPContextMenuItemProvider, useClass: CommonSFTPContextMenu, multi: true },
    ],
    declarations: [
        SSHProfileSettingsComponent,
        SFTPDeleteModalComponent,
        SFTPCreateDirectoryModalComponent,
        SSHPortForwardingModalComponent,
        SSHPortForwardingConfigComponent,
        SSHSettingsTabComponent,
        SSHTabComponent,
        SFTPPanelComponent,
        KeyboardInteractiveAuthComponent,
        HostKeyPromptModalComponent,
        NetworkSnippetsModalComponent,
        HelpModalComponent,
    ],
})
// eslint-disable-next-line @typescript-eslint/no-extraneous-class
export default class SSHModule { }

export * from './api'
export { SFTPFile, SFTPSession } from './session/sftp'
// For plugins that add a port forward to a live session (SSHSession.addPortForward needs an instance).
export { ForwardedPort } from './session/forwards'
export { SFTPPanelComponent, SSHTabComponent }
export { PasswordStorageService } from './services/passwordStorage.service'
export { DeviceCli, DeviceCliService } from './services/deviceCli.service'
export { Tunnel, TunnelService } from './services/tunnel.service'
// Network-vendor awareness — re-exported so other transport plugins
// (telnet, serial) can reuse the same detection + snippet infra
// without duplicating the platform list / pattern catalog.
export { NetworkPlatformService, NETWORK_PLATFORMS, NetworkPlatform } from './services/networkPlatform.service'
export { NetworkSnippet, SnippetPack, NETWORK_SNIPPET_PACKS, getSnippetsForPlatform } from './services/networkSnippets'
export { NetworkSnippetsModalComponent } from './components/networkSnippetsModal.component'
// Generic help-modal — reusable across transport plugins. Each
// plugin defines its own HelpContent and passes it in via the
// modalRef.componentInstance.content field before showing.
export { HelpModalComponent, HelpContent, HelpSection, HelpItem } from './components/helpModal.component'
