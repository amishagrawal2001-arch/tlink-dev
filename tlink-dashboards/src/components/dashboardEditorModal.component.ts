/* eslint-disable @typescript-eslint/no-unnecessary-condition -- a dashboard edited by hand in the config can lack any field */
import { Component, ElementRef, Input, OnInit } from '@angular/core'
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap'
import { AppService, ConfigService, ProfilesService, RATE_AVERAGES, TranslateService, isCounterPath, naturalCompare, rateScale, valueScale } from 'tlink-core'
import { GnmiPathCatalogService, GnmiProfile, GnmiTelemetryBroker } from 'tlink-gnmi'
import { CollectorPathCatalogService } from 'tlink-collector'
import { Dashboard, DashboardTile, DashboardSourceRef, TileThreshold } from '../api'
import { closeEmptyRows, findFreeCell, normalizeDashboard, orderTiles } from '../util/layout'
import { amountText, parseAmount } from '../util/threshold'
import { tileTitle } from '../util/tileData'
import { DashboardsImportExportService } from '../services/dashboardsImportExport.service'
import { ReadyDashboardsService } from '../services/readyDashboards.service'
import type { ReadyDashboard } from '../ready/readyDashboards'

interface PathSuggestion {
    path: string
    label?: string
    category?: string
}

interface ProfileOption {
    id: string
    name: string
}

/** The list of paths under one tile. */
interface SuggestList {
    tileId: string
    items: PathSuggestion[]
    loading: boolean
    /** Why the source sends nothing. */
    problem: string
    filter: string
}

/** Shown at once; a switch can have thousands. */
const MAX_SUGGESTIONS = 200

/**
 * Edits a copy of a dashboard: Save closes the dialog with it, Cancel drops
 * it. Where the tiles are is changed on the dashboard itself (Rearrange).
 */
@Component({
    standalone: false,
    selector: 'dashboard-editor-modal',
    templateUrl: './dashboardEditorModal.component.pug',
    styleUrls: ['./dashboardEditorModal.component.scss'],
})
export class DashboardEditorModalComponent implements OnInit {
    @Input() draft!: Dashboard
    @Input() isNew = false

    profilesByKind: Record<DashboardSourceRef['kind'], ProfileOption[]> = { gnmi: [], collector: [] }
    profilesLoaded = false
    suggest: SuggestList | null = null
    /** What the user typed as a limit; the number is in the tile once it is one. */
    limitText: Record<string, string> = {}

    readonly tileTypes: { value: DashboardTile['type'], label: string }[] = [
        { value: 'value', label: 'Value' }, { value: 'sparkline', label: 'Value with a line' }, { value: 'chart', label: 'Chart' }, { value: 'list', label: 'List' },
    ]

    readonly picks: { value: DashboardTile['pick'], label: string, ofList: string }[] = [
        { value: undefined, label: 'Let me choose', ofList: 'By name' }, { value: 'highest', label: 'Show the highest', ofList: 'Highest first' }, { value: 'lowest', label: 'Show the lowest', ofList: 'Lowest first' },
    ]

    readonly displays: { value: NonNullable<DashboardTile['display']>, label: string }[] = [
        { value: 'auto', label: 'Auto (counters as rates)' }, { value: 'value', label: 'Value' }, { value: 'rate', label: 'Rate per second' },
    ]

    readonly averages = RATE_AVERAGES

    readonly sourceKinds: { value: DashboardSourceRef['kind'], label: string }[] = [
        { value: 'gnmi', label: 'gNMI' }, { value: 'collector', label: 'Collector' },
    ]

    readonly thresholdOps: TileThreshold['op'][] = ['>', '>=', '<', '<=', '==']

    readonly severities: { value: NonNullable<TileThreshold['severity']>, label: string }[] = [
        { value: 'info', label: 'Info' }, { value: 'warning', label: 'Warning' }, { value: 'critical', label: 'Critical' },
    ]

    private original = ''

