import { Dashboard, DashboardTile } from '../src/api'
import { applyProfileMapping, mappingKey, missingSources } from '../src/import/mapping'

function tile (id: string, kind: 'gnmi' | 'collector', profileId: string): DashboardTile {
    return { id, type: 'value', path: `/p/${id}`, source: { kind, profileId } }
}

const dashboard: Dashboard = {
    id: 'core',
    name: 'Core routers',
    tiles: [
        tile('cpu', 'gnmi', 'gnmi-r1'),
        tile('mem', 'gnmi', 'gnmi-r1'),
        tile('bgp', 'gnmi', 'gnmi-here'),
        tile('scrape', 'collector', 'prom-a'),
    ],
} as Dashboard

describe('missingSources', () => {
    it('lists each profile that isn\'t here once, with how many tiles use it', () => {
        expect(missingSources(dashboard, { gnmi: ['gnmi-here'], collector: [] })).toEqual([
            { kind: 'gnmi', profileId: 'gnmi-r1', tiles: 2 },
            { kind: 'collector', profileId: 'prom-a', tiles: 1 },
        ])
    })

    it('matches by kind: a collector profile with the same id doesn\'t count for gNMI', () => {
        expect(missingSources(dashboard, { gnmi: ['gnmi-here', 'gnmi-r1'], collector: ['gnmi-r1'] }).map(m => m.profileId)).toEqual(['prom-a'])
    })
})

describe('applyProfileMapping', () => {
    it('re-points mapped tiles to the chosen local profile and leaves the rest', () => {
        const mapped = applyProfileMapping(dashboard, { [mappingKey({ kind: 'gnmi', profileId: 'gnmi-r1' })]: 'local-r1' })
        expect(mapped.tiles.map(t => `${t.id}:${t.source.profileId}`)).toEqual(['cpu:local-r1', 'mem:local-r1', 'bgp:gnmi-here', 'scrape:prom-a'])
    })

    it('doesn\'t change the dashboard it was given', () => {
        applyProfileMapping(dashboard, { 'gnmi:gnmi-r1': 'local-r1' })
        expect(dashboard.tiles[0].source.profileId).toBe('gnmi-r1')
    })

    it('keys are per kind', () => {
        const mapped = applyProfileMapping(dashboard, { 'gnmi:prom-a': 'wrong-kind' })
        expect(mapped.tiles[3].source.profileId).toBe('prom-a')
    })
})
