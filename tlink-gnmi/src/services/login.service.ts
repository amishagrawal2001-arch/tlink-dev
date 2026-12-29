import { Injectable } from '@angular/core'
import { ConfigService, isEncryptedSecret, PartialProfile, ProfilesService } from 'tlink-core'
import { PasswordStorageService, SSHProfile } from 'tlink-ssh'
import { GnmiProfile } from '../api'

/** `lab-spine-1` and `lab-spine-1.example.net` are the same device. */
function sameHost (a: string | null | undefined, b: string | null | undefined): boolean {
    const [x, y] = [a, b].map(h => (h ?? '').trim().toLowerCase().replace(/\.$/, ''))
    const address = /^[\d.]+$|:/
    return !!x && (x === y || !address.test(x) && !address.test(y) && !!y && (x.startsWith(`${y}.`) || y.startsWith(`${x}.`)))
}

/** The username and password a target logs in with. */
@Injectable({ providedIn: 'root' })
export class GnmiLoginService {
    constructor (
        private config: ConfigService,
        private profiles: ProfilesService,
        private passwords: PasswordStorageService,
    ) { }

    /** The saved SSH profile of the target's host: the exact name first, and one with a password first. */
    sshProfileFor (target: GnmiProfile): SSHProfile | null {
        const { host } = target.options
        const found = ((this.config.store.profiles ?? []) as PartialProfile<SSHProfile>[])
            .filter(p => p.type === 'ssh' && sameHost(p.options?.host, host))
        const rank = (p: PartialProfile<SSHProfile>) => (p.options?.host?.toLowerCase() === host.toLowerCase() ? 0 : 2) + (p.options?.password ? 0 : 1)
        const best = [...found].sort((a, b) => rank(a) - rank(b))[0] as PartialProfile<SSHProfile> | undefined
        // Through the defaults: the username may be that of its group.
        return best ? this.profiles.getConfigProxyForProfile<SSHProfile>(best) : null
    }

    /**
     * How to log in to the target's command line: with its SSH profile, or else
     * with this target's own username and password.
     */
    commandLineLogin (target: GnmiProfile): SSHProfile | null {
        const { host, username, password, useSshLogin, noLogin } = target.options
        const ssh = this.sshProfileFor(target)
        if (ssh) { return ssh }
        const hasOwn = !useSshLogin && !noLogin && !!host && !!username && !!password && !isEncryptedSecret(password)
        if (!hasOwn) { return null }
        return this.profiles.getConfigProxyForProfile<SSHProfile>({
            id: 'gnmi:device-setup',
            type: 'ssh',
            name: host,
            options: { host, user: username, password, auth: 'password' },
        } as PartialProfile<SSHProfile>)
    }

    /** The target with the login to use. The password stays in memory only. */
    async withLogin (target: GnmiProfile): Promise<GnmiProfile> {
        if (target.options.noLogin) {
            // What is saved here stays, but isn't sent: Junos drops a login when it asks for none.
            return { ...target, options: { ...target.options, username: undefined, password: undefined } }
        }
        if (!target.options.useSshLogin) { return target }
        const ssh = this.sshProfileFor(target)
        if (!ssh) {
            throw new Error(`No SSH profile has the host ${target.options.host}. Add one, or enter the login in this target's Auth settings.`)
        }
        const password = await this.passwords.loadPassword(ssh)
        if (!password && isEncryptedSecret(ssh.options.password)) {
            throw new Error(`NexTerm can't read the saved password of the SSH profile "${ssh.name}": the system keychain refused access. Restart NexTerm and allow access when your system asks.`)
        }
        if (!password) {
            throw new Error(`The SSH profile "${ssh.name}" has no saved password. Save it there, or enter the login in this target's Auth settings.`)
        }
        return { ...target, options: { ...target.options, username: ssh.options.user, password } }
    }
}
