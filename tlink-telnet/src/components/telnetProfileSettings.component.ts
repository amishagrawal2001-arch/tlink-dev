/* eslint-disable @typescript-eslint/explicit-module-boundary-types */
import { Component } from '@angular/core'

import { ProfileSettingsComponent } from 'tlink-core'
import { TelnetProfile } from '../session'

/** @hidden */
@Component({
    standalone: false,
    templateUrl: './telnetProfileSettings.component.pug',
})
export class TelnetProfileSettingsComponent implements ProfileSettingsComponent<TelnetProfile> {
    profile: TelnetProfile
}
