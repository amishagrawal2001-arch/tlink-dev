import { Component } from '@angular/core'
import { HomeBaseService } from '../services/homeBase.service'
import { CommandService } from '../services/commands.service'
import { Command, CommandLocation } from '../api/commands'

/** @hidden */
@Component({
    standalone: false,
    selector: 'start-page',
    templateUrl: './startPage.component.pug',
    styleUrls: ['./startPage.component.scss'],
})
export class StartPageComponent {
    version: string
    commands: Command[] = []

    constructor (
        public homeBase: HomeBaseService,
        commands: CommandService,
    ) {
        commands.getCommands({}).then(c => {
            this.commands = c.filter(x => x.locations?.includes(CommandLocation.StartPage))
        })
    }

    // eslint-disable-next-line @typescript-eslint/explicit-module-boundary-types
    buttonsTrackBy (_, btn: Command): any {
        return btn.label + btn.icon
    }
}
