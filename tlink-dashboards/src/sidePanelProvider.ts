import { Injectable } from '@angular/core'
import { SidePanelRegistration, SidePanelService } from 'tlink-core'
import { DashboardsPanelComponent } from './components/dashboardsPanel.component'

const DASHBOARDS_PANEL_WIDTH = 260

/** The Telemetry side panel, which lists the dashboards. Exported so the toolbar button can target it. The id stays: the saved order of the tabs uses it. */
export const DASHBOARDS_PANEL: SidePanelRegistration = {
    id: 'dashboards',
    component: DashboardsPanelComponent,
    label: 'Telemetry',
    width: DASHBOARDS_PANEL_WIDTH,
    mode: null,
}

/**
 * Registers the Telemetry side panel on bootstrap. Follows the
 * tlink-terminal pattern — a plain injectable that calls
 * `sidePanel.register()` in its constructor.
 */
@Injectable()
// eslint-disable-next-line @typescript-eslint/no-extraneous-class -- Angular calls the constructor
export class DashboardsSidePanelProvider {
    constructor (sidePanel: SidePanelService) {
        sidePanel.register(DASHBOARDS_PANEL)
    }
}
