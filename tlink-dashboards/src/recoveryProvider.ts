import { Injectable } from '@angular/core'
import { TabRecoveryProvider, NewTabParameters, RecoveryToken } from 'tlink-core'
import { DashboardTabComponent } from './components/dashboardTab.component'

/** Opens the dashboards again after a restart of the app. */
@Injectable()
export class DashboardsRecoveryProvider extends TabRecoveryProvider<DashboardTabComponent> {
    async applicableTo (recoveryToken: RecoveryToken): Promise<boolean> {
        return recoveryToken.type === 'app:dashboard-tab'
    }

    async recover (recoveryToken: RecoveryToken): Promise<NewTabParameters<DashboardTabComponent>> {
        return {
            type: DashboardTabComponent,
            inputs: { dashboardId: recoveryToken['dashboardId'], windowSec: recoveryToken['windowSec'] ?? 0 },
        }
    }
}
