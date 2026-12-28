import { NgModule } from '@angular/core'
import { CommonModule } from '@angular/common'
import { FormsModule } from '@angular/forms'
import { NgbModule } from '@ng-bootstrap/ng-bootstrap'
import TlinkCoreModule, { ConfigProvider, ProfileProvider, TabRecoveryProvider } from 'tlink-core'

import { CollectorConfigProvider } from './config'
import { CollectorMockService } from './services/mock.service'
import { PrometheusCollectorService } from './services/prometheus.service'
import { InfluxCollectorService } from './services/influx.service'
import { SnmpCollectorService } from './services/snmp.service'
import { CollectorHistoryRetentionService } from './services/historyRetention.service'
import { CollectorTelemetryBroker } from './services/telemetryBroker.service'
import { CollectorPathCatalogService } from './services/pathCatalog.service'
import { CollectorProfilesService } from './profiles'
import { CollectorRecoveryProvider } from './recoveryProvider'
import { CollectorProfileSettingsComponent } from './components/collectorProfileSettings.component'
import { CollectorSessionTabComponent } from './components/collectorSessionTab.component'

/**
 * tlink-collector plugin: metrics from Prometheus and Telegraf pages, from
 * writers of the InfluxDB line protocol, from SNMP v2c agents, and made-up
 * ones. What it shows of them is shared with tlink-gnmi (tlink-core/telemetry).
 */
@NgModule({
    imports: [
        NgbModule,
        CommonModule,
        FormsModule,
        TlinkCoreModule,
    ],
    providers: [
        { provide: ConfigProvider, useClass: CollectorConfigProvider, multi: true },
        { provide: ProfileProvider, useExisting: CollectorProfilesService, multi: true },
        { provide: TabRecoveryProvider, useClass: CollectorRecoveryProvider, multi: true },
        CollectorMockService,
        PrometheusCollectorService,
        InfluxCollectorService,
        SnmpCollectorService,
        CollectorProfilesService,
        CollectorHistoryRetentionService,
        CollectorTelemetryBroker,
        CollectorPathCatalogService,
    ],
    declarations: [
        CollectorProfileSettingsComponent,
        CollectorSessionTabComponent,
    ],
})
// eslint-disable-next-line @typescript-eslint/no-extraneous-class
export default class CollectorModule { }

export * from './api'
export { CollectorMockService } from './services/mock.service'
export { InfluxCollectorService } from './services/influx.service'
export { SnmpCollectorService } from './services/snmp.service'
export { CollectorTelemetryBroker } from './services/telemetryBroker.service'
export { CollectorPathCatalogService } from './services/pathCatalog.service'
export { CollectorProfilesService } from './profiles'
export { CollectorSessionTabComponent } from './components/collectorSessionTab.component'
