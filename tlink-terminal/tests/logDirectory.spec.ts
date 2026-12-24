// "Use current working directory for logs", with real directories.
jest.mock('@ng-bootstrap/ng-bootstrap', () => ({}))
jest.mock('uuid', () => ({}), { virtual: true })
jest.mock('slugify', () => ({}), { virtual: true })
jest.mock('../src/api/baseTerminalTab.component', () => require('./stubs/baseTab'))
jest.mock('../src/api/connectableTerminalTab.component', () => ({ ConnectableTerminalTabComponent: class {} }))
jest.mock('../src/components/sessionLogSettingsModal.component', () => ({}))
jest.mock('../src/components/sharedSessionTab.component', () => ({ SharedSessionTabComponent: class {} }))
jest.mock('../src/services/multifocus.service', () => ({}))

import * as fs from 'fs'
import { NEVER } from 'rxjs'
import * as os from 'os'
import * as path from 'path'
import { SaveAsProfileContextMenu } from '../src/tabContextMenu'
import { BaseTerminalTabComponent } from './stubs/baseTab'

let root = ''
beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'log-directory-')))
    fs.mkdirSync(path.join(root, 'project'))
    fs.mkdirSync(path.join(root, 'Tool.app'))
    fs.symlinkSync(path.join(root, 'Tool.app'), path.join(root, 'link'))
    fs.writeFileSync(path.join(root, 'run.command'), '')
})
afterEach(() => fs.rmSync(root, { recursive: true }))

/** Clicks the menu item in a tab of this type whose session reports this directory. */
async function click (type: string, reported: string) {
    const done: string[] = []
    const stored: any = { id: 'a' }
    const note = (what: string) => (text: string) => done.push(`${what} ${text}`)
    const args: Record<string, any> = {
        app: {},
        config: { store: { profiles: [stored] }, save: async () => null },
        ngbModal: {},
        notifications: { error: note('error'), info: () => null },
        translate: { instant: (x: string) => x },
        hostApp: { platform: 'macOS', sessionLogFileRequest$: NEVER },
        platform: { openPath: note('open'), showItemInFolder: note('show') },
    }
    const menu = new (SaveAsProfileContextMenu as any)(...Object.values(args))
    const tab: any = new BaseTerminalTabComponent({})
    tab.profile = { id: 'a', type, options: {} }
    tab.session = { supportsWorkingDirectory: () => true, getWorkingDirectory: async () => reported }
    const item = (await menu.getItems(tab)).find((x: any) => x.label === 'Use current working directory for logs')
    if (item.enabled) {
        await item.click()
    }
    return { enabled: item.enabled, done, directory: stored.sessionLog?.directory }
}

test('a directory is used and opened', async () => {
    const directory = path.join(root, 'project')
    expect(await click('local', directory)).toEqual({ enabled: true, done: [`open ${directory}`], directory })
})

test('an app is not started, also not through a link', async () => {
    for (const name of ['Tool.app', 'Tool.app/', 'link']) {
        const directory = root + '/' + name
        expect(await click('local', directory)).toEqual({ enabled: true, done: [`show ${directory}`], directory })
    }
})

test('a file or something that isn\'t there is refused', async () => {
    for (const name of [path.join(root, 'run.command'), path.join(root, 'nothing'), 'tests', 'https://192.0.2.1/']) {
        expect(await click('local', name)).toEqual({ enabled: true, done: ['error This directory does not exist on this computer'], directory: undefined })
    }
})

test('not for a remote session', async () => {
    expect(await click('ssh', path.join(root, 'project'))).toEqual({ enabled: false, done: [], directory: undefined })
})
