import { ChangeDetectionStrategy, ChangeDetectorRef, Component, HostBinding, Injector, Input, OnDestroy, OnInit } from '@angular/core'
import { CdkDragDrop, moveItemInArray } from '@angular/cdk/drag-drop'
import { Subject } from 'rxjs'
import { takeUntil } from 'rxjs/operators'
import { AppService, BaseTabComponent } from 'tlink-core'
import { Dashboard, DashboardTile, DASHBOARD_GRID_COLS } from '../api'
import { TileAlertState, TileData, TileDelta } from './tileData'
import { MAX_TILE_ROWS, cloneDashboard, normalizeDashboard, orderTiles, packTiles, resizeTile } from '../util/layout'
import { DashboardsTelemetryBroker } from '../services/telemetryBroker.service'
import { DashboardsEditorService } from '../services/dashboardsEditor.service'
import { DashboardAlertService } from '../services/alertService.service'
import { TileRuntime, TileStreams } from '../util/tileStreams'

/**
 * A tab rendering one dashboard. Reads the Dashboard by id from
 * `config.store.dashboards[]`, renders its tiles in a 3-column grid.
 *
 * Each tile's live data is in `TileStreams`, which asks the
 * dashboards-side TelemetryBroker; that dispatches to the gNMI or
 * collector broker by `tile.source.kind`. The dashboard is read again
 * whenever the config changes, so a second tab or window, the side panel
 * and this tab never overwrite each other's changes. Session
 * tabs still call their source services directly — M4.2b migrates
 * them so a live tab and a dashboard tile on the same (profile,
 * path) really share one underlying process.
 */
function formatAge (ms: number): string {
    if (ms < 2000) { return '·' }
    const sec = Math.round(ms / 1000)
    if (sec < 60) { return `${sec}s` }
    const min = Math.round(sec / 60)
    if (min < 60) { return `${min}m` }
    const hr = Math.round(min / 60)
    return `${hr}h`
}

