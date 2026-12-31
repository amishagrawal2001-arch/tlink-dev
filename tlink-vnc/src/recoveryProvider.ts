import { Injectable } from '@angular/core'
import { NewTabParameters, RecoveryToken, TabRecoveryProvider } from 'tlink-core'
import { VNCTabComponent } from './components/vncTab.component'

/** @hidden */
@Injectable()
export class RecoveryProvider extends TabRecoveryProvider<VNCTabComponent> {
    async applicableTo (recoveryToken: RecoveryToken): Promise<boolean> {
        return recoveryToken.type === 'app:vnc-tab'
    }

    async recover (recoveryToken: RecoveryToken): Promise<NewTabParameters<VNCTabComponent>> {
        return {
            type: VNCTabComponent,
            inputs: { profile: recoveryToken['profile'] },
        }
    }
}
