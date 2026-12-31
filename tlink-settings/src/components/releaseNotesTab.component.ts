/* eslint-disable @typescript-eslint/explicit-module-boundary-types */
import { marker as _ } from '@biesbjerg/ngx-translate-extract-marker'
import axios from 'axios'
import { marked } from 'marked'
import { Component, Injector } from '@angular/core'
import { BaseTabComponent as CoreBaseTabComponent, PlatformService, TranslateService } from 'tlink-core'

// Guard against missing core export to prevent startup crashes
// eslint-disable-next-line @typescript-eslint/no-unnecessary-condition, @typescript-eslint/no-extraneous-class -- the types say the export exists; this guards the runtime case they can't see
const BaseTabComponent: any = CoreBaseTabComponent ?? class {}

// This project's releases (the updater reads the same repository). It used to
// be github.com/eugeny/tlink, which doesn't exist, so the tab stayed empty and
// every open logged an uncaught 404.
const RELEASES_API_URL = 'https://api.github.com/repos/amishagrawal2001-arch/tlink-dev/releases'
const RELEASES_PAGE_URL = 'https://github.com/amishagrawal2001-arch/tlink-dev/releases'

export interface Release {
    name: string
    version: string
    content: string
    date: Date
}

/** @hidden */
@Component({
    standalone: false,
    selector: 'release-notes-tab',
    templateUrl: './releaseNotesTab.component.pug',
    styleUrls: ['./releaseNotesTab.component.scss'],
})
export class ReleaseNotesComponent extends BaseTabComponent {
    releases: Release[] = []
    lastPage = 0
    loading = false
    /** GitHub returned an empty page: there is nothing more to load. */
    finished = false
    error: string|null = null

    constructor (private translate: TranslateService, private platform: PlatformService, injector: Injector) {
        super(injector)
        this.setTitle(translate.instant(_('Release notes')))
        this.loadReleases(1)
    }

    async loadReleases (page: number): Promise<void> {
        if (this.loading || this.finished) {
            return
        }
        this.loading = true
        this.error = null
        try {
            const response = await axios.get(`${RELEASES_API_URL}?page=${page}`, {
                headers: { Accept: 'application/vnd.github.v3+json' },
                timeout: 15000,
            })
            const items: any[] = Array.isArray(response.data) ? response.data : []
            if (!items.length) {
                this.finished = true
            }
            this.releases = this.releases.concat(items.map(r => ({
                name: r.name || r.tag_name,
                version: r.tag_name,
                content: marked.parse(r.body ?? '', { async: false }),
                date: new Date(r.published_at ?? r.created_at),
            })))
            this.lastPage = page
        } catch (error: any) {
            this.error = this.describeError(error)
        } finally {
            this.loading = false
        }
    }

    onScrolled () {
        this.loadReleases(this.lastPage + 1)
    }

    retry () {
        this.loadReleases(this.lastPage + 1)
    }

    openOnGitHub () {
        this.platform.openExternal(RELEASES_PAGE_URL)
    }

    private describeError (error: any): string {
        if (!axios.isAxiosError(error)) {
            console.error('Could not show the release notes', error)
            return this.translate.instant(_('Could not show the release notes.'))
        }
        const status = error.response?.status
        if (status === 403 || status === 429) {
            return this.translate.instant(_('GitHub is limiting requests right now. Try again in a few minutes.'))
        }
        if (status) {
            return this.translate.instant(_('GitHub returned an error ({status}).'), { status })
        }
        return this.translate.instant(_('Could not reach GitHub. Check your internet connection.'))
    }
}
