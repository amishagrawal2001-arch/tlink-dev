/* eslint-disable @typescript-eslint/explicit-module-boundary-types */
import { Component, OnInit } from '@angular/core'
import { ProfileSettingsComponent, NotificationsService, withoutCredentials } from 'tlink-core'
import { CollectorProfile } from '../api'
import { CollectorHistoryRetentionService } from '../services/historyRetention.service'
import { INFLUX_DEFAULT_HOST, INFLUX_DEFAULT_PORT, influxListenAddress } from '../services/influx.service'
import { SNMP_DEFAULT_COMMUNITY, SNMP_DEFAULT_PORT } from '../services/snmp.service'
import { SNMP_SUBTREES } from '../services/snmpNames'
import { metricsUrl } from '../services/prometheus.service'

/** The form of a collector profile: its source, that source's own settings, and how long values are kept. */
@Component({
    standalone: false,
    templateUrl: './collectorProfileSettings.component.pug',
    styleUrls: ['./collectorProfileSettings.component.scss'],
})
export class CollectorProfileSettingsComponent implements ProfileSettingsComponent<CollectorProfile>, OnInit {
    profile: CollectorProfile

    /**
     * On-disk history usage for this profile — refreshed on init and
     * after any Clear. Null while pending, zero fileCount when
     * retention is disabled or no data recorded yet. Same shape as
     * the gNMI profile settings panel so the UX reads identically.
     */
    historySize: { totalBytes: number; fileCount: number; oldestDate: string | null } | null = null

    /** Subtree names the SNMP tab's "What to walk" accepts. */
    readonly subtreeNames = Object.keys(SNMP_SUBTREES).join(', ')

    /** Two-step confirmation for Clear (first click flips to "Really?"). */
    clearHistoryConfirming = false
    private clearConfirmTimer: ReturnType<typeof setTimeout> | null = null

    constructor (
        private notifications: NotificationsService,
        private retention: CollectorHistoryRetentionService,
    ) { }

    ngOnInit (): void {
        this.refreshHistorySize()
    }

    /**
     * Fill mock defaults when the user picks 'mock' with an empty
     * mock config, so switching source types doesn't leave the form
     * missing required fields.
     */
    onSourceChange (): void {
        if (this.profile.options.source === 'mock' && !this.profile.options.mock) {
            this.profile.options.mock = { hostCount: 5, scenario: 'idle' }
        }
        if (this.profile.options.source === 'influx') {
            this.profile.options.listenHost ||= INFLUX_DEFAULT_HOST
            this.profile.options.listenPort ||= INFLUX_DEFAULT_PORT
        }
        if (this.profile.options.source === 'snmp') {
            this.profile.options.snmpPort ||= SNMP_DEFAULT_PORT
            this.profile.options.snmpCommunity ||= SNMP_DEFAULT_COMMUNITY
        }
    }

    /** A login in the URL (`user:password@`) moves to its own fields, which are kept encrypted. */
    takeLoginFromUrl (): void {
        const o = this.profile.options
        const bare = withoutCredentials(o.url ?? '')
        if (bare === (o.url ?? '')) { return }
        try {
            const { username, password } = metricsUrl(o.url)
            const login = [decodeURIComponent(username), decodeURIComponent(password)]
            o.username = o.username ?? '' ? o.username : login[0]
            o.password = o.password ?? '' ? o.password : login[1]
            o.url = bare
        } catch { /* The tab says what is wrong with it. */ }
    }

    // ─── InfluxDB listener ──────────────────────────────────────────

    /** True when the listen address isn't loopback-only. */
    get listensBeyondThisComputer (): boolean {
        const { host } = influxListenAddress(this.profile)
        return !['127.0.0.1', 'localhost', '::1'].includes(host)
    }

    /**
     * The telegraf.conf output that writes here. The token itself is
     * never echoed; a placeholder marks where it goes.
     */
    get telegrafSnippet (): string {
        const { host, port } = influxListenAddress(this.profile)
        const reachable = ['0.0.0.0', '::'].includes(host) ? '<this-computer>' : host.includes(':') ? `[${host}]` : host
        const lines = [
            '[[outputs.influxdb]]',
            `  urls = ["http://${reachable}:${port}"]`,
            '  skip_database_creation = true',
        ]
        if (this.profile.options.listenToken) {
            lines.push('  username = "telegraf"', '  password = "<your token>"')
        }
        return lines.join('\n')
    }

    // ─── On-disk history retention ──────────────────────────────────

    refreshHistorySize (): void {
        this.historySize = this.retention.sizeOf(this.profile)
    }

    /**
     * Two-step Clear — first click flips the button to a "Really?"
     * state that auto-reverts after 3 s. Second click within that
     * window performs the delete. Avoids a stray click nuking days
     * of retained data; matches the gNMI profile settings UX.
     */
    clearHistory (): void {
        if (!this.clearHistoryConfirming) {
            this.clearHistoryConfirming = true
            this.clearConfirmTimer = setTimeout(() => {
                this.clearHistoryConfirming = false
                this.clearConfirmTimer = null
            }, 3000)
            return
        }
        if (this.clearConfirmTimer) {
            clearTimeout(this.clearConfirmTimer)
            this.clearConfirmTimer = null
        }
        this.clearHistoryConfirming = false
        const removed = this.retention.clearAll(this.profile)
        this.refreshHistorySize()
        if (removed > 0) {
            this.notifications.info(`Cleared ${removed} history file${removed === 1 ? '' : 's'}`)
        } else {
            this.notifications.info('No retained history to clear')
        }
    }

    /**
     * Format a byte count as a compact human string (KB / MB / GB).
     * Mirrors the formatter in gnmiProfileSettings so the two panels
     * display sizes identically.
     */
    formatSize (bytes: number): string {
        if (bytes < 1024) { return `${bytes} B` }
        const units = ['KB', 'MB', 'GB', 'TB']
        let v = bytes / 1024
        let i = 0
        while (v >= 1024 && i < units.length - 1) { v /= 1024; i += 1 }
        const digits = v >= 100 ? 0 : v >= 10 ? 1 : 2
        return `${v.toFixed(digits)} ${units[i]}`
    }
}
