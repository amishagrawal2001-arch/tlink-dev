import { RecentProfiles } from '../src/recentProfiles'

/** A profile as in the list, with a password that must not be stored. */
const profile = (id: string, options: Record<string, unknown> = { host: `${id}.test`, password: 'made-up' }): any =>
    ({ id, type: 'ssh', name: id, group: 'lab', options })

function setUp (stored?: unknown) {
    const items = new Map<string, string>(stored === undefined ? [] : [['recentProfiles', typeof stored === 'string' ? stored : JSON.stringify(stored)]])
    const saved: any[] = []
    const recent = new RecentProfiles({
        getItem: key => items.get(key) ?? null,
        setItem: (key, value) => { items.set(key, value) },
        removeItem: key => { items.delete(key) },
    }, () => ['password', 'scripts'], () => saved)
    return { recent, saved, text: () => items.get('recentProfiles') }
}

describe('recent profiles', () => {
    it('are stored without their secrets, and come back with those of the saved profile', () => {
        const { recent, saved, text } = setUp()
        const leaf = profile('leaf', { host: 'leaf.test', password: 'made-up', scripts: [{ expect: 'Password:', send: 'made-up' }] })
        recent.add(leaf, 5)
        expect(text()).toContain('leaf.test')
        expect(text()).not.toContain('made-up')
        // The open tab still uses this one
        expect(leaf.options.password).toBe('made-up')
        saved.push(profile('leaf', { host: 'leaf.test', password: 'changed since' }))
        expect(recent.list(5)[0].options).toEqual({ host: 'leaf.test', password: 'changed since' })
        expect(text()).not.toContain('changed since')
    })

    it('of a quick connection come back without a password', () => {
        const { recent } = setUp()
        recent.add({ ...profile('x'), id: undefined }, 5)
        expect(recent.list(5)[0].options).toEqual({ host: 'x.test' })
    })

    it('drops the secrets an older version stored', () => {
        const { recent, text } = setUp([profile('a'), profile('b')])
        recent.dropStoredSecrets()
        expect(text()).not.toContain('made-up')
        expect(recent.list(5).map(p => p.name)).toEqual(['a', 'b'])
        const empty = setUp()
        empty.recent.dropStoredSecrets()
        expect(empty.text()).toBeUndefined()
    })

    it('keeps the last ones, each once', () => {
        const { recent } = setUp()
        for (const id of ['a', 'b', 'c', 'a']) {
            recent.add(profile(id), 2)
        }
        expect(recent.list(5).map(p => p.name)).toEqual(['a', 'c'])
        expect(recent.list(1).map(p => p.name)).toEqual(['a'])
        recent.add(profile('d'), 0)
        expect(recent.list(5)).toEqual([])
        recent.clear()
        expect(recent.list(5)).toEqual([])
    })

    it('starts over when the stored list can\'t be read', () => {
        for (const broken of ['{', '"x"', 'null']) {
            const { recent } = setUp(broken)
            expect(recent.list(5)).toEqual([])
            recent.add(profile('a'), 5)
            expect(recent.list(5)).toHaveLength(1)
        }
    })
})