    // eslint-disable-next-line @typescript-eslint/max-params -- Angular dependency injection
    constructor (
        private readonly modal: NgbActiveModal,
        private readonly profilesService: ProfilesService,
        private readonly config: ConfigService,
        private readonly translate: TranslateService,
        private readonly gnmiCatalog: GnmiPathCatalogService,
        private readonly collectorCatalog: CollectorPathCatalogService,
        private readonly gnmiBroker: GnmiTelemetryBroker,
        private readonly importExport: DashboardsImportExportService,
        private readonly element: ElementRef<HTMLElement>,
        private readonly app: AppService,
        public readonly ready: ReadyDashboardsService,
    ) { }

    async ngOnInit (): Promise<void> {
        this.draft.tiles = orderTiles(this.draft.tiles)
        for (const tile of this.draft.tiles) {
            if (tile.threshold) { this.limitText[tile.id] = amountText(tile.threshold.value) }
        }
        await this.loadProfiles()
        for (const tile of this.draft.tiles) { this.chooseOnly(tile) }
        this.original = JSON.stringify(this.draft)
    }

    private async loadProfiles (): Promise<void> {
        const list = await this.profilesService.getProfiles({ includeBuiltin: false })
        const options = (type: string) => list.filter(p => p.type === type && p.id && p.name).map(p => ({ id: p.id!, name: p.name }))
        this.profilesByKind = { gnmi: options('gnmi'), collector: options('collector') }
        this.profilesLoaded = true
    }

    /** Fills a new dashboard with the tiles of a ready-made one, to go on from. */
    async startFrom (ready: ReadyDashboard): Promise<void> {
        const made = await this.ready.create(ready)
        // The dialog may have saved a device even when it was cancelled afterwards.
        await this.loadProfiles()
        if (!made) { return }
        const { tiles } = normalizeDashboard(made)
        Object.assign(this.draft, { name: this.draft.name.trim() || made.name, tiles })
        for (const tile of tiles) {
            if (tile.threshold) { this.limitText[tile.id] = amountText(tile.threshold.value) }
        }
    }

    // ─── The device of all tiles ────────────────────────────────────

    /** The kind of source that all tiles share, or null. With one tile its own fields do. */
    get sharedKind (): DashboardSourceRef['kind'] | null {
        const [first, ...others] = this.draft.tiles
        return others.length && others.every(t => t.source.kind === first.source.kind) ? first.source.kind : null
    }

    /** The profile that all tiles share, or ''. */
    get sharedProfile (): string {
        const [first, ...others] = this.draft.tiles
        return others.every(t => t.source.profileId === first.source.profileId) ? first.source.profileId : ''
    }

    set sharedProfile (id: string) {
        for (const tile of this.draft.tiles) { tile.source.profileId = id }
        this.suggest = null
    }

    isShared (id: string): boolean {
        return !!this.sharedKind && this.profilesByKind[this.sharedKind].some(p => p.id === id)
    }

    /** A new dashboard, and no device whose values it could show. */
    get needsProfile (): boolean {
        return this.isNew && this.profilesLoaded && !this.profilesByKind.gnmi.length && !this.profilesByKind.collector.length
    }

    openProfiles (): void {
        this.modal.dismiss()
        // At runtime, like elsewhere: the settings plugin may load after this one.
        const { SettingsTabComponent } = window['nodeRequire']('tlink-settings')
        const open = this.app.tabs.find(tab => tab instanceof SettingsTabComponent)
        if (open) {
            Object.assign(open, { activeTab: 'profiles' })
            this.app.selectTab(open)
        } else {
            this.app.openNewTabRaw({ type: SettingsTabComponent, inputs: { activeTab: 'profiles' } })
        }
    }

    /** Whether closing would lose something. */
    get changed (): boolean {
        return this.profilesLoaded && JSON.stringify(this.draft) !== this.original
    }

    trackTile (_: number, tile: DashboardTile): string {
        return tile.id
    }

    trackIndex (index: number): number {
        return index
    }

    titleOf (tile: DashboardTile): string {
        return tile.path ? tileTitle({ path: tile.path }) : this.translate.instant('named after its path')
    }

