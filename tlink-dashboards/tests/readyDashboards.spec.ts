import { isCounterPath } from 'tlink-core'
import { buildExport } from '../src/import/export'
import { validateDashboardExport } from '../src/import/schema'
import { READY_DASHBOARDS, dashboardFrom, fits, isTemplateFor, likelyDevice } from '../src/ready/readyDashboards'
import { normalizeDashboard, orderTiles } from '../src/util/layout'

const as = { id: 'd1', name: 'lab-spine-1', title: (text: string) => text.toUpperCase() }
const find = (id: string) => READY_DASHBOARDS.find(r => r.id === id)!
const device = (options: { vendor?: string, source?: string }, type = 'gnmi') => ({ id: 'p1', type, name: 'lab-spine-1', options })

test.each(READY_DASHBOARDS.flatMap(r => (r.kind === 'gnmi' ? ['juniper-junos', 'nokia-srlinux'] : ['']).map(v => [r.id, v] as const)))('%s is a complete dashboard (%s)', (id, vendor) => {
    const ready = find(id)
    const made = dashboardFrom(ready, device({ vendor, source: ready.source }, ready.kind), as)
    expect(made).toMatchObject({ id: 'd1', name: 'lab-spine-1' })
    // It can be exported and imported like one made by hand.
    const file = buildExport(made)
    expect(validateDashboardExport(file)).toEqual({ ok: true, value: file })
    // Every tile has a place, in the order of the list, without holes in the grid.
    const { tiles } = normalizeDashboard(made)
    expect(orderTiles(tiles).map(t => t.title)).toEqual(tiles.map(t => t.title))
    const cells = tiles.reduce((sum, t) => sum + (t.w ?? 1) * (t.h ?? 1), 0)
    const rows = Math.max(...tiles.map(t => t.row! + (t.h ?? 1)))
    expect(rows * 3 - cells).toBeLessThan(3)
    expect(new Set(tiles.map(t => t.id)).size).toBe(tiles.length)
    for (const t of tiles) {
        expect(t.source).toMatchObject({ kind: ready.kind, profileId: 'p1' })
        expect(t.path).toMatch(vendor === 'nokia-srlinux' ? /^\/(interface|platform|network-instance)\// : /^\/(interfaces|components|system|network-instances|snmp|prometheus|mock)\//)
        // An average is only for rates, and none of them opens messages.
        if (t.averageSec) { expect(isCounterPath(t.path)).toBe(true) }
        if (t.threshold) { expect(t.threshold.notify).toBe(false) }
    }
})

test('a device without a value goes without its tile', () => {
    const titles = (vendor: string) => dashboardFrom(find('hardware'), device({ vendor }), as).tiles.map(t => t.title)
    expect(titles('arista')).toContain('POWER SUPPLY OUTPUT')
    expect(titles('nokia-srlinux')).not.toContain('POWER SUPPLY OUTPUT')
    const errors = (vendor?: string) => dashboardFrom(find('ports'), device({ vendor }), as).tiles.map(t => t.title)
    // Junos sends 0 for it, whatever the port has counted.
    expect(errors('juniper-junos')).not.toContain('FRAMES WITH A BAD CHECKSUM')
    expect([errors('arista'), errors(), errors('nokia-srlinux')].every(e => e.includes('FRAMES WITH A BAD CHECKSUM'))).toBe(true)
})

test('starts with the device of the newest dashboard', () => {
    const [a, b] = [{ id: 'a' }, { id: 'b' }]
    const of = (...ids: string[]) => ({ tiles: ids.map(profileId => ({ source: { kind: 'gnmi' as const, profileId } })) as any })
    expect(likelyDevice([a], [])).toBe(a)
    expect(likelyDevice([a, b], [])).toBe(null)
    expect(likelyDevice([a, b], [of('a'), of('b')])).toBe(b)
    // One for something else, or for a device that is gone, says nothing.
    expect(likelyDevice([a, b], [of('b'), of('a', 'a'), of('snmp'), of()])).toBe(a)
    expect(likelyDevice([a, b], [of('gone')])).toBe(null)
})

test('fits devices of its kind and source', () => {
    expect(fits(find('switch'), device({ vendor: 'arista' }))).toBe(true)
    expect(fits(find('switch'), device({}, 'ssh'))).toBe(false)
    expect(fits(find('snmp'), device({ source: 'snmp' }, 'collector'))).toBe(true)
    expect(fits(find('snmp'), device({ source: 'prometheus' }, 'collector'))).toBe(false)
    // A profile only has what differs from the defaults.
    expect(fits(find('sample'), device({}, 'collector'))).toBe(true)
})

test('knows the profiles to add a device with', () => {
    expect(['gnmi:ready-junos', 'gnmi:template', 'collector:snmp-template'].map(id => isTemplateFor(find('switch'), id))).toEqual([true, true, false])
    expect(isTemplateFor(find('snmp'), 'collector:snmp-template')).toBe(true)
})
