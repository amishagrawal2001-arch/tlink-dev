/* eslint-disable @typescript-eslint/explicit-module-boundary-types */
import { Component, Input, Output, EventEmitter } from '@angular/core'
import { ForwardedPortConfig, PortForwardType } from '../api'
import { forwardProblem, isLoopbackAddress } from '../settingsChecks'

/** @hidden */
@Component({
    standalone: false,
    selector: 'ssh-port-forwarding-config',
    templateUrl: './sshPortForwardingConfig.component.pug',
})
export class SSHPortForwardingConfigComponent {
    @Input() model: ForwardedPortConfig[]
    @Output() forwardAdded = new EventEmitter<ForwardedPortConfig>()
    @Output() forwardRemoved = new EventEmitter<ForwardedPortConfig>()
    newForward: ForwardedPortConfig
    PortForwardType = PortForwardType
    problem: string|null = null

    constructor (
    ) {
        this.reset()
    }

    reset () {
        this.newForward = {
            type: PortForwardType.Local,
            host: '127.0.0.1',
            port: 8000,
            targetAddress: '127.0.0.1',
            targetPort: 80,
            description: '',
        }
    }

    async addForward () {
        this.problem = forwardProblem(this.newForward)
        if (this.problem) {
            return
        }
        try {
            this.forwardAdded.emit(this.newForward)
            this.reset()
        } catch (e) {
            console.error(e)
        }
    }

    remove (fw: ForwardedPortConfig) {
        this.forwardRemoved.emit(fw)
        this.newForward = fw
    }

    /** A local or SOCKS listener that other computers can reach (a remote one listens on the server). */
    isReachableFromNetwork (fw: ForwardedPortConfig): boolean {
        return fw.type !== PortForwardType.Remote && !isLoopbackAddress(fw.host)
    }
}
