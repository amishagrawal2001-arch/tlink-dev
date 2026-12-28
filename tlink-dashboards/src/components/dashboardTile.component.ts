import { ChangeDetectionStrategy, Component, EventEmitter, Input, Output } from '@angular/core'
import { GraphCard } from 'tlink-core'
import { DashboardTile } from '../api'
import { TileData, tileTitle } from '../util/tileData'

/** One tile: a value, with a line or a chart, or what keeps it from showing one. */
@Component({
    selector: 'dashboard-tile',
    templateUrl: './dashboardTile.component.pug',
    styleUrls: ['./dashboardTile.component.scss'],
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class DashboardTileComponent {
    @Input() tile!: DashboardTile
    @Input() data!: TileData
    @Output() retry = new EventEmitter<void>()
    /** The path of the one series to show from now on. */
    @Output() choose = new EventEmitter<string>()
    @Output() enlarge = new EventEmitter<void>()

    filter = ''

    get title (): string {
        return tileTitle(this.tile)
    }

    get hasChart (): boolean {
        return !!this.data.series.length || this.tile.type !== 'value' && !!this.data.card?.line.values.length
    }

    get choices (): GraphCard[] {
        const wanted = this.filter.trim().toLowerCase()
        return wanted ? this.data.choices.filter(c => c.label.toLowerCase().includes(wanted) || c.path.toLowerCase().includes(wanted)) : this.data.choices
    }

    trackPath (_: number, card: GraphCard): string {
        return card.path
    }
}
