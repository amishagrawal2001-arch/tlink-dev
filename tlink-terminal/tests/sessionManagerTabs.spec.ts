// The Session Manager's own methods, on made-up tabs and profiles.
jest.mock('tlink-settings', () => ({}), { virtual: true })
jest.mock('@ng-bootstrap/ng-bootstrap', () => ({}))
jest.mock('@angular/cdk/drag-drop', () => ({}))
jest.mock('../src/api/baseTerminalTab.component', () => ({ BaseTerminalTabComponent: class {} }))

import { BaseTerminalTabComponent } from '../src/api/baseTerminalTab.component'
import { SessionManagerTabComponent } from '../src/components/sessionManagerTab.component'

const DEFAULTS: Record<string, any> = {
    ssh: { port: 22, user: 'root', jumpHost: null, proxyCommand: null },
    telnet: { port: 23 },
    serial: { baudrate: null },
    local: {},
}

const full = (profile: any) => ({ ...profile, id: profile.id ?? '', options: { ...DEFAULTS[profile.type], ...profile.options } })

const profile = (id: string|undefined, name: string, options: any, type = 'ssh') => ({ id, name, type, options })

const tab = (title: string, tabProfile: any) => Object.assign(Object.create((BaseTerminalTabComponent as any).prototype), { title, profile: tabProfile && full(tabProfile) })

function manager (tabs: any[]) {
    const opened: any[] = []
    const focused: any[] = []
    const sessionManager = Object.assign(Object.create((SessionManagerTabComponent as any).prototype), {
        app: { tabs, getParentTab: () => null, selectTab: (x: any) => focused.push(x) },
        profiles: {
            getConfigProxyForProfile: full,
            openNewTabForProfile: async (x: any) => opened.push(x),
        },
        selectedProfileIds: new Set(),
        selectedGroupIds: new Set(),
        filterText: '',
        profileGroups: [],
        connectionIdByTab: new WeakMap(),
    })
    return { sessionManager, opened, focused }
}

/** Double-clicks a profile: the tab it goes to, or 'new connection'. */
async function open (tabs: any[], clicked: any) {
    const { sessionManager, opened, focused } = manager(tabs)
    await sessionManager.openProfile(clicked)
    expect(opened.length + focused.length).toBe(1)
    return focused[0]?.title ?? 'new connection'
}

/** Clicks a profile once: the tab it goes to, if any. */
function select (tabs: any[], clicked: any) {
    const { sessionManager, opened, focused } = manager(tabs)
    sessionManager.selectProfile(clicked, {})
    expect(opened).toHaveLength(0)
    return focused[0]?.title ?? 'stays here'
}

describe('Session Manager: which tab a profile goes to', () => {
    const leaf1 = profile('a', 'leaf1', { host: '192.0.2.1', user: 'admin' })
    const leaf10 = profile('b', 'leaf10', { host: '192.0.2.10', user: 'admin' })

    test('leaf1 is not leaf10', async () => {
        const tabs = [tab('SSH: admin@leaf10 [1m]', leaf10)]
        expect(await open(tabs, leaf1)).toBe('new connection')
        expect(select(tabs, leaf1)).toBe('stays here')
    })

    test('its own tab is found, wherever it is in the bar', async () => {
        const tabs = [tab('leaf10', leaf10), tab('something the shell set', leaf1)]
        expect(await open(tabs, leaf1)).toBe('something the shell set')
        expect(select(tabs, leaf1)).toBe('something the shell set')
    })

    test('an address in a title is not a match either', async () => {
        const byAddress = profile('a', '192.0.2.1', { host: '192.0.2.1' })
        expect(await open([tab('admin@192.0.2.10', leaf10)], byAddress)).toBe('new connection')
        expect(await open([tab('leaf1 console', undefined)], leaf1)).toBe('new connection')
    })

    test('the same name on two sites is two devices', async () => {
        const siteB = profile('c', 'leaf1', { host: '198.51.100.1', user: 'admin' })
        expect(await open([tab('leaf1', siteB)], leaf1)).toBe('new connection')
    })

    test('the same host on another port is another device', async () => {
        const lab1 = profile('a', 'lab-1', { host: '127.0.0.1', port: 2201 })
        const lab2 = profile('b', 'lab-2', { host: '127.0.0.1', port: 2202 })
        expect(await open([tab('lab-1', lab1)], lab2)).toBe('new connection')
        const quick = profile(undefined, '127.0.0.1:2201', { host: '127.0.0.1', port: 2201 })
        expect(await open([tab('quick', quick)], lab2)).toBe('new connection')
        expect(await open([tab('quick', quick)], lab1)).toBe('quick')
    })

    test('a quick-connect tab to the same device counts, defaults included', async () => {
        const quick = profile(undefined, 'root@lab-spine-1', { host: 'Lab-Spine-1', port: 22, user: 'root' })
        expect(await open([tab('quick', quick)], profile('a', 'spine', { host: 'lab-spine-1' }))).toBe('quick')
        expect(await open([tab('quick', quick)], profile('a', 'spine', { host: 'lab-spine-1', user: 'admin' }))).toBe('new connection')
    })

    test('the same address behind another jump host is another device', async () => {
        const quick = profile(undefined, '192.0.2.1', { host: '192.0.2.1', user: 'admin' })
        const viaJump = profile('a', 'leaf1', { host: '192.0.2.1', user: 'admin', jumpHost: 'lab-b' })
        expect(await open([tab('quick', quick)], viaJump)).toBe('new connection')
        expect(await open([tab('site A', profile('b', 'leaf1', { host: '192.0.2.1', user: 'admin', jumpHost: 'lab-a' }))], viaJump)).toBe('new connection')
    })

    test('SSH and telnet to one host are not the same', async () => {
        const quick = profile(undefined, '192.0.2.1', { host: '192.0.2.1', port: 22, user: 'root' }, 'telnet')
        expect(await open([tab('quick', quick)], profile('a', 'leaf1', { host: '192.0.2.1' }))).toBe('new connection')
    })

    test('serial ports', async () => {
        const quick = profile(undefined, '/dev/tty.usbserial-1', { port: '/dev/tty.usbserial-1' }, 'serial')
        expect(await open([tab('quick', quick)], profile('a', 'console', { port: '/dev/tty.usbserial-1' }, 'serial'))).toBe('quick')
        expect(await open([tab('quick', quick)], profile('a', 'console', { port: '/dev/tty.usbserial-2' }, 'serial'))).toBe('new connection')
    })

    test('local shells are only matched by their profile', async () => {
        const zsh = profile('local:zsh', 'zsh', { command: '/bin/zsh' }, 'local')
        const fish = profile('local:fish', 'fish', { command: '/usr/bin/fish' }, 'local')
        expect(await open([tab('fish', fish)], zsh)).toBe('new connection')
        expect(await open([tab('some shell', profile(undefined, '', {}, 'local'))], zsh)).toBe('new connection')
        expect(await open([tab('fish', fish), tab('~/zsh', zsh)], zsh)).toBe('~/zsh')
    })
})
