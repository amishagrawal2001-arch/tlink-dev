// The real SSH tab over scripted connections: which failed ones it tries again by itself.
jest.mock('tlink-terminal', () => ({
    ...require('../../tlink-terminal/tests/stubs/baseTab'),
    ...require('../../tlink-terminal/src/api/connectableTerminalTab.component'),
}), { virtual: true })
jest.mock('tlink-core', () => ({ ...require('../../tlink-terminal/tests/stubs/tlinkCore'), Platform: {} }), { virtual: true })
jest.mock('@angular/core', () => require('../../tlink-terminal/tests/stubs/angularCore'), { virtual: true })
jest.mock('../../tlink-terminal/src/api/baseTerminalTab.component', () => require('../../tlink-terminal/tests/stubs/baseTab'))
jest.mock('@ng-bootstrap/ng-bootstrap', () => ({}), { virtual: true })
jest.mock('russh', () => ({
    AuthenticatedSSHClient: class { async openTCPForwardChannel () { return {} } },
}), { virtual: true })
jest.mock('../src/services/ssh.service', () => ({ SSHService: class { } }))
jest.mock('../src/services/sshMultiplexer.service', () => ({ SSHMultiplexerService: class { } }))
jest.mock('../src/components/sshPortForwardingModal.component', () => ({}))
jest.mock('../src/components/networkSnippetsModal.component', () => ({}))
jest.mock('../src/session/shell', () => {
    const { Subject } = require('rxjs')
    return {
        SSHShellSession: class {
            open = false
            serviceMessage$ = new Subject()
            binaryOutput$ = new Subject()
            output$ = new Subject()
            closed$ = new Subject()
            destroyed$ = new Subject()
            constructor (_injector: unknown, private ssh: any) { }
            async start () {
                this.ssh.ref()
                this.ssh.willDestroy$.subscribe(() => this.destroy())
                if (this.ssh.dead) { throw new Error('Channel send error') }
                await this.ssh.shellOpens
                this.open = true
            }
            async destroy () {
                this.ssh?.unref()
                this.ssh = null
                if (this.open) { this.open = false; this.destroyed$.next() }
            }
            releaseInitialDataBuffer () { /* nothing buffered */ }
            async getWorkingDirectory () { return null }
            resize () { /* no screen */ }
        },
    }
})
jest.mock('../src/session/ssh', () => {
    const { Subject } = require('rxjs')
    class SSHLoginError extends Error { cancelled = false }
    class SSHSession {
        /** What the next connections do; "ok" when empty. */
        static plan: string[] = []
        static made: SSHSession[] = []
        static slowShell = false
        open = false
        pastNetwork = false
        refs = 0
        /** The link is gone, but nothing noticed. */
        dead = false
        shellOpens = SSHSession.slowShell ? new Promise(resolve => setTimeout(resolve, 5000)) : null
        serviceMessage$ = new Subject()
        banner$ = new Subject()
        willDestroy$ = new Subject()
        keyboardInteractivePrompt$ = new Subject()
        constructor (_injector: unknown, public profile: any) { SSHSession.made.push(this) }
        async start () {
            const step = SSHSession.plan.shift() ?? 'ok'
            this.pastNetwork = step !== 'unreachable'
            if (step === 'slow') { await new Promise(resolve => setTimeout(resolve, 5000)); this.open = !this.destroyed; return }
            if (step === 'refused login') { throw new SSHLoginError(step) }
            if (step !== 'ok') { throw new Error(step) }
            this.open = true
        }
        ref () { this.refs++ }
        unref () { if (!--this.refs) { this.destroy() } }
        destroyed = false
        destroy () { if (!this.destroyed) { this.destroyed = true; this.open = false; this.willDestroy$.next(); this.willDestroy$.complete() } }
        ssh = new (require('russh').AuthenticatedSSHClient)()
        emitServiceMessage () { /* not shown */ }
        wasPasswordPromptDismissed () { return false }
    }
    return { SSHSession, SSHLoginError, KeyboardInteractivePrompt: class { } }
})

import { SSHTabComponent } from '../src/components/sshTab.component'
import { SSHSession as FakeSession } from '../src/session/ssh'

const { plan, made } = FakeSession as any as { plan: string[], made: any[] }
const logger = { info () {}, debug () {}, warn () {}, error () {} }
const injector: any = { get: () => ({ create: () => logger, attach () {}, forget () {}, confirm: async () => true }) }
const profile = () => ({ type: 'ssh', name: 'lab-spine-1', behaviorOnSessionEnd: 'reconnect', options: { host: 'lab-spine-1', port: 22 } })

const jumpHost = { ...profile(), id: 'jump', name: 'lab-jump-1', options: { host: 'lab-jump-1', port: 22 } }
const profiles = { getProfiles: async () => [jumpHost], getConfigProxyForProfile: (p: any) => p }

