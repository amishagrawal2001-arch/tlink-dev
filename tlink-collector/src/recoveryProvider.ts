import { Injectable } from '@angular/core'
import { TabRecoveryProvider, NewTabParameters, RecoveryToken } from 'tlink-core'
import { CollectorSessionTabComponent } from './components/collectorSessionTab.component'

/** Opens the collector tabs again after a restart of the app. */
@Injectable()
export class CollectorRecoveryProvider extends TabRecoveryProvider<CollectorSessionTabComponent> {
    async applicableTo (recoveryToken: RecoveryToken): Promise<boolean> {
        return recoveryToken.type === 'app:collector-tab'
    }

    async recover (recoveryToken: RecoveryToken): Promise<NewTabParameters<CollectorSessionTabComponent>> {
        return {
            type: CollectorSessionTabComponent,
            inputs: { profile: recoveryToken['profile'], savedState: recoveryToken['savedState'] },
        }
    }
}
