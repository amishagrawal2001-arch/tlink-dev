import { NgModule } from '@angular/core'
import { CommonModule } from '@angular/common'
import { FormsModule } from '@angular/forms'
import { NgbModule } from '@ng-bootstrap/ng-bootstrap'
import { DragDropModule } from '@angular/cdk/drag-drop'
import TlinkCoreModule, { ConfigProvider, TabRecoveryProvider, TelemetryPinProvider, ToolbarButtonProvider } from 'tlink-core'

import { DashboardsConfigProvider } from './config'
import { DashboardsButtonProvider } from './buttonProvider'
import { DashboardsSidePanelProvider } from './sidePanelProvider'
import { DashboardsRecoveryProvider } from './recoveryProvider'
import { DashboardsPinProvider } from './pinProvider'
import { DashboardsTelemetryBroker } from './services/telemetryBroker.service'
import { DashboardsEditorService } from './services/dashboardsEditor.service'
import { DashboardsImportExportService } from './services/dashboardsImportExport.service'
import { DashboardTabComponent } from './components/dashboardTab.component'
import { DashboardsPanelComponent } from './components/dashboardsPanel.component'
import { DashboardEditorModalComponent } from './components/dashboardEditorModal.component'
import { ImportDashboardModalComponent } from './components/importDashboardModal.component'
import { DashboardTileComponent } from './components/dashboardTile.component'
import { ReadyDashboardModalComponent } from './components/readyDashboardModal.component'

/** Dashboards: tiles that show live values of gNMI targets and Collector sources. */
@NgModule({
    imports: [
        NgbModule,
        CommonModule,
        FormsModule,
        DragDropModule,
        TlinkCoreModule,
    ],
    providers: [
        { provide: ConfigProvider, useClass: DashboardsConfigProvider, multi: true },
        { provide: ToolbarButtonProvider, useClass: DashboardsButtonProvider, multi: true },
        { provide: TabRecoveryProvider, useClass: DashboardsRecoveryProvider, multi: true },
        { provide: TelemetryPinProvider, useClass: DashboardsPinProvider },
        DashboardsTelemetryBroker,
        DashboardsEditorService,
        DashboardsImportExportService,
        DashboardsSidePanelProvider,
    ],
    declarations: [
        DashboardTabComponent,
        DashboardsPanelComponent,
        DashboardEditorModalComponent,
        ImportDashboardModalComponent,
        DashboardTileComponent,
        ReadyDashboardModalComponent,
    ],
})
// eslint-disable-next-line @typescript-eslint/no-extraneous-class
export default class DashboardsModule {
    // Instantiating the side-panel provider from the module ctor makes
    // sure the Telemetry panel is registered even if no component ever
    // injects it — the provider's own ctor calls `sidePanel.register()`.
    // eslint-disable-next-line @typescript-eslint/no-unused-vars, @typescript-eslint/no-useless-constructor, @typescript-eslint/no-empty-function
    constructor (_sidePanelProvider: DashboardsSidePanelProvider) { }
}

export * from './api'
export { DashboardsTelemetryBroker } from './services/telemetryBroker.service'
export { DashboardsImportExportService } from './services/dashboardsImportExport.service'
export type { ImportPreview, SourceResolution } from './services/dashboardsImportExport.service'
export { DashboardTabComponent } from './components/dashboardTab.component'
export { DashboardsPanelComponent } from './components/dashboardsPanel.component'
export { DashboardEditorModalComponent } from './components/dashboardEditorModal.component'
export { ImportDashboardModalComponent } from './components/importDashboardModal.component'
export { DashboardTileComponent } from './components/dashboardTile.component'
export { DASHBOARDS_PANEL } from './sidePanelProvider'
export { buildExport, slugifyDashboardName, validateDashboardExport, formatValidationError, migrate } from './import'
export type { BuildExportOptions, ValidationResult } from './import'
