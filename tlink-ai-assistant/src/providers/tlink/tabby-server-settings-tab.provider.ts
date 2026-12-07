import { Injectable } from '@angular/core';
import { SettingsTabProvider } from 'tlink-settings';
import { TabbyServerSettingsTabComponent } from '../../components/settings/tabby-server-settings-tab.component';

@Injectable()
export class TabbyServerSettingsTabProvider extends SettingsTabProvider {
    id = 'tabby-server';
    icon = 'fa fa-wrench';
    // The page runs Tabby (TabbyML), but is named for what it is, not the
    // software. The id stays: saved settings and links open the page by it.
    title = 'Self-hosted AI';

    getComponentType(): any {
        return TabbyServerSettingsTabComponent;
    }
}
