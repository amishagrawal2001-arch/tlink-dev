import { Component, Input } from '@angular/core'
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap'
import { mappingKey, MissingSource } from '../import'
import { ImportPreview, LocalProfileOption, SourceResolution } from '../services/dashboardsImportExport.service'

/**
 * Preview an about-to-be-imported dashboard. Lists every tile with a
 * ✓ / ✗ against local profiles. Unresolved tiles still import — they
 * render in the M4.2a "profile not found" error state at runtime, and
 * can be re-pointed via the editor later.
 *
 * The caller supplies an `ImportPreview` built by
 * `DashboardsImportExportService.readImportFile()`. Save dispatches
 * `commitImport()` via the caller.
 */
@Component({
    standalone: false,
    selector: 'import-dashboard-modal',
    templateUrl: './importDashboardModal.component.pug',
    styleUrls: ['./importDashboardModal.component.scss'],
})
export class ImportDashboardModalComponent {
    @Input() preview!: ImportPreview

    constructor (
        private readonly modal: NgbActiveModal,
    ) { }

    /** Tiles whose profile isn't here and hasn't been mapped to a local one. */
    get unmatchedCount (): number {
        return this.preview.resolutions.filter(r => !r.matched && !this.mappedProfileName(r)).length
    }

    keyOf (source: { kind: MissingSource['kind'], profileId: string }): string {
        return mappingKey(source)
    }

    localOptions (missing: MissingSource): LocalProfileOption[] {
        return this.preview.localProfiles[missing.kind]
    }

    /** The local profile a missing one was mapped to, for the table. */
    mappedProfileName (r: SourceResolution): string | undefined {
        const id = this.preview.mapping[mappingKey(r)]
        return id ? this.preview.localProfiles[r.kind].find(p => p.id === id)?.name : undefined
    }

    setMapping (missing: MissingSource, localId: string): void {
        const key = mappingKey(missing)
        const others = Object.entries(this.preview.mapping).filter(([k]) => k !== key)
        this.preview.mapping = Object.fromEntries(localId ? [...others, [key, localId]] : others)
    }

    trackByMissing (_i: number, m: MissingSource): string {
        return mappingKey(m)
    }

    trackByTileId (_i: number, r: SourceResolution): string {
        return r.tileId
    }

    confirm (): void {
        this.modal.close(true)
    }

    cancel (): void {
        this.modal.dismiss()
    }
}
