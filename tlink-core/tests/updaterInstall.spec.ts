import { EventEmitter } from 'events'

// The Electron side of the updater, with its surroundings replaced: what
// Update installs when a newer version came out after the download.
jest.mock('@angular/core', () => ({ Injectable: () => () => undefined, NgZone: class { } }), { virtual: true })
jest.mock('../../tlink-electron/src/services/electron.service', () => ({ ElectronService: class { } }))
jest.mock('axios', () => ({ __esModule: true, default: { get: jest.fn() } }))

import axios from 'axios'
import { UpdaterService } from '../src/services/updater.service'
import { ElectronUpdaterService } from '../../tlink-electron/src/services/updater.service'

const get = axios.get as unknown as jest.Mock
const release = (version: string) => ({ data: { tag_name: `v${version}`, html_url: 'https://example.net', body: '', assets: [] } })
const settle = () => new Promise(resolve => setImmediate(resolve))

/** An updater on `platform` running 2.1.50. `answer`: the button in "will close all tabs and restart". */
function updater (platform: string, answer = 0) {
    Object.defineProperty(process, 'platform', { value: platform })
    const ipc = new EventEmitter() as any
    const sent: any[][] = []
    ipc.send = (channel: string, value?: any) => { sent.push([channel, value?.version]) }
    const asked: string[] = []
    const quiet = { debug: () => undefined, info: () => undefined, warn: () => undefined }
    const service = new ElectronUpdaterService(
        { create: () => quiet } as any,
        {} as any,
        { instant: (text: string) => text } as any,
        { showMessageBox: async (options: any) => { asked.push(options.message); return { response: answer } } } as any,
        { ipcRenderer: ipc, app: { isPackaged: true, getVersion: () => '2.1.50' }, shell: { openExternal: async (url: string) => sent.push(['open', url]) } } as any,
        { run: (fn: () => void) => { fn() } } as any,
    ) as unknown as UpdaterService
    return { service, ipc, sent, asked }
}

describe('Update installs the newest version', () => {
    const { platform } = process
    afterEach(() => {
        Object.defineProperty(process, 'platform', { value: platform })
        get.mockReset()
    })

    test('macOS: a version released after the download replaces it', async () => {
        const { service, ipc, sent, asked } = updater('darwin')
        get.mockResolvedValue(release('2.1.51'))
        await service.check()
        ipc.emit('updater:mac-downloaded', {}, '2.1.51')
        await settle()
        expect(service.download).toMatchObject({ version: '2.1.51', state: 'ready' })

        get.mockResolvedValue(release('2.1.52'))
        const done = service.update()
        await settle()
        // The newer one downloads first; nothing is asked or installed meanwhile.
        expect(service.download).toMatchObject({ version: '2.1.52', state: 'downloading' })
        expect(asked).toEqual([])
        ipc.emit('updater:mac-downloaded', {}, '2.1.52')
        await done
        expect(asked).toHaveLength(1)
        expect(sent).toEqual([['updater:mac-download', '2.1.51'], ['updater:mac-download', '2.1.52'], ['updater:mac-install', undefined]])
    })

    test('macOS: offline, or nothing newer, it installs what is here', async () => {
        for (const answer of [() => get.mockRejectedValue(new Error('offline')), () => get.mockResolvedValue(release('2.1.51'))]) {
            const { service, ipc, sent } = updater('darwin')
            get.mockResolvedValue(release('2.1.51'))
            await service.check()
            ipc.emit('updater:mac-downloaded', {}, '2.1.51')
            await settle()
            answer()
            await service.update()
            expect(sent).toEqual([['updater:mac-download', '2.1.51'], ['updater:mac-install', undefined]])
            expect(service.lastCheckResult).toBe('available')
        }
    })

    test('macOS: Settings follows the installation, and Update asks again after a refusal', async () => {
        const { service, ipc, sent, asked } = updater('darwin')
        get.mockResolvedValue(release('2.1.51'))
        await service.check()
        ipc.emit('updater:mac-downloaded', {}, '2.1.51')
        await settle()
        await service.update()
        ipc.emit('updater:mac-installing', {}, 'preparing')
        expect(service.download).toEqual({ version: '2.1.51', state: 'installing', password: false })
        ipc.emit('updater:mac-installing', {}, 'password')
        expect(service.download).toEqual({ version: '2.1.51', state: 'installing', password: true })
        // Another click meanwhile neither asks nor installs.
        await service.update()
        expect(asked).toHaveLength(1)
        ipc.emit('updater:mac-installing', {}, 'refused')
        expect(service.download).toEqual({ version: '2.1.51', state: 'ready', refused: true })
        await service.update()
        expect(asked).toHaveLength(2)
        expect(sent.filter(([channel]) => channel === 'updater:mac-install')).toHaveLength(2)
        // Allowed: ready until it quits, so a quit that was cancelled can be asked for again.
        ipc.emit('updater:mac-installing', {}, 'quit')
        expect(service.download).toEqual({ version: '2.1.51', state: 'ready', refused: false })
    })

    /** Windows: checked, and 2.1.51 is here. */
    async function windowsReady () {
        const all = updater('win32')
        const check = all.service.check()
        all.ipc.emit('updater:update-available', {}, { version: '2.1.51' })
        await check
        all.ipc.emit('updater:update-downloaded')
        expect(all.service.download).toMatchObject({ version: '2.1.51', state: 'ready' })
        all.sent.length = 0
        get.mockRejectedValue(new Error('offline'))
        return all
    }

    test('Windows: waits for the newer version', async () => {
        const { service, ipc, sent } = await windowsReady()
        const done = service.update()
        ipc.emit('updater:update-available', {}, { version: '2.1.52' })
        await settle()
        expect(service.download).toMatchObject({ version: '2.1.52', state: 'downloading' })
        expect(sent).toEqual([['updater:check-for-updates', undefined]])
        ipc.emit('updater:update-downloaded')
        await done
        expect(service.download).toMatchObject({ version: '2.1.52', state: 'ready' })
        expect(sent[sent.length - 1]).toEqual(['updater:quit-and-install', undefined])
    })

    test('Windows: offline, it installs what is here and does not open the release page', async () => {
        const { service, ipc, sent } = await windowsReady()
        const done = service.update()
        ipc.emit('updater:error', {}, 'net::ERR_INTERNET_DISCONNECTED')
        await done
        expect(sent).toEqual([['updater:check-for-updates', undefined], ['updater:quit-and-install', undefined]])
    })

    test('Windows: when the newer download fails, nothing is installed and Settings says why', async () => {
        const { service, ipc, sent } = await windowsReady()
        const done = service.update()
        ipc.emit('updater:update-available', {}, { version: '2.1.52' })
        await settle()
        ipc.emit('updater:error', {}, 'The download stalled.')
        await done
        expect(service.download).toMatchObject({ version: '2.1.52', state: 'failed', error: 'the download stalled' })
        expect(sent.map(([channel]) => channel)).not.toContain('updater:quit-and-install')
    })
})