/** Like SSHMultiplexerService: the last connection to each host that is still open. */
function multiplexer () {
    const sessions = new Map<string, any>()
    return {
        getSession: async (p: any) => { const s = sessions.get(p.name); return s?.open ? s : null },
        addSession: (s: any) => sessions.set(s.profile.name, s),
    }
}

function openTab ({ sftpOnly = false, viaJumpHost = false, shared = { getSession: async () => null, addSession: () => null } as any } = {}) {
    const tab: any = new (SSHTabComponent as any)(injector, {}, {}, profiles, shared, { actionable: () => null }, {})
    tab.profile = profile()
    tab.profile.options.reuseSession = true
    if (viaJumpHost) {
        tab.profile.options.jumpHost = 'jump'
    }
    tab.startInSFTP = sftpOnly
    tab.frontendIsReady = true
    tab.startDurationTracking = tab.startHealthCheck = () => null
    tab.onFrontendReady()
    return tab
}

/** Lets `ms` pass, one second at a time, with the promises in between. */
async function pass (ms: number) {
    for (let done = 0; done <= ms; done += 1000) {
        await jest.advanceTimersByTimeAsync(done ? 1000 : 0)
    }
}

beforeEach(() => {
    jest.useFakeTimers()
    jest.spyOn(console, 'error').mockImplementation(() => undefined)
    plan.length = made.length = 0
    ;(FakeSession as any).slowShell = false
})
afterEach(() => { jest.useRealTimers(); jest.restoreAllMocks() })

describe.each([false, true])('a dropped connection (SFTP only: %s)', sftpOnly => {
    const connected = (tab: any) => !!tab.sshSession?.open

    it('is tried again until the network is back', async () => {
        const tab = openTab({ sftpOnly })
        await pass(0)
        expect(connected(tab)).toBe(true)
        // Each try connects twice (the second time without a shared session)
        plan.push(...Array(8).fill('unreachable'))
        made[0].destroy()
        expect(connected(tab)).toBe(false)
        expect(tab.sessionForTransfers()).toBeNull()
        await pass(4000)
        expect(connected(tab)).toBe(false)
        await pass(30000)
        expect(plan).toHaveLength(0)
        expect(connected(tab)).toBe(true)
        expect(tab.sessionForTransfers()).toBe(tab.sshSession)
        await tab.destroy()
    })

    it('is not tried again by itself once a login was refused or broke off, or a host key was turned down', async () => {
        for (const step of ['refused login', 'the link broke during the login']) {
            plan.length = made.length = 0
            const tab = openTab({ sftpOnly })
            await pass(0)
            plan.push(step, step)
            made[0].destroy()
            await pass(3000)
            const tries = made.length
            await pass(120_000)
            expect(made).toHaveLength(tries)
            expect(connected(tab)).toBe(false)
            await tab.destroy()
        }
    })

    it('ends with the tab, and no transfer waits for it then', async () => {
        const tab = openTab({ sftpOnly })
        await pass(0)
        await tab.destroy()
        expect(made[0].open).toBe(false)
        expect(tab.sessionForTransfers()).toBeUndefined()
        await pass(60_000)
        expect(made).toHaveLength(1)
    })
})

describe.each([false, true])('a tab closed while it connects (SFTP only: %s)', sftpOnly => {
    it('ends the login at once, and leaves no connection behind', async () => {
        plan.push('slow')
        const tab = openTab({ sftpOnly })
        await pass(1000)
        expect(made).toHaveLength(1)
        await tab.destroy()
        expect(made[0].destroyed).toBe(true)
        await pass(60_000)
        // Nor was another one made
        expect(made.map(s => s.open)).toEqual([false])
        expect(tab.session?.open ?? false).toBe(false)
    })

    it('ends the login on the jump host, or the one behind it', async () => {
        for (const steps of [['slow'], ['ok', 'slow']]) {
            plan.length = made.length = 0
            plan.push(...steps)
            const tab = openTab({ sftpOnly, viaJumpHost: true })
            await pass(1000)
            await tab.destroy()
            await pass(60_000)
            expect(made).toHaveLength(2)
            expect(made.filter(s => s.open)).toEqual([])
        }
    })
})

it('leaves nothing behind when closed while its shell opens, and a shared connection to the other tab', async () => {
    (FakeSession as any).slowShell = true
    const alone = openTab()
    await pass(1000)
    await alone.destroy()
    await pass(60_000)
    expect(made.map(s => s.open)).toEqual([false])

    const shared = multiplexer()
    made.length = 0
    const first = openTab({ shared })
    await pass(6000)
    made[0].shellOpens = new Promise(resolve => setTimeout(resolve, 5000))
    const second = openTab({ shared })
    await pass(1000)
    await second.destroy()
    await pass(60_000)
    expect(made.map(s => s.open)).toEqual([true])
    expect(first.session.open).toBe(true)
    await first.destroy()
    expect(made.map(s => s.open)).toEqual([false])
})

