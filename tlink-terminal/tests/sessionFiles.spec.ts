// Session logs and recordings, written to a real folder.
jest.mock('../src/api/baseTerminalTab.component', () => require('./stubs/baseTab'))
jest.mock('../src/components/sessionReplayTab.component', () => ({ SessionReplayTabComponent: class {} }))

import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { isDeepStrictEqual } from 'util'
import { Subject } from 'rxjs'
import { SessionLoggerDecorator } from '../src/features/sessionLogger'
import { SessionRecorderDecorator } from '../src/features/sessionRecorder'
import { SessionRecordingCommandProvider } from '../src/sessionRecordingProvider'
import { BaseTerminalTabComponent } from './stubs/baseTab'

let root = ''
let notes: string[] = []
let tabs: any[] = []
beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'session-files-'))
    notes = []
    tabs = []
})
afterEach(async () => {
    // Closes their files, so that none is still written in the next test
    tabs.filter(tab => tab.session).forEach(tab => tab.drop())
    await settle()
    jest.restoreAllMocks()
    fs.rmSync(root, { recursive: true })
})

const logger = { info () {}, debug () {}, warn () {}, error () {} }
const services = () => ({
    log: { create: () => logger },
    config: { store: { terminal: { sessionRecording: { directory: '' } } } },
    hostApp: { platform: 'macOS' },
    platform: { getConfigPath: () => path.join(root, 'config.yaml') },
    notifications: { error: (x: string) => notes.push(x), notice: (x: string) => notes.push(x) },
    translate: { instant: (x: string) => x },
})

/** Files here, by name, with what is in them. */
function files (directory: string): Record<string, string> {
    if (!fs.existsSync(directory)) {
        return {}
    }
    return Object.fromEntries(fs.readdirSync(directory).sort().map(name => [name, fs.readFileSync(path.join(directory, name), 'utf8')]))
}

/** Waits for the files to be written: with file work of its own, so that it takes longer on a busy computer too. */
async function settle (): Promise<void> {
    await new Promise(resolve => setTimeout(resolve, 60))
    for (let i = 0; i < 300; i++) {
        await fs.promises.stat(root)
    }
}

/** Expects this to be read in the end. A write can take long: a virus scanner may look at each one. */
async function becomes (read: () => unknown, wanted: unknown): Promise<void> {
    await settle()
    for (let i = 0; i < 80 && !isDeepStrictEqual(read(), wanted); i++) {
        await new Promise(resolve => setTimeout(resolve, 50))
    }
    expect(read()).toEqual(wanted)
}

const newSession = () => ({ binaryOutput$: new Subject<Buffer>(), closed$: new Subject<void>(), destroyed$: new Subject<void>() })

/** A tab whose session can be replaced, as on a reconnect. */
function newTab (sessionLog?: any): any {
    const tab: any = Object.assign(Object.create(BaseTerminalTabComponent.prototype), {
        profile: { name: 'leaf1', type: 'telnet', options: { host: '192.0.2.1' }, sessionLog },
        session: newSession(),
        sessionChanged$: new Subject(),
        binaryOutput$: new Subject<Buffer>(),
        print (text: string) {
            tab.session.binaryOutput$.next(Buffer.from(text))
            tab.binaryOutput$.next(Buffer.from(text))
        },
        drop () {
            tab.session.closed$.next()
            tab.session.destroyed$.next()
            tab.session = null
            tab.sessionChanged$.next(null)
        },
        connect () {
            tab.session = newSession()
            tab.sessionChanged$.next(tab.session)
        },
    })
    tabs.push(tab)
    return tab
}

