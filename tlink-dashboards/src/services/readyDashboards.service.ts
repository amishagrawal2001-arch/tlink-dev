import { Injectable } from '@angular/core'
import { NgbModal } from '@ng-bootstrap/ng-bootstrap'
import { ConfigService, PartialProfile, Profile, ProfilesService, TranslateService } from 'tlink-core'
import { Dashboard } from '../api'
import { ReadyDashboardModalComponent } from '../components/readyDashboardModal.component'
import { READY_DASHBOARDS, ReadyDashboard, dashboardFrom, fits, isTemplateFor, likelyDevice } from '../ready/readyDashboards'
import { DashboardsStoreService } from './dashboardsStore.service'

/** The ready-made dashboards: asks for the device and makes an ordinary dashboard for it. The caller saves it. */
@Injectable({ providedIn: 'root' })
export class ReadyDashboardsService {
    readonly all = READY_DASHBOARDS

    // eslint-disable-next-line @typescript-eslint/max-params -- Angular dependency injection
    constructor (
        private readonly ngbModal: NgbModal,
        private readonly profiles: ProfilesService,
        private readonly config: ConfigService,
        private readonly translate: TranslateService,
        private readonly store: DashboardsStoreService,
    ) { }

    /** Null when it was cancelled. */
    async create (ready: ReadyDashboard): Promise<Dashboard | null> {
        if (ready.source === 'mock') { return this.withSampleData(ready) }
        const modal = this.ngbModal.open(ReadyDashboardModalComponent, { backdrop: 'static' })
        const form = modal.componentInstance as ReadyDashboardModalComponent
        form.ready = ready
        form.service = this
        return modal.result.catch(() => null) as Promise<Dashboard | null>
    }

    make (ready: ReadyDashboard, device: PartialProfile<Profile>, name: string): Dashboard {
        return dashboardFrom(ready, device, { id: `dash-${Date.now().toString(36)}`, name, title: text => this.translate.instant(text) })
    }

    /** The saved profiles whose values it can show. */
    async devicesFor (ready: ReadyDashboard): Promise<PartialProfile<Profile>[]> {
        return (await this.profiles.getProfiles({ includeBuiltin: false })).filter(p => fits(ready, p))
    }

    likelyDevice (devices: PartialProfile<Profile>[]): PartialProfile<Profile> | null {
        return likelyDevice(devices, this.store.all)
    }

    /** The ready-made profiles to add such a device with. */
    async templatesFor (ready: ReadyDashboard): Promise<PartialProfile<Profile>[]> {
        const rank = (p: PartialProfile<Profile>) => ready.templates.findIndex(t => p.id?.startsWith(t))
        return (await this.profiles.getProfiles({ includeBuiltin: true }))
            .filter(p => p.isTemplate && isTemplateFor(ready, p.id ?? ''))
            .sort((a, b) => rank(a) - rank(b))
    }

    /** Opens the profile form with a copy of a ready-made profile. The saved profile, or null when it was cancelled. */
    async addDevice (template: PartialProfile<Profile>): Promise<PartialProfile<Profile> | null> {
        const provider = this.profiles.providerForProfile(template)
        if (!provider) { return null }
        // At runtime, like elsewhere: the settings plugin may load after this one.
        const { EditProfileModalComponent } = window['nodeRequire']('tlink-settings')
        const modal = this.ngbModal.open(EditProfileModalComponent, { size: 'lg', backdrop: 'static' })
        Object.assign(modal.componentInstance, { profile: this.copyOf(template, ''), profileProvider: provider })
        const profile: PartialProfile<Profile> | null = await modal.result.catch(() => null)
        if (!profile) { return null }
        const suggested = provider.getSuggestedName(this.profiles.getConfigProxyForProfile(profile)) ?? template.name
        return this.save({ ...profile, name: profile.name ? profile.name : suggested })
    }

    private async save (profile: PartialProfile<Profile>): Promise<PartialProfile<Profile>> {
        // It gets its id here.
        await this.profiles.newProfile(profile)
        await this.config.save()
        return profile
    }

    /** Nothing to ask: the source is made up too. */
    private async withSampleData (ready: ReadyDashboard): Promise<Dashboard | null> {
        const name = this.translate.instant(ready.name)
        const [known] = await this.devicesFor(ready)
        if (known as unknown) { return this.make(ready, known, name) }
        const [template] = await this.templatesFor(ready)
        return this.make(ready, await this.save(this.copyOf(template, name)), name)
    }

    /** A profile of its own, not yet saved. */
    private copyOf (template: PartialProfile<Profile>, name: string): PartialProfile<Profile> {
        const copy = JSON.parse(JSON.stringify(template)) as PartialProfile<Profile>
        delete copy.id
        return { ...copy, name, isBuiltin: false, isTemplate: false }
    }
}