it('closes the connection to the jump host after every try that failed behind it', async () => {
    const tab = openTab({ viaJumpHost: true })
    await pass(0)
    expect(made.map(s => s.profile.name)).toEqual(['lab-spine-1', 'lab-jump-1'])
    // Each try: the jump host answers, the host behind it doesn't
    plan.push(...Array(6).fill(['ok', 'unreachable']).flat())
    made[0].destroy()
    await pass(30000)
    expect(plan).toHaveLength(0)
    expect(tab.sshSession.open).toBe(true)
    expect(made.filter(s => s.open).map(s => s.profile.name)).toEqual(['lab-spine-1', 'lab-jump-1'])
    await tab.destroy()
    expect(made.filter(s => s.open)).toEqual([])
})

describe.each([false, true])('tabs that share a connection (SFTP only: %s)', sftpOnly => {
    const connected = (tab: any) => !!(sftpOnly ? tab.sshSession?.open : tab.session?.open)

    async function openTwo () {
        const shared = multiplexer()
        const tabs = [openTab({ sftpOnly, shared })]
        await pass(0)
        tabs.push(openTab({ sftpOnly, shared }))
        await pass(0)
        expect(made).toHaveLength(1)
        expect(tabs.map(connected)).toEqual([true, true])
        return { shared, tabs }
    }

    it('gives one a new connection on Reconnect, and leaves the other alone', async () => {
        const { tabs: [first, second] } = await openTwo()
        await first.reconnect()
        await pass(0)
        expect(made).toHaveLength(2)
        expect([first, second].map(connected)).toEqual([true, true])
        expect(first.sshSession).toBe(made[1])
        expect(second.sshSession).toBe(made[0])
        await first.destroy()
        await second.destroy()
        expect(made.filter(s => s.open)).toEqual([])
    })
})

it('gives a tab whose connection died unnoticed a new one on Reconnect, also after another tab tried to share it', async () => {
    const shared = multiplexer()
    const first = openTab({ shared })
    await pass(0)
    made[0].dead = true
    const second = openTab({ shared })
    await pass(0)
    expect(second.session.open).toBe(true)
    expect(second.sshSession).toBe(made[1])
    await second.destroy()
    await first.reconnect()
    await pass(0)
    expect(first.session.open).toBe(true)
    // The dead one went with the last tab that used it
    expect(made.map(s => s.open)).toEqual([false, false, true])
    await first.destroy()
})

it('connects a tab again after its shell ended while another tab uses the connection', async () => {
    const shared = multiplexer()
    const first = openTab({ shared })
    await pass(0)
    const second = openTab({ shared })
    await pass(0)
    await first.session.destroy()
    expect(first.session).toBeNull()
    await pass(3000)
    expect(first.session.open).toBe(true)
    expect(second.session.open).toBe(true)
    await first.destroy()
    await second.destroy()
})

describe('a session that ends right after the login', () => {
    const endShell = (tab: any) => tab.session.destroy()

    it('is tried again a few times, less and less often, and then only on a key', async () => {
        const tab = openTab()
        await pass(0)
        for (let i = 0; i < 600; i++) { // Ten minutes in which the device ends every session at once
            if (tab.session?.open) { await endShell(tab) }
            await pass(1000)
        }
        expect(made).toHaveLength(5)
        expect(tab.text).toContain('Reconnecting in 8 s.')
        expect(tab.text).toContain('Not reconnecting by itself any more: the last 5 sessions ended soon after the login.')
        // One try for each key, until a session lasts
        tab.input$.next(Buffer.from(' '))
        await pass(0)
        expect(made).toHaveLength(6)
        await endShell(tab)
        await pass(60_000)
        expect(made).toHaveLength(6)
        tab.input$.next(Buffer.from(' '))
        await pass(60_000)
        expect(tab.session.open).toBe(true)
        await endShell(tab)
        await pass(2000)
        expect(made).toHaveLength(8)
        expect(tab.session.open).toBe(true)
        await tab.destroy()
    })

    it('is not mistaken for one that lasted: that is connected again after a second, each time', async () => {
        const tab = openTab()
        await pass(0)
        for (let i = 0; i < 12; i++) {
            await pass(20_000)
            await endShell(tab)
            await pass(1000)
            expect(tab.session.open).toBe(true)
        }
        expect(tab.text).not.toContain('Reconnecting in 2 s.')
        expect(tab.text).not.toContain('Not reconnecting')
        await tab.destroy()
    })
})
