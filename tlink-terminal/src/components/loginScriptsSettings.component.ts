/* eslint-disable @typescript-eslint/explicit-module-boundary-types */
import { Component, Input } from '@angular/core'

import { isEncryptedSecret, PlatformService, TranslateService } from 'tlink-core'
import { LoginScript, LoginScriptsOptions } from '../middleware/loginScriptProcessing'

/** @hidden */
@Component({
    standalone: false,
    selector: 'login-scripts-settings',
    templateUrl: './loginScriptsSettings.component.pug',
})
export class LoginScriptsSettingsComponent {
    @Input() options: LoginScriptsOptions
    scripts: LoginScript[]

    constructor (
        private platform: PlatformService,
        private translate: TranslateService,
    ) { }

    ngOnInit () {
        this.scripts = this.options.scripts ?? []
    }

    async deleteScript (script: LoginScript) {
        if ((await this.platform.showMessageBox(
            {
                type: 'warning',
                message: this.translate.instant('Delete this script?'),
                detail: script.expect,
                buttons: [
                    this.translate.instant('Delete'),
                    this.translate.instant('Keep'),
                ],
                defaultId: 0,
                cancelId: 1,
            },
        )).response === 0) {
            this.scripts = this.scripts.filter(x => x !== script)
            this.save()
        }
    }

    /** What it sends was encrypted on another computer: the session skips it. */
    isUnreadable (script: LoginScript): boolean {
        return isEncryptedSecret(script.send)
    }

    addScript () {
        this.scripts.push({ expect: '', send: '' })
        this.save()
    }

    /** Puts the list into the profile. Not every profile form calls this when it is saved. */
    save () {
        this.options.scripts = this.scripts
    }
}
