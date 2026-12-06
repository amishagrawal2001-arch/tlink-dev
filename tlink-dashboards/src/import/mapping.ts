import { Dashboard, DashboardSourceRef } from '../api'

/** A profile an imported dashboard uses that isn't on this machine. */
export interface MissingSource {
    kind: DashboardSourceRef['kind']
    profileId: string
    /** How many of the dashboard's tiles use it. */
    tiles: number
}

export function mappingKey (source: DashboardSourceRef): string {
    return `${source.kind}:${source.profileId}`
}

/** The profiles a dashboard's tiles use that aren't on this machine, once each. */
export function missingSources (dashboard: Dashboard, localProfileIds: Record<DashboardSourceRef['kind'], Iterable<string>>): MissingSource[] {
    const local = {
        gnmi: new Set(localProfileIds.gnmi),
        collector: new Set(localProfileIds.collector),
    }
    const missing = new Map<string, MissingSource>()
    for (const tile of dashboard.tiles) {
        if (local[tile.source.kind].has(tile.source.profileId)) {
            continue
        }
        const key = mappingKey(tile.source)
        const entry = missing.get(key) ?? { kind: tile.source.kind, profileId: tile.source.profileId, tiles: 0 }
        entry.tiles += 1
        missing.set(key, entry)
    }
    return [...missing.values()]
}

/**
 * The dashboard with each mapped profile (key: `mappingKey`) replaced by the chosen local one
 * (unmapped tiles keep theirs and show "profile not found" until re-pointed).
 * Returns a copy; the input is unchanged.
 */
export function applyProfileMapping (dashboard: Dashboard, mapping: Record<string, string>): Dashboard {
    return {
        ...dashboard,
        tiles: dashboard.tiles.map(tile => {
            const replacement = mapping[mappingKey(tile.source)]
            return replacement ? { ...tile, source: { ...tile.source, profileId: replacement } } : tile
        }),
    }
}
