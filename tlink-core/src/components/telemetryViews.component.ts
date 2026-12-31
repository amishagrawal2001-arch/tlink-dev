import { Component, ElementRef, EventEmitter, HostListener, Input, Optional, Output } from '@angular/core'
import { clockLabel } from '../telemetry/chart'
import { shortName } from '../telemetry/paths'
import { RATE_AVERAGES } from '../telemetry/values'
import { GraphCard, LatestGroup, LatestRow, MetricChoice, StreamRow, TelemetryDisplay, TelemetryOrder, TelemetryViewMode, TelemetryViews } from '../telemetry/views'
import { NotificationsService } from '../services/notifications.service'
import { PlatformService } from '../api/platform'
import { TelemetryPinProvider, TelemetrySourceRef } from '../api/telemetryBroker'

/**
 * The part that every telemetry tab shares: log, latest values and charts
 * of what `views` was given. Its content is shown while nothing has come yet.
 */
@Component({
    standalone: false,
    selector: 'telemetry-views',
    templateUrl: './telemetryViews.component.pug',
    styleUrls: ['./telemetryViews.component.scss'],
})
export class TelemetryViewsComponent {
    @Input() views!: TelemetryViews
    /** Where the values come from, when that is saved: only then can a dashboard find it again. */
    @Input() source: TelemetrySourceRef | null = null
    /** How often the value at a path comes, in seconds, for what is put on a dashboard. */
    @Input() intervalOf: ((path: string) => number | undefined) | null = null
    @Output() starToggle = new EventEmitter<string>()
    @Output() cleared = new EventEmitter<void>()

    cardSize = 230

    readonly modes: { mode: TelemetryViewMode, label: string, title: string }[] = [
        { mode: 'wire', label: 'Wire', title: 'Everything received, newest first' },
        { mode: 'latest', label: 'Latest', title: 'The latest value of each path, with its history' },
        { mode: 'graphical', label: 'Graphical', title: 'One chart per interface, CPU, sensor…' },
    ]

    readonly windows = [
        { sec: 60, label: 'Last 1 min' }, { sec: 300, label: 'Last 5 min' }, { sec: 900, label: 'Last 15 min' },
        { sec: 3600, label: 'Last 1 hour' }, { sec: 0, label: 'Everything kept' },
    ]

    readonly displays: { value: TelemetryDisplay, label: string }[] = [
        { value: 'auto', label: 'Auto (counters as rates)' }, { value: 'value', label: 'Value' }, { value: 'rate', label: 'Rate per second' },
    ]

    readonly averages = RATE_AVERAGES

    readonly orders: { value: TelemetryOrder, label: string }[] = [
        { value: 'name', label: 'Name' }, { value: 'now', label: 'Highest now' }, { value: 'peak', label: 'Highest peak' },
    ]

    readonly cardSizes = [
        { px: 170, label: 'Small' }, { px: 230, label: 'Normal' }, { px: 340, label: 'Large' }, { px: 520, label: 'Extra large' },
    ]

    // eslint-disable-next-line @typescript-eslint/max-params -- Angular dependency injection
    constructor (
        private element: ElementRef<HTMLElement>,
        private notifications: NotificationsService,
        private platform: PlatformService,
        @Optional() private pins: TelemetryPinProvider | null,
    ) { }

    get canPin (): boolean {
        return !!this.source && !!this.pins
    }

    pin (card: GraphCard, event: Event): void {
        event.stopPropagation()
        if (!this.source) { return }
        const every = this.intervalOf?.(card.path)
        this.pins?.pin(every ? { ...this.source, sampleIntervalSec: every } : this.source, card.path, { name: `${card.label} · ${shortName(card.path)}`, averageSec: card.line.rate ? this.views.average : 0 })
    }

    time (row: StreamRow): string {
        const ms = Math.floor(row.timestampNs / 1e6)
        return `${clockLabel(ms, 1)}.${String(ms % 1000).padStart(3, '0')}`
    }

    get selectedJson (): string {
        const row = this.views.selectedRow
        return row ? JSON.stringify({ timestamp: new Date(Math.floor(row.timestampNs / 1e6)).toISOString(), path: row.path, kind: row.kind, value: row.value }, null, 2) : ''
    }

    select (row: StreamRow): void {
        this.views.selectedRow = this.views.selectedRow === row ? null : row
    }

    clear (): void {
        this.views.clear()
        this.cleared.emit()
    }

    copy (format: 'jsonl' | 'csv'): void {
        const { count, text } = this.views.exportRows(format)
        if (!count) {
            this.notifications.notice('Nothing to copy')
            return
        }
        this.platform.setClipboard({ text })
        this.notifications.notice(`Copied ${count.toLocaleString('en-US')} rows`)
    }

    @HostListener('document:keydown.escape')
    onEscape (): void {
        // Only for the tab on screen.
        if (this.element.nativeElement.offsetParent) { this.views.expandedPath = null }
    }

    trackRow (_: number, row: StreamRow): number { return row.id }
    trackGroup (_: number, group: LatestGroup): string { return group.id }
    trackPath (_: number, item: LatestRow | GraphCard): string { return item.path }
    trackMetric (_: number, item: MetricChoice): string { return item.metric }
    trackIndex (index: number): number { return index }
}
