import { Injectable } from '@angular/core'
import { TabRecoveryProvider, NewTabParameters, PlatformService, RecoveryToken } from 'tlink-core'
import { APIClientTabComponent } from './components/apiClientTab.component'
import { openRecoveryState, platformCipher } from './secretFields'

@Injectable()
export class APIClientRecoveryProvider extends TabRecoveryProvider<APIClientTabComponent> {
    constructor (private platform: PlatformService) {
        super()
    }

    async applicableTo (recoveryToken: RecoveryToken): Promise<boolean> {
        return recoveryToken.type === 'app:api-client-tab'
    }

    async recover (recoveryToken: RecoveryToken): Promise<NewTabParameters<APIClientTabComponent>> {
        // Credentials were encrypted when the tab was saved (getRecoveryToken).
        const { profile, savedState } = openRecoveryState(JSON.parse(JSON.stringify({
            profile: recoveryToken['profile'],
            savedState: recoveryToken['savedState'],
        })), platformCipher(this.platform))
        return {
            type: APIClientTabComponent,
            inputs: { profile, savedState },
        }
    }
}
