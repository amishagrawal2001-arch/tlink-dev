import { ChangeDetectionStrategy, ChangeDetectorRef, Component, ElementRef, HostBinding, HostListener, Injector, Input, NgZone, OnDestroy, OnInit } from '@angular/core'
import { CdkDragMove, CdkDragStart } from '@angular/cdk/drag-drop'
import { AppService, BaseTabComponent, GraphCard, ChartSeries, PlatformService, TranslateService } from 'tlink-core'
import { Dashboard, DashboardTile, DASHBOARD_GRID_COLS } from '../api'
import { MAX_TILE_ROWS, Spot, closeEmptyRows, cloneDashboard, moveTile, normalizeDashboard, orderTiles, resizeTile, spotAt } from '../util/layout'
import { DashboardsTelemetryBroker } from '../services/telemetryBroker.service'
import { DashboardsEditorService } from '../services/dashboardsEditor.service'
import { DashboardAlertService } from '../services/alertService.service'
import { DashboardsStoreService } from '../services/dashboardsStore.service'
import { TileData, tileData, tileTitle } from '../util/tileData'
import { TileStreams } from '../util/tileStreams'

/** Redraws at most this often, however fast values come. */
const CHECK_INTERVAL_MS = 250

/**
 * A tab with one dashboard, read by its id from the config. It is read again
 * whenever the config changes, so a second window, the side panel and this
 * tab never overwrite each other's changes. The live data of its tiles is in
 * `TileStreams`.
 */
