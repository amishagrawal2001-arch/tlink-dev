import { Component, OnInit } from '@angular/core'
import { PartialProfile, ProfileSettingsComponent } from 'tlink-core'
import { SSHProfile } from 'tlink-ssh'
import { VNCProfile } from '../api'
import { VNCLinkService } from '../services/link.service'
import { VNCPasswordStorageService } from '../services/passwordStorage.service'

/** @hidden */
@Component({
    standalone: false,
    templateUrl: './vncProfileSettings.component.pug',
    styles: ['.form-select { width: 14rem; flex: none; }'],
})
export class VNCProfileSettingsComponent implements ProfileSettingsComponent<VNCProfile>, OnInit {
    profile: VNCProfile
    sshProfiles: PartialProfile<SSHProfile>[] = []
    /** A new password; an empty field changes nothing. */
    password = ''
    hasSaved = false
    forget = false

    constructor (
        private links: VNCLinkService,
        private passwords: VNCPasswordStorageService,
    ) { }

    async ngOnInit (): Promise<void> {
        this.sshProfiles = this.links.sshProfiles()
        await this.lookForSaved()
    }

    /** It is kept by address and user name, so another address has another one. */
    async lookForSaved (): Promise<void> {
        this.forget = false
        try {
            this.hasSaved = !!await this.passwords.load(this.profile)
        } catch {
            this.hasSaved = false
        }
    }

    /** Whether the SSH profile chosen before was deleted. */
    get sshProfileGone (): boolean {
        const { sshProfile } = this.profile.options
        return !!sshProfile && !this.sshProfiles.some(x => x.id === sshProfile)
    }

    problem (): string | null {
        const { host, port, sshProfile } = this.profile.options
        if (!host.trim() && !sshProfile) {
            return 'Enter the address of the other computer.'
        }
        return Number.isInteger(port) && port > 0 && port < 65536 ? null : 'The port has to be a number from 1 to 65535.'
    }

    async save (): Promise<void> {
        this.profile.options.host = this.profile.options.host.trim()
        if (this.password) {
            await this.passwords.save(this.profile, this.password)
        } else if (this.forget) {
            await this.passwords.forget(this.profile)
        }
    }
}