    // ─── Tiles ──────────────────────────────────────────────────────

    addTile (): void {
        const last = this.draft.tiles[this.draft.tiles.length - 1] as DashboardTile | undefined
        const tile: DashboardTile = {
            id: `tile-${Date.now().toString(36)}-${Math.floor(Math.random() * 1_000)}`,
            type: last?.type ?? 'chart',
            title: '',
            // The next one is usually about the same device.
            source: last ? { ...last.source } : { kind: this.profilesByKind.gnmi.length ? 'gnmi' : 'collector', profileId: '' },
            path: '',
            ...findFreeCell(this.draft.tiles),
            w: 1,
            h: 1,
        }
        this.chooseOnly(tile)
        this.draft.tiles.push(tile)
        setTimeout(() => {
            const added = this.element.nativeElement.querySelector('fieldset:last-of-type')
            added?.scrollIntoView({ block: 'nearest' })
            added?.querySelector<HTMLElement>('.path input')?.focus({ preventScroll: true })
        })
    }

    removeTile (tile: DashboardTile): void {
        this.draft.tiles = this.draft.tiles.filter(t => t.id !== tile.id)
        closeEmptyRows(this.draft.tiles)
        if (this.suggest?.tileId === tile.id) { this.suggest = null }
    }

    onKindChange (tile: DashboardTile, kind: DashboardSourceRef['kind']): void {
        tile.source = { kind, profileId: '' }
        this.chooseOnly(tile)
        this.suggest = null
    }

    onProfileChange (): void {
        this.suggest = null
    }

    /** With one profile there is nothing to choose. */
    private chooseOnly (tile: DashboardTile): void {
        const options = this.profilesByKind[tile.source.kind] ?? []
        if (!tile.source.profileId && options.length === 1) { tile.source.profileId = options[0].id }
    }

    profileMissing (tile: DashboardTile): boolean {
        return this.profilesLoaded && !!tile.source.profileId && !this.profilesByKind[tile.source.kind]?.some(p => p.id === tile.source.profileId)
    }

    // ─── Alert ──────────────────────────────────────────────────────

    addThreshold (tile: DashboardTile): void {
        tile.threshold = { op: '>', value: NaN, severity: 'warning', notify: true, cooldownSec: 60 }
        this.limitText[tile.id] = ''
    }

    removeThreshold (tile: DashboardTile): void {
        delete tile.threshold
        this.limitText[tile.id] = ''
    }

    onLimit (tile: DashboardTile, text: string): void {
        this.limitText[tile.id] = text
        if (tile.threshold) { tile.threshold.value = parseAmount(text) ?? NaN }
    }

    limitOk (tile: DashboardTile): boolean {
        return !tile.threshold || Number.isFinite(tile.threshold.value)
    }

    /** The unit the limit is in, as far as the path tells. */
    limitUnit (tile: DashboardTile): string {
        return (this.isRate(tile) ? rateScale : valueScale)(tile.path, 0).unit
    }

    isRate (tile: DashboardTile): boolean {
        return tile.display === 'rate' || tile.display !== 'value' && isCounterPath(tile.path)
    }

    // ─── Closing ────────────────────────────────────────────────────

    /** What keeps the dashboard from being saved, or ''. */
    get missing (): string {
        if (!(this.draft.name ?? '').trim()) { return this.translate.instant('Give the dashboard a name.') }
        for (const [i, tile] of this.draft.tiles.entries()) {
            const n = i + 1
            if (!tile.source.profileId) { return this.translate.instant('Tile {n}: choose a profile.', { n }) }
            if (!(tile.path ?? '').trim()) { return this.translate.instant('Tile {n}: enter a path, or pick one with Suggest.', { n }) }
            if (!this.limitOk(tile)) { return this.translate.instant('Tile {n}: enter the limit of the alert as a number, such as 80 or 8G.', { n }) }
        }
        return ''
    }

