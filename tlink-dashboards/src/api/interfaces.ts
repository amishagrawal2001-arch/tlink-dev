/**
 * A named dashboard — a set of telemetry tiles rendered side-by-side.
 * Lives in the app-wide config at `config.dashboards[]`. Open via the
 * dashboards toolbar button or (future) the dashboard editor UI.
 */
export interface Dashboard {
    /** Stable id referenced by tab inputs and toolbar options. */
    id: string
    /** User-visible name, shown as the tab title. */
    name: string
    /** Tiles rendered sequentially in a 3-column grid (M4.1). */
    tiles: DashboardTile[]
}

/** One tile on a dashboard. Without a place in the grid it gets one when it is shown. */
export interface DashboardTile {
    /** Stable id unique within a dashboard. */
    id: string
    /** Only the value, the value with a small line, a chart, or the names and values of all it finds. */
    type: 'value' | 'sparkline' | 'chart' | 'list'
    /** Without one, the tile is named after its path. */
    title?: string
    /** Which profile + plugin provides the data for this tile. */
    source: DashboardSourceRef
    /** Metric path on that source. One that leaves out which interface (or CPU, …) shows them all, or a choice. */
    path: string
    /**
     * Which to show when there are more than fit: those with the highest (or
     * lowest) values of the time shown. Without it the user picks one.
     */
    pick?: 'highest' | 'lowest'
    /** Whether a counter is shown as its rate (`auto`), the default. */
    display?: 'auto' | 'value' | 'rate'
    /** Seconds a rate is the average of; without it, from sample to sample. */
    averageSec?: number
    /** 0-indexed column on the 3-column grid. */
    col?: number
    /** 0-indexed row. */
    row?: number
    /** Width in grid cells. Defaults to 1. */
    w?: number
    /** Height in grid cells. Defaults to 1. */
    h?: number
    /**
     * Optional threshold predicate — when the latest numeric sample
     * satisfies it, the tile lights up (border + badge) and (if
     * `notify`) fires an in-app toast or OS notification.
     */
    threshold?: TileThreshold
}

/**
 * A single-op predicate against a tile's latest numeric sample.
 * Non-numeric samples (gnmi string labels, etc.) are skipped silently.
 */
export interface TileThreshold {
    /** Comparison operator applied as `(latest op value)`. */
    op: '>' | '>=' | '<' | '<=' | '=='
    /** What the value shown is compared with, in its unit without a prefix: 8e9 for 8 Gbps. */
    value: number
    /** Drives the badge/border color and notification tag. Default 'warning'. */
    severity?: 'info' | 'warning' | 'critical'
    /** Fire in-app toast + native OS notification on 0→1 crossing. Default true. */
    notify?: boolean
    /** Minimum seconds between notifications for the same tile while active. Default 60. */
    cooldownSec?: number
}

/** Number of columns on a dashboard grid. */
export const DASHBOARD_GRID_COLS = 3

/**
 * Top-level JSON envelope written by `buildExport()` and consumed by
 * the import flow. The format version lets future shape changes land
 * without breaking older exports — `migrate()` upgrades any supported
 * version to the current one before the preview modal opens.
 *
 * Privacy posture: this envelope deliberately omits credentials,
 * bearer tokens, and keychain refs. Dashboards reference profiles by
 * id only (`DashboardSourceRef`), and profiles themselves (with their
 * secrets) are NOT serialized here. `exportedBy` is optional and only
 * written when the caller supplies it.
 */
export interface DashboardExportV1 {
    tlinkDashboardFormat: 1
    /** ISO-8601 timestamp recorded at `buildExport()` call time. */
    exportedAt: string
    /** Caller-supplied identifier. Omitted if absent — never auto-filled. */
    exportedBy?: string
    /** The serialized dashboard. Round-trips every optional field. */
    dashboard: Dashboard
}

/** Current exported shape. Keep in sync with the latest `DashboardExportVn`. */
// eslint-disable-next-line @typescript-eslint/no-type-alias -- part of the plugin's API
export type DashboardExport = DashboardExportV1

/**
 * Union over every supported input version. `migrate()` walks this
 * union up to the latest shape. Add `| DashboardExportV2` when v2 lands.
 */
// eslint-disable-next-line @typescript-eslint/no-type-alias -- part of the plugin's API
export type DashboardExportAny = DashboardExportV1

/**
 * Reference to a data source for a tile. The profile id matches an
 * existing `GnmiProfile.id` or `CollectorProfile.id` registered with
 * ProfilesService.
 */
export interface DashboardSourceRef {
    /** Which plugin owns the referenced profile. */
    kind: 'gnmi' | 'collector'
    /** Profile id on that plugin. */
    profileId: string
    /** gNMI only: how often the device sends the value. Defaults to 10 s. */
    sampleIntervalSec?: number
}
