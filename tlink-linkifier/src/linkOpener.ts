import { Injectable } from '@angular/core'
import { PlatformService, TranslateService } from 'tlink-core'

// Links come from whatever the remote side prints. Web and mail links open directly;
// any other scheme (file:, smb:, custom app handlers…) can run or mount things, so ask.
const DIRECT_SCHEMES = new Set(['http:', 'https:', 'mailto:'])

/** Pure: whether a URI may be opened with one click. Unparseable URIs are not. */
export function opensWithoutAsking (uri: string): boolean {
    try {
        return DIRECT_SCHEMES.has(new URL(uri).protocol)
    } catch {
        return false
    }
}

@Injectable({ providedIn: 'root' })
export class LinkOpenerService {
    constructor (
        private platform: PlatformService,
        private translate: TranslateService,
    ) { }

    /** Opens a link from terminal output, asking first unless it is http(s) or mailto. */
    async open (uri: string): Promise<void> {
        if (!opensWithoutAsking(uri)) {
            const { response } = await this.platform.showMessageBox({
                type: 'warning',
                message: this.translate.instant('Open this link?'),
                detail: uri,
                buttons: [
                    this.translate.instant('Cancel'),
                    this.translate.instant('Open'),
                ],
                defaultId: 0,
                cancelId: 0,
            })
            if (response !== 1) {
                return
            }
        }
        this.platform.openExternal(uri)
    }
}
