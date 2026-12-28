import { Injectable } from '@angular/core'
import { NotificationsService } from 'tlink-core'
import { Dashboard, DashboardTile } from '../api'
import { thresholdText, tileTitle } from '../util/tileData'

export interface TileAlert {
    dashboard: Dashboard
    tile: DashboardTile
    /** The series, of a tile that shows several. */
    path: string
    /** As shown: "9.10 Gbps". */
    value: string
    /** Brings the dashboard to the front. */
    show: () => void
}

/** The same dashboard in two tabs notices the same value twice. */
const SAME_MOMENT_MS = 5000

/**
 * Tells the user about a value beyond its threshold: in the app while its
 * window has the focus, else with a notification of the system. At most once
 * per cooldown for each series, so a value that goes back and forth doesn't
 * make a storm of them.
 */
@Injectable({ providedIn: 'root' })
export class DashboardAlertService {
    private readonly lastFired = new Map<string, number>()

    constructor (private readonly notifications: NotificationsService) { }

    /** False when it is too soon after the last one: ask again while the value stays beyond its threshold. */
    fire (alert: TileAlert, now = Date.now()): boolean {
        const { dashboard, tile, path, value, show } = alert
        const { threshold } = tile
        if (!threshold || threshold.notify === false) { return true }
        const key = JSON.stringify([dashboard.id, tile.id, path])
        const since = now - (this.lastFired.get(key) ?? -Infinity)
        if (since < SAME_MOMENT_MS) { return true }
        if (since < Math.max(1, threshold.cooldownSec ?? 60) * 1000) { return false }
        this.lastFired.set(key, now)

        const title = `${dashboard.name}: ${tileTitle(tile.path === path ? tile : { path })}`
        const body = `${value} (${threshold.severity ?? 'warning'}: ${thresholdText(threshold)})`
        if (document.hasFocus()) {
            this.notifications.actionable(body, title, show)
            return true
        }
        try {
            const note = new Notification(title, { body })
            note.addEventListener('click', () => {
                window.focus()
                show()
            })
        } catch {
            // Not allowed: at least it is there when the user looks at the window next time.
            this.notifications.actionable(body, title, show)
        }
        return true
    }
}
