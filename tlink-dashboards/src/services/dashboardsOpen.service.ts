import { Injectable } from '@angular/core'
import { AppService, SplitTabComponent } from 'tlink-core'
import { DashboardTabComponent } from '../components/dashboardTab.component'

@Injectable({ providedIn: 'root' })
export class DashboardsOpenService {
    constructor (private readonly app: AppService) { }

    /** Opens a dashboard, or shows the tab it is open in already. */
    open (dashboardId: string): void {
        const tabs = this.app.tabs.flatMap(t => t instanceof SplitTabComponent ? t.getAllTabs() : [t])
        const known = tabs.find(t => t instanceof DashboardTabComponent && t.dashboardId === dashboardId)
        if (known) {
            this.app.showTab(known)
        } else {
            this.app.openNewTab({ type: DashboardTabComponent, inputs: { dashboardId } })
        }
    }
}
