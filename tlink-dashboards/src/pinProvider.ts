import { Injectable } from '@angular/core'
import { AppService, NotificationsService, PlatformService, TelemetryPinProvider, TelemetrySourceRef, TranslateService } from 'tlink-core'
import { Dashboard } from './api'
import { DashboardsOpenService } from './services/dashboardsOpen.service'
import { DashboardsStoreService } from './services/dashboardsStore.service'
import { cloneDashboard, findFreeCell } from './util/layout'

/** "Add to dashboard" on the charts of the gNMI and Collector tabs: asks which one, and adds a chart. */
@Injectable()
export class DashboardsPinProvider extends TelemetryPinProvider {
    // eslint-disable-next-line @typescript-eslint/max-params -- Angular dependency injection
    constructor (
        private readonly store: DashboardsStoreService,
        private readonly opener: DashboardsOpenService,
        private readonly platform: PlatformService,
        private readonly notifications: NotificationsService,
        private readonly translate: TranslateService,
        private readonly app: AppService,
    ) {
        super()
    }

    pin (source: TelemetrySourceRef, path: string, as: { name: string, averageSec: number }): void {
        const what = { source, path, ...as }
        this.platform.popupContextMenu([
            { label: this.translate.instant('Add to dashboard'), enabled: false },
            ...this.store.all.map(d => ({ label: d.name, click: () => this.add(d, what) })),
            { type: 'separator' as const },
            { label: this.translate.instant('New dashboard'), click: () => this.add({ id: `dash-${Date.now().toString(36)}`, name: this.app.activeTab?.title ?? 'Dashboard', tiles: [] }, what) },
        ])
    }

    private add (to: Dashboard, { source, path, name, averageSec }: { source: TelemetrySourceRef, path: string, name: string, averageSec: number }): void {
        const dashboard = cloneDashboard(to)
        dashboard.tiles.push({
            id: `tile-${Date.now().toString(36)}-${Math.floor(Math.random() * 1_000)}`, type: 'chart', title: name,
            source: { kind: source.kind, profileId: source.profileId, ...source.sampleIntervalSec ? { sampleIntervalSec: source.sampleIntervalSec } : {} }, path, ...averageSec ? { averageSec } : {}, ...findFreeCell(dashboard.tiles), w: 1, h: 1,
        })
        this.store.save(dashboard)
        this.notifications.actionable(this.translate.instant('Click to open it'), this.translate.instant('Added to "{name}"', { name: dashboard.name }), () => this.opener.open(dashboard.id))
    }
}
