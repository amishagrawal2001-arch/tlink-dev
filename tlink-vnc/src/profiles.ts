import { Injectable } from '@angular/core'
import { NewTabParameters, PartialProfile, QuickConnectProfileProvider, TranslateService } from 'tlink-core'
import { addressOf, parseAddress, VNC_PORT, VNCProfile } from './api'
import { VNCProfileSettingsComponent } from './components/vncProfileSettings.component'
import { VNCTabComponent } from './components/vncTab.component'

@Injectable({ providedIn: 'root' })
export class VNCProfilesService extends QuickConnectProfileProvider<VNCProfile> {
    id = 'vnc'
    name = 'VNC'
    hasTerminal = false
    supportsQuickConnect = true
    settingsComponent = VNCProfileSettingsComponent
    configDefaults = {
        behaviorOnSessionEnd: 'keep',
        options: {
            host: '',
            port: VNC_PORT,
            user: '',
            sshProfile: null,
            viewOnly: false,
            scaling: 'fit',
            quality: 6,
            compression: 2,
            clipboard: true,
            shared: true,
        },
    }

    constructor (private translate: TranslateService) { super() }

    async getBuiltinProfiles (): Promise<PartialProfile<VNCProfile>[]> {
        return [
            {
                id: 'vnc:template',
                type: 'vnc',
                name: this.translate.instant('VNC connection'),
                icon: 'fas fa-display',
                options: {
                    host: '',
                    port: VNC_PORT,
                    user: '',
                },
                isBuiltin: true,
                isTemplate: true,
                weight: -1,
            } as PartialProfile<VNCProfile>,
        ]
    }

    async getNewTabParameters (profile: VNCProfile): Promise<NewTabParameters<VNCTabComponent>> {
        return {
            type: VNCTabComponent,
            inputs: { profile },
        }
    }

    getSuggestedName (profile: VNCProfile): string {
        return addressOf(profile.options)
    }

    getDescription (profile: PartialProfile<VNCProfile>): string {
        return profile.options?.host ?? ''
    }

    quickConnect (query: string): PartialProfile<VNCProfile> {
        const options = parseAddress(query)
        return {
            name: addressOf(options),
            type: 'vnc',
            options,
        } as PartialProfile<VNCProfile>
    }

    intoQuickConnectString (profile: VNCProfile): string | null {
        const { host, port, user } = profile.options
        // With two colons: "host:80" would be display 80.
        const address = `${host.includes(':') ? `[${host}]` : host}${port === VNC_PORT ? '' : `::${port}`}`
        return user ? `${user}@${address}` : address
    }
}
