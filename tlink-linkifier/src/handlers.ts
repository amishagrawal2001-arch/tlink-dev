import * as fs from 'fs/promises'
import * as path from 'path'
import { pathToFileURL } from 'url'
import untildify from 'untildify'
import { Injectable } from '@angular/core'
import { ToastrService } from 'ngx-toastr'
import { BaseTerminalTabComponent } from 'tlink-terminal'

import { LinkHandler } from './api'
import { LinkOpenerService } from './linkOpener'
import { isWebAddress } from './terminalLinks'

@Injectable()
export class URLHandler extends LinkHandler {
    // From https://urlregex.com/
    // with "-" added to last group (https://github.com/Eugeny/tlink/issues/5611)
    regex = /((([A-Za-z]{3,9}:(?:\/\/)?)(?:[\-;:&=\+\$,\w]+@)?[A-Za-z0-9\.\-]+|(?:\bwww\.|[\-;:&=\+\$,\w]+@)[A-Za-z0-9\.\-]+)((:((6553[0-5])|(655[0-2][0-9])|(65[0-4][0-9]{2})|(6[0-4][0-9]{3})|([1-5][0-9]{4})|([0-5]{1,5})|([0-9]{1,4})))?(?:\/[\+~%\/\.\w\-_]*)?\??(?:[\-\+=&;%@\.\w_]*)#?(?:[\.\!\/\\\w-]*))?)/

    priority = 5

    constructor (private linkOpener: LinkOpenerService) {
        super()
    }

    // The regex also matches shell prompts (`user@host`) and labels (`inet:192.0.2.1`)
    accepts (text: string): boolean {
        return text.startsWith('www.') || isWebAddress(text)
    }

    // The regex also matches any 3-9 letter scheme (file://, smb://…); the opener asks for those
    handle (uri: string): void {
        // A bare www. address has no scheme; treat it as the web link it is
        this.linkOpener.open(uri.startsWith('www.') ? `http://${uri}` : uri)
    }
}

@Injectable()
export class IPHandler extends LinkHandler {
    // With a port, but not a prefix (192.0.2.0/24) or a part of something longer (1.2.3.4.5)
    regex = /(?<![\w.])((2[0-4]\d|25[0-5]|[01]?\d\d?)\.){3}(2[0-4]\d|25[0-5]|[01]?\d\d?)\b(:\d{1,5}\b)?(?![/.]?\d)/

    priority = 4

    needsKey = true

    constructor (private linkOpener: LinkOpenerService) {
        super()
    }

    handle (uri: string): void {
        this.linkOpener.open(`http://${uri}`)
    }
}

export class BaseFileHandler extends LinkHandler {
    needsKey = true

    constructor (
        protected toastr: ToastrService,
        protected linkOpener: LinkOpenerService,
    ) {
        super()
    }

    // The files in the output of a remote session are on the other computer
    appliesTo (tab: BaseTerminalTabComponent<any>): boolean {
        return tab.profile.type === 'local'
    }

    // Opening a local path runs its default action (an app, a script), so this asks first too
    async handle (uri: string): Promise<void> {
        try {
            await this.linkOpener.open(pathToFileURL(uri).href)
        } catch (err) {
            this.toastr.error(String(err))
        }
    }

    async verify (uri: string): Promise<boolean> {
        try {
            await fs.access(uri)
            return true
        } catch {
            return false
        }
    }

    async convert (uri: string, tab?: BaseTerminalTabComponent<any>): Promise<string> {
        let p = untildify(uri)
        if (!path.isAbsolute(p) && tab) {
            const cwd = await tab.session?.getWorkingDirectory()
            if (cwd) {
                p = path.resolve(cwd, p)
            }
        }
        return p
    }
}

@Injectable()
export class UnixFileHandler extends BaseFileHandler {
    // Only absolute and home paths
    regex = /(?<![\w.~/:-])~?(\/[\w.~-]{1,100})+(?<!\.)/

    constructor (
        protected toastr: ToastrService,
        protected linkOpener: LinkOpenerService,
    ) {
        super(toastr, linkOpener)
    }
}


@Injectable()
export class WindowsFileHandler extends BaseFileHandler {
    regex = /(([a-zA-Z]:|\\|~)\\[\w\-()\\\.]{1,1024}|"([a-zA-Z]:|\\)\\[\w\s\-()\\\.]{1,1024}")/

    constructor (
        protected toastr: ToastrService,
        protected linkOpener: LinkOpenerService,
    ) {
        super(toastr, linkOpener)
    }

    // Looking up \\server\share signs in to that server, and the output can name any
    accepts (text: string): boolean {
        return !/^"?\\\\/.test(text)
    }

    convert (uri: string, tab?: BaseTerminalTabComponent<any>): Promise<string> {
        const sanitizedUri = uri.replace(/"/g, '')
        return super.convert(sanitizedUri, tab)
    }
}
