// The real paste() of the terminal tab, with a clipboard and a question the test answers.
jest.mock('@angular/animations', () => new Proxy({}, { get: () => () => null }))
jest.mock('cli-spinner', () => ({ Spinner: class {} }), { virtual: true })
jest.mock('../src/frontends/xtermFrontend', () => ({}))
jest.mock('../src/frontends/frontend', () => ({}))
jest.mock('../src/components/searchPanel.component', () => ({}))
jest.mock('../src/services/multifocus.service', () => ({}))
jest.mock('../src/helpers', () => ({}))

import { BaseTerminalTabComponent } from '../src/api/baseTerminalTab.component'

async function paste (clipboard: string, options: any = {}) {
    const { platform = 'macOS', trim = true, fullScreen = false } = options
    let sent = ''
    let asked = false
    const tab: any = Object.assign(Object.create((BaseTerminalTabComponent as any).prototype), {
        platform: {
            readClipboard: () => clipboard,
            showMessageBox: async () => {
                asked = true
                return { response: 0 }
            },
        },
        hostApp: { platform },
        config: { store: { terminal: { trimWhitespaceOnPaste: trim, warnOnMultilinePaste: true } } },
        translate: { instant: (x: string) => x },
        alternateScreenActive: fullScreen,
        sendInput: (data: string) => { sent += data },
    })
    await tab.paste()
    return { sent, asked }
}

describe.each(['macOS', 'Linux', 'Windows'])('on %s', platform => {
    test('one line with a line break at the end is one line', async () => {
        for (const clipboard of ['show version\n', 'show version\r\n', '  show version \n']) {
            expect(await paste(clipboard, { platform })).toEqual({ sent: 'show version', asked: false })
        }
    })

    test('two lines are two lines, with one Enter each', async () => {
        expect(await paste('one\r\ntwo\r\n', { platform })).toEqual({ sent: 'one\rtwo\r', asked: true })
    })

    test('without the setting the line break stays', async () => {
        expect(await paste('show version\r\n', { platform, trim: false })).toEqual({ sent: 'show version\r', asked: true })
    })

    test('a full-screen program gets the line break', async () => {
        expect(await paste('a line\r\n', { platform, fullScreen: true })).toEqual({ sent: 'a line\r', asked: false })
    })

    test('nothing', async () => {
        expect(await paste('', { platform })).toEqual({ sent: '', asked: false })
    })
})
