/* eslint-disable @typescript-eslint/explicit-module-boundary-types */
import { Component, Input } from '@angular/core'
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap'
import { KnownHost, KnownHostSelector, SSHKnownHostsService } from '../services/sshKnownHosts.service'
import { checkHostKey, formatFingerprint, formatHostPort } from '../services/hostKeyCheck'

/** @hidden */
@Component({
    standalone: false,
    templateUrl: './hostKeyPromptModal.component.pug',
})
export class HostKeyPromptModalComponent {
    @Input() selector: KnownHostSelector
    @Input() digest: string
    knownHost: KnownHost|null
    /** Remembered keys shown as "last known" when the key changed. */
    rememberedKeys: KnownHost[] = []
    isMismatched = false
    /** Only keys of another type are remembered for this host:port. */
    isTypeChanged = false
    isUnknown = false

    constructor (
        private knownHosts: SSHKnownHostsService,
        private modalInstance: NgbActiveModal,
    ) { }

    get hostLabel (): string {
        return formatHostPort(this.selector.host, this.selector.port)
    }

    get fingerprint (): string {
        return formatFingerprint(this.digest)
    }

    ngOnInit () {
        this.knownHost = this.knownHosts.getFor(this.selector)
        const check = checkHostKey(this.selector, this.digest, this.knownHosts.getAllFor(this.selector))
        this.rememberedKeys = check.remembered
        this.isUnknown = check.status === 'new'
        this.isTypeChanged = check.status === 'typeChanged'
        this.isMismatched = check.status === 'changed' || this.isTypeChanged
    }

    formatFingerprint (digest: string): string {
        return formatFingerprint(digest)
    }

    accept () {
        this.modalInstance.close(true)
    }

    async acceptAndSave () {
        await this.knownHosts.store(this.selector, this.digest)
        this.accept()
    }

    cancel () {
        this.modalInstance.close(false)
    }
}
