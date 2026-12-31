import { ChangeDetectionStrategy, ChangeDetectorRef, Component, OnDestroy, OnInit } from '@angular/core'
import { Subject } from 'rxjs'
import { takeUntil } from 'rxjs/operators'
import { ConfigService, NotificationsService, PlatformService, PromptModalComponent, TranslateService } from 'tlink-core'
import { NgbModal } from '@ng-bootstrap/ng-bootstrap'
import { Dashboard } from '../api'
import { DashboardsEditorService } from '../services/dashboardsEditor.service'
import { DashboardsOpenService } from '../services/dashboardsOpen.service'
import { DashboardsStoreService } from '../services/dashboardsStore.service'
import { cloneDashboard } from '../util/layout'
import { DashboardsImportExportService } from '../services/dashboardsImportExport.service'
import { ImportDashboardModalComponent } from './importDashboardModal.component'
import { readHelpOpen, writeHelpOpen } from '../util/panelHelp'
import { ReadyDashboardsService } from '../services/readyDashboards.service'
import type { ReadyDashboard } from '../ready/readyDashboards'

/** The side panel with all dashboards: open, add, edit, copy, rename and delete them. */
@Component({
    standalone: false,
    selector: 'dashboards-panel',
    templateUrl: './dashboardsPanel.component.pug',
    styleUrls: ['./dashboardsPanel.component.scss'],
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class DashboardsPanelComponent implements OnInit, OnDestroy {
    dashboards: Dashboard[] = []
    menuOpenFor: string | null = null
    /** The user's open/closed choice for the help; null until they make one. */
    private helpOpen: boolean|null = readHelpOpen('dashboards')

    /** Help is open while there are no dashboards, unless the user chose otherwise. */
    get helpExpanded (): boolean {
        return this.helpOpen ?? !this.dashboards.length
    }

    toggleHelp (): void {
        this.helpOpen = !this.helpExpanded
        writeHelpOpen('dashboards', this.helpOpen)
        this.cdr.markForCheck()
    }

    /** The ready-made ones are listed until the user closes them. */
    readyOpen = readHelpOpen('ready-dashboards') ?? true

    toggleReady (): void {
        this.readyOpen = !this.readyOpen
        writeHelpOpen('ready-dashboards', this.readyOpen)
    }

    private readonly destroy$ = new Subject<void>()

    // eslint-disable-next-line @typescript-eslint/max-params -- Angular dependency injection
    constructor (
        private readonly store: DashboardsStoreService,
        private readonly opener: DashboardsOpenService,
        private readonly platform: PlatformService,
        private readonly config: ConfigService,
        private readonly notifications: NotificationsService,
        private readonly translate: TranslateService,
        private readonly ngbModal: NgbModal,
        private readonly editor: DashboardsEditorService,
        private readonly importExport: DashboardsImportExportService,
        public readonly ready: ReadyDashboardsService,
        private readonly cdr: ChangeDetectorRef,
    ) { }

    ngOnInit (): void {
        this.refresh()
        this.config.changed$
            .pipe(takeUntil(this.destroy$))
            .subscribe(() => {
                this.refresh()
                this.cdr.markForCheck()
            })
    }

    ngOnDestroy (): void {
        this.destroy$.next()
        this.destroy$.complete()
    }

    trackById (_i: number, d: { id: string }): string {
        return d.id
    }

    openDashboard (d: Dashboard): void {
        this.menuOpenFor = null
        this.opener.open(d.id)
    }

    async addDashboard (): Promise<void> {
        this.addAndOpen(await this.editor.openForNewDashboard())
    }

    async addReady (ready: ReadyDashboard): Promise<void> {
        this.menuOpenFor = null
        this.addAndOpen(await this.ready.create(ready))
    }

    private addAndOpen (dashboard: Dashboard | null): void {
        if (!dashboard) { return }
        this.commit(dashboard)
        this.opener.open(dashboard.id)
    }

    async importDashboard (): Promise<void> {
        const preview = await this.importExport.readImportFile()
        if (!preview) {
            // Cancelled or failed; the service surfaced any error toast.
            return
        }
        const modal = this.ngbModal.open(ImportDashboardModalComponent, {
            size: 'lg',
            backdrop: 'static',
        })
        modal.componentInstance.preview = preview
        try {
            await modal.result
        } catch {
            return
        }
        const imported = await this.importExport.commitImport(preview)
        this.refresh()
        this.cdr.markForCheck()
        this.opener.open(imported.id)
    }

    async editDashboard (d: Dashboard): Promise<void> {
        this.menuOpenFor = null
        const draft = await this.editor.openForDashboard(d)
        if (draft) {
            this.commit(draft)
            this.notifications.notice(this.translate.instant('Dashboard saved'))
        }
    }

    duplicateDashboard (d: Dashboard): void {
        this.menuOpenFor = null
        const copy: Dashboard = {
            ...cloneDashboard(d),
            id: `${d.id}-copy-${Date.now().toString(36)}`,
            name: `${d.name} — Copy`,
            tiles: cloneDashboard(d).tiles.map(t => ({ ...t, id: `${t.id}-${Date.now().toString(36)}-${Math.floor(Math.random() * 1_000)}` })),
        }
        this.commit(copy)
        this.notifications.notice(this.translate.instant('Dashboard duplicated'))
    }

    async renameDashboard (d: Dashboard): Promise<void> {
        this.menuOpenFor = null
        const modal = this.ngbModal.open(PromptModalComponent, { backdrop: 'static' })
        modal.componentInstance.prompt = this.translate.instant('Dashboard name')
        modal.componentInstance.value = d.name
        modal.componentInstance.password = false
        try {
            const result = await modal.result
            const next = typeof result?.value === 'string' ? result.value.trim() : ''
            if (!next || next === d.name) {
                return
            }
            this.commit({ ...d, name: next })
            this.notifications.notice(this.translate.instant('Renamed'))
        } catch {
            // dismissed
        }
    }

    async deleteDashboard (d: Dashboard): Promise<void> {
        this.menuOpenFor = null
        const { response } = await this.platform.showMessageBox({
            type: 'warning',
            message: this.translate.instant('Delete dashboard "{name}"?', { name: d.name }),
            buttons: [this.translate.instant('Delete'), this.translate.instant('Cancel')],
            defaultId: 0,
            cancelId: 1,
        })
        if (response !== 0) { return }
        this.store.remove(d.id)
        this.refresh()
        this.notifications.notice(this.translate.instant('Dashboard deleted'))
        this.cdr.markForCheck()
    }

    toggleMenu (id: string, event: Event): void {
        event.stopPropagation()
        this.menuOpenFor = this.menuOpenFor === id ? null : id
        this.cdr.markForCheck()
    }

    closeMenu (): void {
        if (this.menuOpenFor !== null) {
            this.menuOpenFor = null
            this.cdr.markForCheck()
        }
    }

    tileCountLabel (d: Dashboard): string {
        const n = (d.tiles as unknown[] | undefined)?.length ?? 0
        return n === 1
            ? this.translate.instant('1 tile')
            : this.translate.instant('{n} tiles', { n })
    }

    private refresh (): void {
        this.dashboards = this.store.all
    }

    private commit (dashboard: Dashboard): void {
        this.store.save(dashboard)
        this.refresh()
        this.cdr.markForCheck()
    }
}
