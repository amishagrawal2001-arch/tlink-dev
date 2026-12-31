import { Component, Input, OnInit } from '@angular/core'
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap'
import { PartialProfile, Profile, TranslateService } from 'tlink-core'
import type { ReadyDashboard } from '../ready/readyDashboards'
import type { ReadyDashboardsService } from '../services/readyDashboards.service'

/** Asks which device a ready-made dashboard is for, and closes with the dashboard. */
@Component({
    standalone: false,
    selector: 'ready-dashboard-modal',
    templateUrl: './readyDashboardModal.component.pug',
    styleUrls: ['./readyDashboardModal.component.scss'],
})
export class ReadyDashboardModalComponent implements OnInit {
    @Input() ready!: ReadyDashboard
    /** Given, not injected: the service opens this dialog. */
    @Input() service!: ReadyDashboardsService

    devices: PartialProfile<Profile>[] = []
    templates: PartialProfile<Profile>[] = []
    device: PartialProfile<Profile> | null = null
    loaded = false
    adding = false
    /** What the user typed; until then it is named after the device. */
    typedName: string | null = null

    constructor (
        private readonly modal: NgbActiveModal,
        private readonly translate: TranslateService,
    ) { }

    async ngOnInit (): Promise<void> {
        this.templates = await this.service.templatesFor(this.ready)
        await this.load()
        this.loaded = true
        this.device = this.service.likelyDevice(this.devices)
    }

    private async load (): Promise<void> {
        this.devices = await this.service.devicesFor(this.ready)
    }

    get name (): string {
        // What it shows comes first: tabs cut names off, and those of a device would all look the same.
        return this.typedName ?? [this.translate.instant(this.ready.name), this.device?.name].filter(Boolean).join(' · ')
    }

    set name (name: string) {
        this.typedName = name
    }

    get contents (): string {
        return this.ready.tiles.map(t => this.translate.instant(t.title)).join(', ')
    }

    trackIndex (index: number): number {
        return index
    }

    async add (template: PartialProfile<Profile>): Promise<void> {
        if (this.adding) { return }
        this.adding = true
        try {
            const added = await this.service.addDevice(template)
            if (!added) { return }
            await this.load()
            // It may have become something else in the form, such as another kind of source.
            this.device = this.devices.find(d => d.id === added.id) ?? this.device
        } finally {
            this.adding = false
        }
    }

    create (): void {
        if (this.device && this.name.trim()) { this.modal.close(this.service.make(this.ready, this.device, this.name.trim())) }
    }

    cancel (): void {
        this.modal.dismiss()
    }
}
