import { Injectable } from '@angular/core'
import { SettingsTabProvider } from 'tlink-settings'
import { ScreenShareSettingsTabComponent } from './components/screenShareSettingsTab.component'

/** @hidden */
@Injectable()
export class ScreenShareSettingsTabProvider extends SettingsTabProvider {
    id = 'vnc'
    icon = 'display'
    title = 'Screen sharing'

    getComponentType (): any {
        return ScreenShareSettingsTabComponent
    }
}