    /** The draft as it would be saved. */
    private result (): Dashboard {
        return {
            ...this.draft,
            name: (this.draft.name ?? '').trim(),
            tiles: this.draft.tiles.map(t => {
                const tile: DashboardTile = { ...t, source: { ...t.source }, path: (t.path ?? '').trim(), title: (t.title ?? '').trim() }
                if (t.threshold) {
                    const cooldown = Math.round(Number(t.threshold.cooldownSec))
                    tile.threshold = { ...t.threshold, cooldownSec: Number.isFinite(cooldown) && cooldown > 0 ? cooldown : 60 }
                }
                if (!tile.pick) { delete tile.pick }
                if (tile.source.kind === 'gnmi') {
                    const every = Math.round(Number(t.source.sampleIntervalSec))
                    if (every > 0) { tile.source.sampleIntervalSec = every } else { delete tile.source.sampleIntervalSec }
                }
                return tile
            }),
        }
    }

    save (): void {
        if (!this.missing) { this.modal.close(this.result()) }
    }

    cancel (): void {
        this.modal.dismiss()
    }

    /** What is in the editor now, also what isn't saved yet. */
    async exportDraft (): Promise<void> {
        await this.importExport.exportToFile(this.result())
    }

    // ─── Paths ──────────────────────────────────────────────────────

    async toggleSuggest (tile: DashboardTile): Promise<void> {
        if (this.suggest?.tileId === tile.id) {
            this.suggest = null
            return
        }
        const list: SuggestList = { tileId: tile.id, items: [], loading: false, problem: '', filter: '' }
        this.suggest = list
        this.revealSuggestions()
        if (tile.source.kind === 'gnmi') {
            list.items = this.gnmiPaths(tile.source.profileId)
            return
        }
        if (!tile.source.profileId) {
            list.problem = this.translate.instant('Choose a profile first.')
            return
        }
        list.loading = true
        try {
            const starred = await this.collectorCatalog.starredFor(tile.source.profileId)
            list.items = starred.map(path => ({ path, category: this.translate.instant('Starred') }))
            const observed = await this.collectorCatalog.observedFor(tile.source.profileId)
            const known = new Set(starred)
            list.items.push(...observed.filter(p => !known.has(p)).map(path => ({ path })))
        } catch (err) {
            list.problem = (err as Error).message
        } finally {
            list.loading = false
            this.revealSuggestions()
        }
    }

    /** Under the last tile they would open below the part of the dialog that is on screen. */
    private revealSuggestions (): void {
        setTimeout(() => this.element.nativeElement.querySelector('.suggest')?.scrollIntoView({ block: 'nearest' }))
    }

    /** The target's own paths first, then those that most devices have, then all that it has sent. */
    private gnmiPaths (profileId: string): PathSuggestion[] {
        const saved = (this.config.store.profiles as GnmiProfile[] | undefined)?.find(p => p.id === profileId)?.options
        const own = [
            ...(saved?.starredPaths ?? []).map(path => ({ path, category: this.translate.instant('Starred') })),
            ...(saved?.savedSubscriptions ?? []).map(({ path }) => ({ path, category: this.translate.instant('Saved subscription') })),
        ]
        const known = new Set<string>()
        const received = this.gnmiBroker.pathsOf(profileId).sort(naturalCompare).map(path => ({ path, category: this.translate.instant('Received') }))
        return [...own, ...this.gnmiCatalog.all().map(({ path, label, category }) => ({ path, label, category })), ...received]
            .filter(({ path }) => !known.has(path) && !!known.add(path))
    }

    get suggestions (): { shown: PathSuggestion[], hidden: number } {
        const { items = [], filter = '' } = this.suggest ?? {}
        const words = filter.toLowerCase().split(/\s+/).filter(Boolean)
        const found = items.filter(s => {
            const text = `${s.path} ${s.label ?? ''} ${s.category ?? ''}`.toLowerCase()
            return words.every(w => text.includes(w))
        })
        return { shown: found.slice(0, MAX_SUGGESTIONS), hidden: Math.max(0, found.length - MAX_SUGGESTIONS) }
    }

    pickSuggestion (tile: DashboardTile, s: PathSuggestion): void {
        tile.path = s.path
        this.suggest = null
    }
}
