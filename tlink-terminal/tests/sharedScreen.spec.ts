// The screen for someone joining a shared session: nothing missing, nothing twice.
jest.mock('@angular/animations', () => new Proxy({}, { get: () => () => ({}) }))
jest.mock('../src/frontends/xtermFrontend', () => ({}))
jest.mock('../src/components/searchPanel.component', () => ({}))
jest.mock('../../tlink-core/src/services/log.service', () => ({ LogService: class {} }))
jest.mock('../../tlink-core/src/api/platform', () => ({ PlatformService: class {} }))
import { BaseTerminalTabComponent } from '../src/api/baseTerminalTab.component'
import { screenForViewer } from '../src/sharedSessionViewer.session'
import { SessionSharingService } from '../../tlink-core/src/services/sessionSharing.service'

const CLEAR = '\u001b[2J\u001b[H'
const tick = async () => new Promise(r => setTimeout(r, 2))
const log: any = { create: () => ({ info () {}, warn () {}, debug () {}, error () {} }) }

/** A terminal tab's output path with a slow screen, which is the text drawn so far. */
function makeTab () {
    const tab: any = Object.create(BaseTerminalTabComponent.prototype)
    let drawn = ''
    Object.assign(tab, {
        frontendIsReady: true,
        frontendWriteLock: Promise.resolve(),
        pendingOutput: '',
        withSpinnerPaused: async (work: any) => work(),
        writeRaw: async (data: string) => { await tick(); drawn += data },
        frontend: { readScreen: async () => { const now = drawn; await tick(); return now } },
    })
    return { tab, drawn: () => drawn, receive: (text: string) => { tab.pendingOutput += text } }
}

describe('reading the screen of a terminal', () => {
    it('has everything received before the call, also what was not drawn yet', async () => {
        const { tab, receive, drawn } = makeTab()
        receive('one ')
        const slow = tab.write('two ')
        const screen = tab.currentScreen()
        receive('three')
        tab.flushPendingOutput()
        expect(await screen).toBe(CLEAR + 'two one ')
        await slow
        await tab.frontendWriteLock
        expect(drawn()).toBe('two one three')
    })

    it('is empty before the terminal is shown', async () => {
        const { tab } = makeTab()
        tab.frontendIsReady = false
        expect(await tab.currentScreen()).toBe('')
    })
})

describe('the screen for a viewer', () => {
    it('starts on a cleared screen, and reaches empty last rows by line feeds', () => {
        expect(screenForViewer('last line\u001b[2B\u001b[9D')).toBe(CLEAR + 'last line\n\n\u001b[9D')
    })

    it('clears before a full-screen program too', () => {
        expect(screenForViewer('$ less\u001b[?1049h\u001b[Htext')).toBe(CLEAR + '$ less\u001b[?1049h\u001b[2J\u001b[Htext')
    })
})

describe('someone joins', () => {
    const sent: any[] = []
    const handlers: Record<string, any> = {}
    const ipcRenderer = {
        on: (name: string, handler: any) => { handlers[name] = handler },
        send: (...args: any[]) => { sent.push(args) },
        invoke: async (name: string) => name.endsWith('is-server-running') || (name.endsWith('server-url') ? 'ws://192.0.2.50:1/session' : null),
    }
    let service: SessionSharingService
    beforeEach(() => {
        sent.length = 0;
        (globalThis as any).window = { require: () => ({ ipcRenderer }) }
        service = new SessionSharingService(log, {} as any)
    })
    afterEach(() => { delete (globalThis as any).window })

    async function share (terminal: any) {
        await service.shareSession(terminal, { mode: 'read-only' })
        return service.getSharedSession(terminal)!.id
    }
    const texts = () => sent.map(([name, , ...rest]) => [name.split(':')[1], ...rest.map(x => Buffer.isBuffer(x) ? x.toString() : x)])

    it('gets the screen, with the output that came while it was read behind it', async () => {
        let done: (screen: string) => void = () => undefined
        const id = await share({ currentScreen: async () => new Promise<string>(r => { done = r }) })
        service.broadcastOutput(id, Buffer.from('before'))
        handlers['session-sharing:screen-wanted']({}, id, '7')
        service.broadcastOutput(id, Buffer.from('during'))
        done('SCREEN|')
        await tick()
        service.broadcastOutput(id, Buffer.from('after'))
        expect(texts()).toEqual([
            ['broadcast-output', 'before'],
            ['broadcast-output', 'during'],
            ['screen', '7', 'SCREEN|during'],
            ['broadcast-output', 'after'],
        ])
    })

    it('says so when there is no screen, or reading it fails', async () => {
        const nothingYet = await share({ currentScreen: async () => '' })
        const failing = await share({ currentScreen: async () => { throw new Error('gone') } })
        const older = await share({})
        for (const id of [nothingYet, failing, older]) { handlers['session-sharing:screen-wanted']({}, id, '1') }
        await tick()
        expect(texts()).toEqual([['screen', '1', null], ['screen', '1', null], ['screen', '1', null]])
    })

    it('leaves a session of another window alone', async () => {
        handlers['session-sharing:screen-wanted']({}, 'someone-else', '1')
        await tick()
        expect(sent).toEqual([])
    })
})