@Component({
    selector: 'dashboard-tab',
    templateUrl: './dashboardTab.component.pug',
    styleUrls: ['./dashboardTab.component.scss'],
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class DashboardTabComponent extends BaseTabComponent implements OnInit, OnDestroy {
    @HostBinding('class.dashboard-tab') hostClass = true

    @Input() dashboardId!: string

    dashboard: Dashboard | null = null
    missingMessage = ''
    isEditing = false

    readonly gridCols = DASHBOARD_GRID_COLS

    private readonly streams: TileStreams
    private readonly destroy$ = new Subject<void>()
    private ageTicker: ReturnType<typeof setInterval> | null = null

    // eslint-disable-next-line @typescript-eslint/max-params -- Angular dependency injection
    constructor (
        injector: Injector,
        private readonly broker: DashboardsTelemetryBroker,
        private readonly cdr: ChangeDetectorRef,
        private readonly editor: DashboardsEditorService,
        private readonly alerts: DashboardAlertService,
        private readonly app: AppService,
    ) {
        super(injector)
        this.icon = 'fas fa-chart-line'
        this.setTitle('Dashboard')
        this.streams = new TileStreams(
            this.broker,
            () => this.cdr.markForCheck(),
            (tile, value) => {
                if (this.dashboard) {
                    this.alerts.fire(this.dashboard, tile, value, () => this.app.selectTab(this))
                }
            },
        )
    }

    ngOnInit (): void {
        this.showStored()
        this.config.changed$.pipe(takeUntil(this.destroy$)).subscribe(() => this.showStored())
        // Age labels refresh on a timer because samples don't arrive
        // in time with wall-clock seconds.
        this.ageTicker = setInterval(() => this.cdr.markForCheck(), 1000)
    }

    override ngOnDestroy (): void {
        this.destroy$.next()
        this.destroy$.complete()
        if (this.ageTicker) {
            clearInterval(this.ageTicker)
            this.ageTicker = null
        }
        this.streams.stopAll()
        super.ngOnDestroy()
    }

    trackByTileId (_i: number, tile: DashboardTile): string {
        return tile.id
    }

    orderedTiles (): DashboardTile[] {
        return this.dashboard ? orderTiles(this.dashboard.tiles) : []
    }

    toggleEdit (): void {
        this.isEditing = !this.isEditing
        this.cdr.markForCheck()
    }

    async openEditor (): Promise<void> {
        if (!this.dashboard) { return }
        const next = await this.editor.openForDashboard(this.dashboard)
        if (next) {
            this.show(next)
            this.persistDashboard()
        }
    }

    onTileDrop (event: CdkDragDrop<DashboardTile[]>): void {
        if (!this.dashboard || event.previousIndex === event.currentIndex) { return }
        const ordered = this.orderedTiles()
        moveItemInArray(ordered, event.previousIndex, event.currentIndex)
        // Lay the tiles out again in the new order, each where its size
        // fits (a wide or tall tile takes several cells). w/h preserved.
        packTiles(ordered)
        this.persistDashboard()
        this.cdr.markForCheck()
    }

    tileColumn (tile: DashboardTile): string {
        const col = (tile.col ?? 0) + 1
        const w = tile.w ?? 1
        return `${col} / span ${w}`
    }

    tileRow (tile: DashboardTile): string {
        const row = (tile.row ?? 0) + 1
        const h = tile.h ?? 1
        return `${row} / span ${h}`
    }

    /** Change a tile's width or height by one cell (Rearrange mode); tiles in the way move. */
    resizeTileInline (tile: DashboardTile, dw: number, dh: number): void {
        if (!this.dashboard) { return }
        if (resizeTile(this.dashboard.tiles, tile.id, { w: (tile.w ?? 1) + dw, h: (tile.h ?? 1) + dh })) {
            this.persistDashboard()
            this.cdr.markForCheck()
        }
    }

    canResize (tile: DashboardTile, dw: number, dh: number): boolean {
        const w = (tile.w ?? 1) + dw
        const h = (tile.h ?? 1) + dh
        return w >= 1 && w <= DASHBOARD_GRID_COLS && h >= 1 && h <= MAX_TILE_ROWS
    }

    deleteTileInline (tile: DashboardTile): void {
        if (!this.dashboard) { return }
        // eslint-disable-next-line no-alert
        if (!confirm(`Delete tile ${tile.title ? tile.title : tile.path}?`)) { return }
        this.dashboard.tiles = this.dashboard.tiles.filter(t => t.id !== tile.id)
        this.streams.setTiles(this.dashboard.tiles)
        this.persistDashboard()
        this.cdr.markForCheck()
    }

    private persistDashboard (): void {
        if (!this.dashboard) { return }
        const store = this.config.store as { dashboards?: Dashboard[] }
        const list = store.dashboards ?? []
        const i = list.findIndex(x => x.id === this.dashboard!.id)
        if (i === -1) {
            list.push(cloneDashboard(this.dashboard))
        } else {
            list.splice(i, 1, cloneDashboard(this.dashboard))
        }
        store.dashboards = list
        void this.config.save()
    }

    /** Show the dashboard as it is in the config now. */
    private showStored (): void {
        const stored = (this.config.store as { dashboards?: Dashboard[] }).dashboards?.find(d => d.id === this.dashboardId)
        if (!stored) {
            this.missingMessage = this.dashboard
                ? `Dashboard "${this.dashboard.name}" was deleted`
                : `Dashboard "${this.dashboardId}" not found in config`
            this.dashboard = null
            this.streams.stopAll()
            this.cdr.markForCheck()
            return
        }
        // Tiles without a place in the grid get one here. The config stays
        // as it is until the user saves or moves something.
        if (JSON.stringify(normalizeDashboard(stored)) !== JSON.stringify(this.dashboard)) {
            this.show(stored)
        }
    }

    private show (dashboard: Dashboard): void {
        this.dashboard = cloneDashboard(dashboard)
        this.setTitle(this.dashboard.name || 'Dashboard')
        this.streams.setTiles(this.dashboard.tiles)
        this.cdr.markForCheck()
    }

    /**
     * Resolve a tile to its live TileData. Called on each CD cycle.
     * Returns null-current until the first sample arrives — tile
     * components render `—` for null and keep the structural shape.
     */
    tileData (tile: DashboardTile): TileData {
        const r = this.streams.get(tile.id)
        if (!r) {
            return { current: null }
        }
        const current = r.latest
        const delta = this.computeDelta(r.latest, r.previous)
        const ageLabel = r.latestWallMs ? formatAge(Date.now() - r.latestWallMs) : undefined
        const alert = this.buildAlertState(tile, r)
        return {
            current,
            samples: tile.type === 'value' ? undefined : [...r.samples],
            delta,
            ageLabel,
            alert,
        }
    }

    private buildAlertState (tile: DashboardTile, r: TileRuntime): TileAlertState | undefined {
        if (!r.alertActive || !tile.threshold) { return undefined }
        return {
            severity: tile.threshold.severity ?? 'warning',
            predicate: `${tile.threshold.op} ${tile.threshold.value}`,
        }
    }

    /** Error message for a tile, or '' when the stream is healthy or pending. */
    tileError (tile: DashboardTile): string {
        return this.streams.get(tile.id)?.error ?? ''
    }

    /** Nothing more comes unless the user asks for it. */
    tileEnded (tile: DashboardTile): boolean {
        return this.streams.get(tile.id)?.ended ?? false
    }

    retryTile (tile: DashboardTile): void {
        this.streams.restart(tile.id)
        this.cdr.markForCheck()
    }

    private computeDelta (latest: number | string | null, previous: number | null): TileDelta | undefined {
        if (typeof latest !== 'number' || previous === null) {
            return undefined
        }
        const d = latest - previous
        if (d > 0) { return { kind: 'up', label: `▲ +${d.toFixed(2)}` } }
        if (d < 0) { return { kind: 'down', label: `▼ ${d.toFixed(2)}` } }
        return { kind: 'same', label: '·' }
    }
}
