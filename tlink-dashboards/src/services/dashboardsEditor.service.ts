import { Injectable } from '@angular/core'
import { NgbModal } from '@ng-bootstrap/ng-bootstrap'
import { PlatformService, TranslateService } from 'tlink-core'
import { Dashboard } from '../api'
import { DashboardEditorModalComponent } from '../components/dashboardEditorModal.component'
import { cloneDashboard } from '../util/layout'

/** Opens the editor on a copy of a dashboard. The caller stores what it returns; null when it was cancelled. */
@Injectable({ providedIn: 'root' })
export class DashboardsEditorService {
    constructor (
        private readonly ngbModal: NgbModal,
        private readonly platform: PlatformService,
        private readonly translate: TranslateService,
    ) { }

    async openForDashboard (source: Dashboard): Promise<Dashboard | null> {
        return this.openModal(cloneDashboard(source), false)
    }

    async openForNewDashboard (): Promise<Dashboard | null> {
        return this.openModal({ id: `dash-${Date.now().toString(36)}`, name: '', tiles: [] }, true)
    }

    private async openModal (draft: Dashboard, isNew: boolean): Promise<Dashboard | null> {
        const modal = this.ngbModal.open(DashboardEditorModalComponent, {
            size: 'lg',
            backdrop: 'static',
            // Esc and Cancel don't lose a longer edit unasked.
            beforeDismiss: () => !(modal.componentInstance as DashboardEditorModalComponent).changed || this.mayDiscard(),
        })
        const editor = modal.componentInstance as DashboardEditorModalComponent
        editor.draft = draft
        editor.isNew = isNew
        try {
            return await modal.result as Dashboard
        } catch {
            return null
        }
    }

    private async mayDiscard (): Promise<boolean> {
        const { response } = await this.platform.showMessageBox({
            type: 'warning',
            message: this.translate.instant('Discard the changes to this dashboard?'),
            buttons: [this.translate.instant('Discard'), this.translate.instant('Keep editing')],
            defaultId: 1,
            cancelId: 1,
        })
        return response === 0
    }
}