describe('session logs', () => {
    const logs = () => files(path.join(root, 'session-logs'))
    const newLogger = () => {
        const { log, hostApp, platform, notifications, translate } = services()
        return new SessionLoggerDecorator(log as any, hostApp as any, platform as any, notifications as any, translate as any)
    }

    test('what comes in while the file is being opened is in it, in order', async () => {
        const tab = newTab({ enabled: true, filenameTemplate: 'log.txt' })
        newLogger().attach(tab)
        const text = Array.from({ length: 50 }, (_, i) => `line ${i}\n`)
        text.forEach(line => tab.print(line))
        await settle()
        tab.print('the end\n')
        await becomes(logs, { 'log.txt': text.join('') + 'the end\n' })
    })

    test('two tabs that start in the same second have a file each', async () => {
        jest.spyOn(Date.prototype, 'getSeconds').mockReturnValue(7)
        jest.spyOn(Date.prototype, 'getMinutes').mockReturnValue(7)
        const decorator = newLogger()
        const [a, b] = [newTab({ enabled: true }), newTab({ enabled: true })]
        decorator.attach(a)
        decorator.attach(b)
        a.print('from a\n')
        b.print('from b\n')
        await settle()
        a.print('more from a\n')
        await becomes(() => Object.values(logs()).sort(), ['from a\nmore from a\n', 'from b\n'])
    })

    test('a reconnect in the same second doesn\'t write over the log before', async () => {
        jest.spyOn(Date.prototype, 'getSeconds').mockReturnValue(7)
        jest.spyOn(Date.prototype, 'getMinutes').mockReturnValue(7)
        const tab = newTab({ enabled: true })
        newLogger().attach(tab)
        tab.print('first\n')
        await settle()
        tab.drop()
        tab.connect()
        tab.print('second\n')
        await becomes(() => Object.values(logs()).sort(), ['first\n', 'second\n'])
    })

    test('a name without a time is written over by the next session, not by another tab', async () => {
        const settings = { enabled: true, filenameTemplate: '{host}.log' }
        const decorator = newLogger()
        const [a, b] = [newTab(settings), newTab(settings)]
        decorator.attach(a)
        decorator.attach(b)
        a.print('from a\n')
        await settle()
        b.print('from b\n')
        await becomes(logs, { '192.0.2.1.log': 'from a\n', '192.0.2.1-2.log': 'from b\n' })
        a.drop()
        a.connect()
        a.print('a again\n')
        await becomes(logs, { '192.0.2.1.log': 'a again\n', '192.0.2.1-2.log': 'from b\n' })
    })

    test('"append" keeps adding to one file', async () => {
        const tab = newTab({ enabled: true, append: true, filenameTemplate: '{host}.log' })
        newLogger().attach(tab)
        tab.print('one\n')
        tab.drop()
        tab.connect()
        tab.print('two\n')
        await becomes(logs, { '192.0.2.1.log': 'one\ntwo\n' })
    })

    test('connections that fail leave no empty files', async () => {
        const tab = newTab({ enabled: true })
        newLogger().attach(tab)
        for (let i = 0; i < 3; i++) {
            tab.connect()
            await settle()
        }
        expect(logs()).toEqual({})
    })

    test('a folder that can\'t be used is reported once, not for every line', async () => {
        fs.writeFileSync(path.join(root, 'file'), '')
        const tab = newTab({ enabled: true, directory: path.join(root, 'file') })
        newLogger().attach(tab)
        for (let i = 0; i < 5; i++) {
            tab.print('line\n')
            await settle()
        }
        expect(notes).toEqual(['Failed to start session logging'])
    })

    test('turning it on and off while the session runs', async () => {
        const tab = newTab()
        newLogger().attach(tab)
        tab.print('before\n')
        tab.profile.sessionLog = { enabled: true, filenameTemplate: 'log.txt' }
        tab.print('during\n')
        await settle()
        expect(tab.sessionLogPath).toBe(path.join(root, 'session-logs', 'log.txt'))
        tab.profile.sessionLog = { enabled: false, filenameTemplate: 'log.txt' }
        tab.print('after\n')
        await settle()
        expect(tab.sessionLogPath).toBeUndefined()
        expect(logs()).toEqual({ 'log.txt': 'during\n' })
    })
})

describe('recordings', () => {
    function setUp () {
        const { log, config, hostApp, platform, notifications, translate } = services()
        const recorder = new SessionRecorderDecorator(log as any, config as any, hostApp as any, platform as any, notifications as any)
        const opened: string[] = []
        const app = { openNewTabRaw: (x: any) => opened.push(x.inputs.filePath) }
        const args: any[] = [app, translate, notifications, [recorder]]
        const provider = new (SessionRecordingCommandProvider as any)(...args)
        return {
            recorder,
            config,
            open: async () => {
                await (await provider.provide()).find((x: any) => x.id === 'terminal:open-recording').run()
                return opened
            },
        }
    }

    const recorded = (file: string) => fs.readFileSync(file, 'utf8').trim().split('\n').map(x => JSON.parse(x))
        .filter(x => x.type === 'output').map(x => Buffer.from(x.data, 'base64').toString()).join('')

    test('go on after a reconnect', async () => {
        const { recorder } = setUp()
        const tab = newTab()
        const file = await recorder.startRecording(tab)
        tab.print('before\n')
        tab.drop()
        tab.connect()
        tab.print('after\n')
        await recorder.stopRecording(tab)
        tab.print('too late\n')
        await becomes(() => recorded(file!), 'before\nafter\n')
    })

    test('are found where they are saved', async () => {
        const { recorder, config, open } = setUp()
        const tab = newTab()
        const file = await recorder.startRecording(tab)
        await recorder.stopRecording(tab)
        expect(await open()).toEqual([file])

        config.store.terminal.sessionRecording.directory = path.join(root, 'elsewhere')
        const other = await recorder.startRecording(tab)
        await recorder.stopRecording(tab)
        expect(await open()).toEqual([file, other])
    })

    test('none yet: says so', async () => {
        jest.replaceProperty(process, 'env', { ...process.env, HOME: root })
        expect(await setUp().open()).toEqual([])
        expect(notes).toEqual(['There are no session recordings yet'])
    })
})