@Component({
    standalone: false,
    selector: 'dashboard-tab',
    templateUrl: './dashboardTab.component.pug',
    styleUrls: ['./dashboardTab.component.scss'],
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class DashboardTabComponent extends BaseTabComponent implements OnInit, OnDestroy {
    @HostBinding('class.dashboard-tab') hostClass = true

    @Input() dashboardId!: string
    /** Seconds of history in the charts; 0 is everything kept. */
    @Input() windowSec = 0

    dashboard: Dashboard | null = null
    /** In reading order, each with what it shows now. */
    tiles: { tile: DashboardTile, data: TileData, column: string, row: string, span: string }[] = []
    missingMessage = ''
    isEditing = false
    /** The tile whose chart fills the tab. */
    enlargedId: string | null = null
    /** Where the tile being dragged would go. */
    dropSpot: { column: string, row: string } | null = null

    readonly windows = [
        { sec: 60, label: 'Last 1 min' }, { sec: 300, label: 'Last 5 min' }, { sec: 900, label: 'Last 15 min' },
        { sec: 3600, label: 'Last 1 hour' }, { sec: 0, label: 'Everything kept' },
    ]

    private readonly streams: TileStreams
    private readonly broker: DashboardsTelemetryBroker
    private readonly cdr: ChangeDetectorRef
    private readonly editor: DashboardsEditorService
    private readonly store: DashboardsStoreService
    private readonly app: AppService
    private readonly zone: NgZone
    private readonly element: ElementRef<HTMLElement>
    private readonly translate: TranslateService
    private readonly platform: PlatformService
    private ticker: ReturnType<typeof setInterval> | null = null
    private checkTimer: ReturnType<typeof setTimeout> | null = null
    private closed = false
    private grab: { col: number, row: number } = { col: 0, row: 0 }
    private target: Spot | null = null

    constructor (injector: Injector) {
        super(injector)
        this.broker = injector.get(DashboardsTelemetryBroker)
        this.cdr = injector.get(ChangeDetectorRef)
        this.editor = injector.get(DashboardsEditorService)
        this.store = injector.get(DashboardsStoreService)
        this.app = injector.get(AppService)
        this.zone = injector.get(NgZone)
        this.element = injector.get(ElementRef)
        this.translate = injector.get(TranslateService)
        this.platform = injector.get(PlatformService)
        const alerts = injector.get(DashboardAlertService)
        this.icon = 'fas fa-chart-line'
        this.setTitle('Dashboard')
        this.streams = new TileStreams({
            broker: this.broker,
            onChange: () => this.scheduleCheck(),
            onAlert: (tile, path, level) => !this.dashboard || alerts.fire({
                dashboard: this.dashboard, tile, path, value: level.text, show: () => this.zone.run(() => this.app.showTab(this)),
            }),
            settingsOf: source => JSON.stringify((this.config.store.profiles as { id?: string }[] | undefined)?.find(p => p.id === source.profileId) ?? null),
        })
    }

    ngOnInit (): void {
        this.streams.setWindow(this.windowSec)
        this.showStored()
        this.subscribeUntilDestroyed(this.config.changed$, () => {
            this.showStored()
            this.streams.restartEdited()
        })
        this.zone.runOutsideAngular(() => {
            this.ticker = setInterval(() => {
                this.streams.tick()
                this.scheduleCheck()
            }, 1000)
        })
    }

    override ngOnDestroy (): void {
        this.closed = true
        if (this.ticker) { clearInterval(this.ticker) }
        if (this.checkTimer) { clearTimeout(this.checkTimer) }
        this.streams.stopAll()
        super.ngOnDestroy()
    }

    async getRecoveryToken (): Promise<any> {
        return { type: 'app:dashboard-tab', dashboardId: this.dashboardId, windowSec: this.windowSec }
    }

    /** Redraws soon, once for everything that happened until then. */
    private scheduleCheck (): void {
        if (this.checkTimer !== null || this.closed) { return }
        this.zone.runOutsideAngular(() => {
            this.checkTimer = setTimeout(() => {
                this.checkTimer = null
                // In the zone: buttons made in this pass must work in it.
                this.zone.run(() => {
                    this.refresh()
                    this.cdr.detectChanges()
                })
            }, CHECK_INTERVAL_MS)
        })
    }

    private refresh (): void {
        this.tiles = orderTiles(this.dashboard?.tiles ?? []).map(tile => ({
            tile, data: tileData(tile, this.streams.get(tile.id)),
            column: `${(tile.col ?? 0) + 1} / span ${tile.w ?? 1}`, row: `${(tile.row ?? 0) + 1} / span ${tile.h ?? 1}`, span: `span ${tile.h ?? 1}`,
        }))
    }

    trackTile (_: number, item: { tile: DashboardTile }): string {
        return item.tile.id
    }

    trackIndex (index: number): number {
        return index
    }

    setWindow (seconds: number): void {
        this.windowSec = seconds
        this.streams.setWindow(seconds)
        this.refresh()
        this.recoveryStateChangedHint.next()
    }

    // ─── One chart, large ───────────────────────────────────────────

    get enlarged (): { title: string, card: GraphCard | null, series: ChartSeries[] } | null {
        const item = this.tiles.find(t => t.tile.id === this.enlargedId)
        return item ? { title: tileTitle(item.tile), card: item.data.card, series: item.data.series } : null
    }

    @HostListener('document:keydown.escape')
    onEscape (): void {
        // Only for the tab on screen, and not while the editor is over it.
        if (this.element.nativeElement.offsetParent && !document.querySelector('ngb-modal-window')) { this.enlargedId = null }
    }

    // ─── Changes ────────────────────────────────────────────────────

    async openEditor (): Promise<void> {
        if (!this.dashboard) { return }
        const next = await this.editor.openForDashboard(this.dashboard)
        if (next) { this.store.save(next) }
    }

    chooseSeries (tile: DashboardTile, path: string): void {
        this.change(() => { tile.path = path })
    }

    showHighest (tile: DashboardTile): void {
        this.change(() => { tile.pick = 'highest' })
    }

    retryTile (tile: DashboardTile): void {
        this.streams.restart(tile.id)
        this.scheduleCheck()
    }

    async deleteTile (tile: DashboardTile): Promise<void> {
        const { response } = await this.platform.showMessageBox({
            type: 'warning',
            message: this.translate.instant('Delete the tile "{name}"?', { name: tileTitle(tile) }),
            buttons: [this.translate.instant('Delete'), this.translate.instant('Cancel')],
            defaultId: 0, cancelId: 1,
        })
        const { dashboard } = this
        if (response !== 0 || !dashboard) { return }
        this.change(() => {
            dashboard.tiles = dashboard.tiles.filter(t => t.id !== tile.id)
            closeEmptyRows(dashboard.tiles)
        })
    }

    /** Change a tile's width or height by one cell (Rearrange mode); tiles in the way move. */
    resize (tile: DashboardTile, dw: number, dh: number): void {
        const { dashboard } = this
        if (!dashboard) { return }
        this.change(() => { resizeTile(dashboard.tiles, tile.id, { w: (tile.w ?? 1) + dw, h: (tile.h ?? 1) + dh }) })
    }

    canResize (tile: DashboardTile, dw: number, dh: number): boolean {
        const w = (tile.w ?? 1) + dw
        const h = (tile.h ?? 1) + dh
        return w >= 1 && w <= DASHBOARD_GRID_COLS && h >= 1 && h <= MAX_TILE_ROWS
    }

    private change (edit: () => void): void {
        if (!this.dashboard) { return }
        edit()
        this.streams.setTiles(this.dashboard.tiles)
        this.refresh()
        this.store.save(cloneDashboard(this.dashboard))
        this.cdr.markForCheck()
    }

    // ─── Dragging ───────────────────────────────────────────────────

    private spotOf (point: { x: number, y: number }): Spot | null {
        const grid = this.element.nativeElement.querySelector('.dashboard-grid')
        if (!grid) { return null }
        const { left, top } = grid.getBoundingClientRect()
        const style = getComputedStyle(grid)
        const sizes = (list: string) => list.split(' ').map(parseFloat).filter(n => n > 0)
        return spotAt(point.x - left, point.y - top, { columns: sizes(style.gridTemplateColumns), rows: sizes(style.gridTemplateRows), gap: parseFloat(style.rowGap) || 0 })
    }

    onDragStart (tile: DashboardTile, event: CdkDragStart): void {
        const { left, top } = event.source.element.nativeElement.getBoundingClientRect()
        const point = 'touches' in event.event ? event.event.touches[0] : event.event
        const at = this.spotOf({ x: point.clientX, y: point.clientY })
        // A large tile keeps under the pointer the part it was taken by.
        this.grab = at && point.clientX >= left && point.clientY >= top ? { col: at.col - (tile.col ?? 0), row: at.row - (tile.row ?? 0) } : { col: 0, row: 0 }
        this.target = null
    }

    onDragMove (tile: DashboardTile, event: CdkDragMove): void {
        const at = this.spotOf(event.pointerPosition)
        if (!at) { return }
        const w = tile.w ?? 1
        const last = Math.max(0, ...(this.dashboard?.tiles ?? []).map(t => (t.row ?? 0) + (t.h ?? 1)))
        const spot = { col: Math.min(Math.max(at.col - this.grab.col, 0), DASHBOARD_GRID_COLS - w), row: Math.min(Math.max(at.row - this.grab.row, 0), last) }
        if (this.target?.col === spot.col && this.target.row === spot.row) { return }
        this.target = spot
        this.zone.run(() => {
            this.dropSpot = { column: `${spot.col + 1} / span ${w}`, row: `${spot.row + 1} / span ${tile.h ?? 1}` }
            this.cdr.detectChanges()
        })
    }

    onDragEnd (tile: DashboardTile, drag: { reset: () => void }): void {
        const { target, dashboard } = this
        this.target = null
        this.dropSpot = null
        // The grid places it, not the distance it was dragged.
        drag.reset()
        if (target && dashboard) {
            this.change(() => { moveTile(dashboard.tiles, tile.id, target) })
        }
    }

    // ─── The stored dashboard ───────────────────────────────────────

    /** Show the dashboard as it is in the config now. */
    private showStored (): void {
        const stored = this.store.find(this.dashboardId)
        if (!stored) {
            this.missingMessage = this.dashboard
                ? this.translate.instant('The dashboard "{name}" was deleted.', { name: this.dashboard.name })
                : this.translate.instant('This dashboard no longer exists.')
            this.dashboard = null
            this.enlargedId = null
            this.streams.stopAll()
            this.refresh()
            this.cdr.markForCheck()
            return
        }
        // Tiles without a place in the grid get one here. The config stays
        // as it is until the user saves or moves something.
        if (JSON.stringify(normalizeDashboard(stored)) === JSON.stringify(this.dashboard)) { return }
        this.dashboard = cloneDashboard(stored)
        this.setTitle(this.dashboard.name || 'Dashboard')
        this.streams.setTiles(this.dashboard.tiles)
        this.refresh()
        this.cdr.markForCheck()
    }
}
