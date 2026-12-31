/* eslint-disable @typescript-eslint/explicit-module-boundary-types */
import { Component, Input } from '@angular/core'
import { HostAppService, Platform } from 'tlink-core'
import { SessionOptions } from '../api'
import { joinCommandLine, splitCommandLine } from '../commandLine'

/** @hidden */
@Component({
    standalone: false,
    selector: 'command-line-editor',
    templateUrl: './commandLineEditor.component.pug',
})
export class CommandLineEditorComponent {
    @Input() argvMode = false
    @Input() _model: SessionOptions
    command = ''
    private windows: boolean

    constructor (hostApp: HostAppService) {
        this.windows = hostApp.platform === Platform.Windows
    }

    @Input() get model (): SessionOptions {
        return this._model
    }

    set model (value: SessionOptions) {
        this._model = value
        this.updateCommand()
    }

    switchToCommand () {
        this.updateCommand()
        this.argvMode = false
    }

    switchToArgv () {
        this.argvMode = true
    }

    parseCommand () {
        const args = splitCommandLine(this.command, this.windows)
        this.model.command = args.shift() ?? ''
        this.model.args = args
    }

    updateCommand () {
        this.command = joinCommandLine([this.model.command, ...this.model.args ?? []], this.windows)
    }

    trackByIndex (index) {
        return index
    }
}
