import { ChangeDetectionStrategy, ChangeDetectorRef, Component, ElementRef, HostBinding, Input, NgZone, OnChanges, OnDestroy, OnInit } from '@angular/core'
import { ChartGeometry, chartGeometry, clockLabel, nearestSample } from '../telemetry/chart'
import { TelemetryLine } from '../telemetry/views'

export interface ChartSeries {
    label: string
    line: TelemetryLine
}

interface ChartHover {
    /** Percent from the left. */
    x: number
    time: string
    points: { slot: number, y: number, label: string, value: string }[]
}

/**
 * Lines over time. `size` is how much there is room for: `spark` (only the
 * line), `card` (with its highest and lowest value), `full` (with axes).
 */
@Component({
    standalone: false,
    selector: 'telemetry-chart',
    templateUrl: './telemetryChart.component.pug',
    styleUrls: ['./telemetryChart.component.scss'],
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TelemetryChartComponent implements OnInit, OnChanges, OnDestroy {
    @Input() line?: TelemetryLine
    /** Up to 6 named lines instead of one. They share the first one's unit. */
    @Input() series?: ChartSeries[]
    @Input() @HostBinding('attr.data-size') size: 'spark' | 'card' | 'full' = 'card'

    geometry: ChartGeometry | null = null
    lines: ChartSeries[] = []
    /** The last value of each line, for the legend: lines on top of each other can't be told by looking. */
    latest: string[] = []
    hover: ChartHover | null = null
    private pointer: number | null = null

    constructor (
        private element: ElementRef<HTMLElement>,
        private zone: NgZone,
        private changeDetector: ChangeDetectorRef,
    ) { }

    ngOnInit (): void {
        if (this.size === 'spark') { return }
        // Moving the pointer over a chart concerns only the chart.
        this.zone.runOutsideAngular(() => {
            this.element.nativeElement.addEventListener('pointermove', this.onMove)
            this.element.nativeElement.addEventListener('pointerleave', this.onLeave)
        })
    }

    ngOnChanges (): void {
        this.lines = (this.series ?? (this.line ? [{ label: '', line: this.line }] : [])).slice(0, 6)
        this.latest = this.lines.map(({ line }) => {
            const last = line.values.length ? line.format(line.values[line.values.length - 1]) : null
            return last ? `${last.value} ${last.unit}`.trim() : ''
        })
        this.geometry = chartGeometry(this.lines.map(s => s.line), this.size === 'full' ? 5 : 2, 6)
        this.updateHover()
    }

    ngOnDestroy (): void {
        this.element.nativeElement.removeEventListener('pointermove', this.onMove)
        this.element.nativeElement.removeEventListener('pointerleave', this.onLeave)
    }

    get unit (): string {
        return this.lines.find(s => s.line.values.length)?.line.scale.unit ?? ''
    }

    get widestLabel (): string {
        return this.geometry?.yTicks.reduce((widest, { label }) => label.length > widest.length ? label : widest, '') ?? ''
    }

    trackIndex (index: number): number {
        return index
    }

    private onMove = (event: PointerEvent): void => {
        const plot = this.element.nativeElement.querySelector('.plot')
        if (!plot) { return }
        const { left, width } = plot.getBoundingClientRect()
        this.pointer = width ? Math.min(1, Math.max(0, (event.clientX - left) / width)) : null
        this.updateHover()
        this.changeDetector.detectChanges()
    }

    private onLeave = (): void => {
        this.pointer = null
        this.hover = null
        this.changeDetector.detectChanges()
    }

    /** What the pointer is at. The line under it moves with each sample. */
    private updateHover (): void {
        const g = this.geometry
        const main = this.lines.find(s => s.line.values.length)
        if (!g || !main || this.pointer === null) {
            this.hover = null
            return
        }
        const at = g.from + (g.to - g.from) * this.pointer
        const time = main.line.times[nearestSample(main.line.times, at)]
        this.hover = {
            x: g.to === g.from ? 100 : (time - g.from) / (g.to - g.from) * 100,
            time: clockLabel(time, 1),
            points: this.lines.flatMap((s, slot) => {
                if (!s.line.values.length) { return [] }
                const value = s.line.values[nearestSample(s.line.times, time)]
                const shown = s.line.format(value)
                return [{
                    slot, label: s.label,
                    y: 100 - (value - g.low) / (g.high - g.low) * 100,
                    value: `${shown.value} ${shown.unit}`.trim(),
                }]
            }),
        }
    }
}
