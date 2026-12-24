import { clone, FakeConfig, FakeWindow, request } from './fakes'

const variable = (key: string, value: string) => ({ key, value, enabled: true, secret: false })
const response = { status: 200, statusText: 'OK', headers: {}, body: 'x', size: 1, time: 1 }

describe('what another window saved', () => {
    it('is seen, and kept by the next change here', () => {
        const window = new FakeWindow(new FakeConfig({ environments: [{ id: 'dev', name: 'dev', variables: [variable('a', '1')] }] }))
        const { config, env, cookies, history } = window
        config.changeElsewhere(c => {
            c.environments.push({ id: 'prod', name: 'prod', variables: [] })
            c.environments[0].variables[0].value = '2'
            c.cookies.push({ id: 'c1', domain: 'a.test', name: 'sid', value: '1', enabled: true, secure: false })
            c.history.push({ id: 'h1', timestamp: 1, method: 'GET', url: 'https://a.test', status: 200, statusText: '', time: 1, size: 1, options: request() })
        })
        expect(env.environments.map(e => e.name)).toEqual(['dev', 'prod'])
        expect(cookies.headerFor(new URL('https://a.test/'))).toBe('sid=1')

        env.update({ ...env.environments[1], name: 'live' })
        cookies.received(new URL('https://b.test/'), ['x=2'])
        history.record(request({ url: 'https://b.test' }), response)
        expect(config.store.apiClient.environments).toMatchObject([
            { id: 'dev', variables: [{ value: '2' }] }, { id: 'prod', name: 'live' },
        ])
        expect(config.store.apiClient.cookies.map((c: any) => c.name)).toEqual(['sid', 'x'])
        expect(config.store.apiClient.history.map((h: any) => h.url)).toEqual(['https://b.test', 'https://a.test'])
    })

    it('doesn\'t switch this window to another environment', () => {
        const { config, env } = new FakeWindow(new FakeConfig({
            environments: [{ id: 'dev', name: 'dev', variables: [] }, { id: 'prod', name: 'prod', variables: [] }], activeEnvironmentId: 'dev',
        }))
        config.changeElsewhere(c => { c.activeEnvironmentId = 'prod' })
        expect(env.active?.name).toBe('dev')
    })

    it('can have deleted the environment in use: variables then go to the global one', () => {
        const { config, env } = new FakeWindow(new FakeConfig({
            environments: [{ id: 'dev', name: 'dev', variables: [] }], activeEnvironmentId: 'dev',
        }))
        config.changeElsewhere(c => { c.environments = [] })
        env.setVariable('token', 'abc')
        expect(env.substitute('{{token}}')).toBe('abc')
        expect(config.store.apiClient.environments).toMatchObject([{ id: 'global' }])
    })
})

it('reading what is stored changes and saves nothing', () => {
    // As an older version saved it.
    const stored = {
        collections: [{ id: 'c', name: 'Team', requests: [{ id: 'r', name: 'one', options: request({ proxy: 'http://me:pw@corp:3128' }) }] }],
        environments: [{ id: 'global', name: 'Global', variables: [variable('token', 'abc')] }],
        cookies: [{ id: 'c1', domain: 'a.test', name: 'sid', value: '1', enabled: true, secure: false }],
        history: [{ id: 'h1', timestamp: 1, method: 'GET', url: 'https://a.test', status: 200, statusText: '', time: 1, size: 1, options: request() }],
    }
    const window = new FakeWindow(new FakeConfig(stored))
    const tab = window.openTab()
    tab.loadRequest(tab.collections[0].requests[0])
    expect(tab.proxy).toBe('http://me:pw@corp:3128')
    expect(window.history.entries).toHaveLength(1)
    expect(window.env.substitute('{{token}}')).toBe('abc')
    expect(window.config.store.apiClient).toEqual(clone(stored))
    expect(window.config.saves).toBe(0)
})

describe('collections', () => {
    const team = { id: 'c', name: 'Team', requests: [], folders: [] }
    const names = (window: FakeWindow) => window.config.store.apiClient.collections.map((c: any) => [c.name, ...c.requests.map((r: any) => r.name)])
    const save = (tab: any, name: string) => {
        tab.pendingSaveName = name
        tab.confirmSaveToCollection(tab.collections[0])
    }

    it('keep what two tabs save', () => {
        const window = new FakeWindow()
        const a: any = window.openTab()
        a.newCollectionName = 'Team'
        a.createCollection()
        const b = window.openTab()
        save(a, 'from tab A')
        save(b, 'from tab B')
        expect(names(window)).toEqual([['Team', 'from tab A', 'from tab B']])
        expect(a.collections).toEqual(b.collections)
    })

    it('keep what another window saves', () => {
        const window = new FakeWindow(new FakeConfig({ collections: [team] }))
        const tab = window.openTab()
        tab.savingToCollection = tab.collections[0]
        window.config.changeElsewhere(c => c.collections[0].requests.push({ id: 'r1', name: 'from window 2', options: request() }))
        // The form for the name is still open.
        expect(tab.savingToCollection).toBe(tab.collections[0])
        expect(tab.folderedRequests(tab.collections[0])[0].requests).toHaveLength(1)
        save(tab, 'from window 1')
        expect(names(window)).toEqual([['Team', 'from window 2', 'from window 1']])
    })

    it('aren\'t followed by a closed tab', () => {
        const window = new FakeWindow(new FakeConfig({ collections: [team] }))
        const tab = window.openTab()
        const before = tab.collections
        tab.ngOnDestroy()
        window.config.changeElsewhere(() => null)
        expect(tab.collections).toBe(before)
    })
})
