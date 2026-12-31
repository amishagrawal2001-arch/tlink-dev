import { Injectable } from '@angular/core'
import { map } from 'rxjs'
import { ConfigService, PartialProfile, ProfilesService } from 'tlink-core'
import { SSHProfile, TunnelService } from 'tlink-ssh'
import { VNCProfile } from '../api'
import { ByteLink, connectDirectly } from '../client/byteLink'

/** Connections to VNC servers, direct or through an SSH profile. */
@Injectable({ providedIn: 'root' })
export class VNCLinkService {
    constructor (
        private config: ConfigService,
        private profiles: ProfilesService,
        private tunnels: TunnelService,
    ) { }

    /** The saved SSH profiles, to choose from. */
    sshProfiles (): PartialProfile<SSHProfile>[] {
        return ((this.config.store.profiles ?? []) as PartialProfile<SSHProfile>[])
            .filter(x => x.type === 'ssh' && x.id)
            .sort((a, b) => (a.name ?? '').localeCompare(b.name ?? ''))
    }

    sshProfileOf ({ options }: VNCProfile): SSHProfile | null {
        if (!options.sshProfile) {
            return null
        }
        const found = this.sshProfiles().find(x => x.id === options.sshProfile)
        if (!found) {
            throw new Error('The SSH profile this connection goes through isn\'t there any more. Choose another in the settings of this profile.')
        }
        // Through the defaults: the user name may be that of its group.
        return this.profiles.getConfigProxyForProfile<SSHProfile>(found)
    }

    async open (profile: VNCProfile): Promise<ByteLink> {
        const { host, port } = profile.options
        const ssh = this.sshProfileOf(profile)
        if (!ssh) {
            if (!host) {
                throw new Error('This profile has no address yet.')
            }
            return connectDirectly(host, port)
        }
        const tunnel = await this.tunnels.open(ssh, host || '127.0.0.1', port)
        return {
            data$: tunnel.data$,
            closed$: tunnel.closed$.pipe(map(() => undefined)),
            write: tunnel.write,
            close: () => { void tunnel.close() },
        }
    }
}
