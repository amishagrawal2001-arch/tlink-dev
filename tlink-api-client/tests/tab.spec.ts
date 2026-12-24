import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { APIClientRecoveryProvider } from '../src/recoveryProvider'
import { importCurl } from '../src/services/curl'
import { clone, FakeConfig, FakeWindow, request, startServer, TestServer } from './fakes'

/** A request with every option set to something else than its default. */
const FULL = request({
    url: 'https://dev.test/', method: 'POST', bodyType: 'graphql', body: 'old body', timeout: 5,
    headers: [{ key: 'A', value: '1', enabled: true }],
    graphql: { query: 'mutation { deleteAll }', variables: '{}', operationName: 'x' },
    formData: [{ key: 'f', value: 'v', kind: 'text', enabled: true }],
    binaryPath: '/secret.bin', bodyColor: '#111111', bodyBgColor: '#222222',
    extractors: [{ name: 'a', source: 'body', path: 'a', enabled: true }],
    assertions: [{ kind: 'status', op: 'eq', expected: '200', enabled: true }],
    preScript: '/* before */', postScript: '/* after */',
    tls: { rejectUnauthorized: false, clientCertPath: '/c.pem', clientKeyPath: '/k.pem', caPath: '/ca.pem' },
    proxy: 'http://corp:3128', sendCookies: false,
    auth: {
        type: 'oauth2', token: 't', username: 'u', password: 'p', apiKeyName: 'n', apiKeyValue: 'v', apiKeyLocation: 'query',
        oauth2: { grantType: 'password', tokenUrl: 'https://id.test', clientId: 'dev' },
        awsSigV4: { accessKeyId: 'a', secretAccessKey: 's', service: 's3', region: 'eu' },
    },
})

const snapshot = (tab: any) => clone(tab.snapshotOptions())

/** Imports a cURL command: the import dialog is closed with what it gives. */
function importCommand (tab: any, command: string): void {
    const result = { then: (done: any) => done({ kind: 'curl', options: importCurl(command) }) }
    tab.ngbModal = { open: () => ({ componentInstance: { setPreferred: () => null }, result }) }
    tab.openImport('curl')
}

describe('opening another request', () => {
    const plain = { url: 'https://prod.test/', method: 'GET', headers: [] }

    it('keeps nothing of the one before', () => {
        const window = new FakeWindow()
        const fresh = snapshot(window.openTab({ options: plain }))
        const ways: Record<string, (tab: any) => void> = {
            'a saved request': tab => tab.loadRequest({ id: 'r', name: 'prod', options: plain }),
            'a saved request with nulls': tab => tab.loadRequest({
                id: 'r', name: 'prod', options: { ...Object.fromEntries(Object.keys(FULL).map(k => [k, null])), ...plain },
            }),
            'a cURL command': tab => importCommand(tab, 'curl https://prod.test/'),
        }
        for (const [name, open] of Object.entries(ways)) {
            const tab = window.openTab({ options: FULL })
            expect(snapshot(tab)).toMatchObject({ preScript: '/* before */', tls: { rejectUnauthorized: false } })
            open(tab)
            expect([name, snapshot(tab)]).toEqual([name, fresh])
        }
    })

    it('from the history sends that request only', () => {
        const window = new FakeWindow()
        const sent = snapshot(window.openTab({ options: { ...FULL, preScript: '/* own */', graphql: { query: '{ me }', variables: '{}' } } }))
        window.history.record(sent, { status: 200, statusText: 'OK', headers: {}, body: '', size: 0, time: 1 })
        const tab: any = window.openTab({ options: { ...FULL, binaryPath: '/other.bin', preScript: '/* other */' } })
        let resent: any = null
        tab.send = async () => { resent = snapshot(tab) }
        tab.rerunHistory(window.history.entries[0].id)
        expect(resent).toEqual(sent)
    })

    it('shares nothing with the saved one', () => {
        const window = new FakeWindow(new FakeConfig({ collections: [{ id: 'c', name: 'Team', requests: [{ id: 'r', name: 'x', options: FULL }] }] }))
        const tab = window.openTab()
        tab.loadRequest(tab.collections[0].requests[0])
        tab.headers[0].value = 'changed'
        tab.auth.oauth2.clientId = 'changed'
        tab.graphql.query = 'changed'
        expect(window.config.store.apiClient.collections[0].requests[0].options).toEqual(clone(FULL))
    })

    it('says so when a cURL command turned the certificate check off', () => {
        const window = new FakeWindow()
        const tab: any = window.openTab()
        importCommand(tab, 'curl -k https://a.test/')
        expect(tab.tls.rejectUnauthorized).toBe(false)
        expect(window.notes.join()).toMatch(/certificate/)
    })
})

describe('a restored tab', () => {
    it('has the request that was typed, not the profile\'s', async () => {
        const window = new FakeWindow()
        const tab: any = window.openTab()
        tab.url = 'https://api.test/work'
        tab.method = 'POST'
        tab.bodyType = 'json'
        tab.body = '{"typed":1}'
        tab.auth.type = 'bearer'
        tab.auth.token = 'typed token'
        tab.proxy = 'http://me:proxy-pw@corp:3128'

        const token = clone(await tab.getRecoveryToken())
        expect(JSON.stringify(token)).not.toMatch(/typed token|proxy-pw/)
        const { inputs } = await new APIClientRecoveryProvider(window.platform as any).recover(token) as any
        const restored: any = window.openTab({ options: inputs.profile.options, savedState: inputs.savedState })
        expect(snapshot(restored)).toEqual(snapshot(tab))
        expect(restored.proxy).toBe('http://me:proxy-pw@corp:3128')
    })

    it('stays empty when the address was cleared', async () => {
        const window = new FakeWindow()
        const tab: any = window.openTab()
        tab.url = ''
        const { savedState } = clone(await tab.getRecoveryToken())
        expect(window.openTab({ savedState }).url).toBe('')
    })

    it('keeps its request when it is saved before it is shown', async () => {
        const window = new FakeWindow()
        const savedState = snapshot(window.openTab({ options: FULL }))
        const tab: any = window.openTab({ savedState })
        tab.formReady = false // as before ngOnInit
        expect(clone(await tab.getRecoveryToken()).savedState.url).toBe(FULL.url)
    })

    it('is saved soon after a change', () => {
        const tab = new FakeWindow().openTab()
        let hints = 0
        ;(tab as any).recoveryStateChangedHint.subscribe(() => hints++)
        tab.onFormChange()
        tab.loadRequest({ id: 'r', name: 'x', options: FULL })
        expect(hints).toBe(2)
    })
})

describe('sending from the tab', () => {
    let server: TestServer
    let folder: string
    let file: string
    beforeEach(async () => {
        folder = fs.mkdtempSync(path.join(os.tmpdir(), 'api-client-'))
        file = path.join(folder, 'private.txt')
        fs.writeFileSync(file, 'private')
        server = await startServer((req, res) => res.end(req.url === '/token' ? JSON.stringify({ access_token: 'A1' }) : 'ok'))
    })
    afterEach(async () => {
        await server.close()
        fs.rmSync(folder, { recursive: true })
    })
    const sent = () => server.received.filter(r => r.url !== '/token')

    it('gets one OAuth2 token for several sends, and keeps the variables in the form', async () => {
        const window = new FakeWindow()
        window.env.setVariable('id', 'app')
        const tab: any = window.openTab({ options: request({
            url: server.url,
            auth: { type: 'oauth2', oauth2: { grantType: 'client_credentials', tokenUrl: `${server.url}/token`, clientId: '{{id}}' } },
        }) })
        await tab.send()
        await tab.send()
        expect(sent().map(r => r.headers.authorization)).toEqual(['Bearer A1', 'Bearer A1'])
        expect(server.received.filter(r => r.url === '/token')).toHaveLength(1)
        expect(tab.auth.oauth2).toMatchObject({ clientId: '{{id}}', accessToken: 'A1' })

        // "Get new token" always gets one, also with variables.
        await tab.refreshOAuthToken()
        const [, second] = server.received.filter(r => r.url === '/token')
        expect(second.body.toString()).toContain('client_id=app')
        expect(tab.auth.oauth2.clientId).toBe('{{id}}')
    })

    const upload = () => request({
        url: server.url, method: 'POST', bodyType: 'form-data',
        formData: [{ key: 'doc', value: '', filePath: file, kind: 'file', enabled: true }],
    })

    it('asks before it uploads a file that came with the request', async () => {
        const window = new FakeWindow()
        const tab: any = window.openTab()
        tab.loadRequest({ id: 'r', name: 'imported', options: upload() })
        await tab.send()
        expect(sent()).toHaveLength(0)
        expect(tab.sending).toBe(false)
        expect(window.questions).toHaveLength(1)
        expect(window.questions[0].detail).toContain(file)
        expect(window.questions[0].detail).toContain(server.url.replace('http://', ''))
        expect(window.notes.join()).toMatch(/Not sent/)

        window.answers = [1]
        await tab.send()
        expect(sent()).toHaveLength(1)
        // The answer is remembered, also in another tab.
        const other: any = window.openTab({ options: upload() })
        await other.send()
        expect(sent()).toHaveLength(2)
        expect(window.questions).toHaveLength(2)
    })

    it('asks about a file named by a variable, and one sent as the body', async () => {
        const window = new FakeWindow()
        window.env.setVariable('home', folder)
        for (const options of [
            { ...upload(), formData: [{ key: 'doc', value: '', filePath: '{{home}}/private.txt', kind: 'file', enabled: true }] },
            { ...upload(), bodyType: 'binary', binaryPath: file, url: `${server.url.replace('127.0.0.1', 'localhost')}` },
        ]) {
            const tab: any = window.openTab({ options })
            await tab.send()
        }
        expect(window.questions.map(q => q.detail.includes(file))).toEqual([true, true])
        expect(sent()).toHaveLength(0)
    })

    it('doesn\'t ask about a file picked in the tab, until another request is opened', async () => {
        const window = new FakeWindow()
        const tab: any = window.openTab({ options: { ...upload(), formData: [{ key: 'doc', value: '', kind: 'file', enabled: true }] } })
        tab.pickOpenPath = async () => file
        await tab.pickFormDataFile(0)
        await tab.send()
        expect(sent()).toHaveLength(1)
        expect(window.questions).toHaveLength(0)

        const second = path.join(folder, 'second.txt')
        fs.writeFileSync(second, 'x')
        tab.pickOpenPath = async () => second
        await tab.pickBinaryFile()
        tab.loadRequest({ id: 'r', name: 'imported', options: { ...upload(), bodyType: 'binary', binaryPath: second } })
        await tab.send()
        expect(window.questions).toHaveLength(1)
        expect(sent()).toHaveLength(1)
    })

    it('puts the request in the history as it was typed', async () => {
        const window = new FakeWindow()
        const tab: any = window.openTab({ options: request({ url: server.url, preScript: 'tlink.req.headers.set("X-Count", "1")' }) })
        await tab.send()
        expect(sent()[0].headers['x-count']).toBe('1')
        expect(window.history.entries[0].options.headers.some(h => h.key === 'X-Count')).toBe(false)
    })
})

describe('the collections panel', () => {
    it('asks for a folder\'s name with the app\'s own dialog', async () => {
        const window = new FakeWindow(new FakeConfig({ collections: [{ id: 'c', name: 'Team', requests: [] }] }))
        const tab: any = window.openTab()
        await tab.addFolder(tab.collections[0])
        expect(window.prompted.name).toBe('PromptModalComponent')
        expect(window.config.saves).toBe(0)

        window.promptAnswer = ' Admin '
        const adding = tab.addFolder(tab.collections[0])
        // Saved by another window while the dialog is open.
        window.config.changeElsewhere(c => { c.collections[0].name = 'Team 2' })
        await adding
        expect(window.config.store.apiClient.collections).toMatchObject([{ name: 'Team 2', folders: [{ name: 'Admin' }] }])
    })
})

it('keeps the inputs of the lists that are saved while typing in them', () => {
    // Without trackBy every keystroke replaced the input, which lost the focus.
    const template = fs.readFileSync(path.join(__dirname, '../src/components/apiClientTab.component.pug'), 'utf8')
    const loops = [...template.matchAll(/\*ngFor='let \w+ of ([^;']+)([^']*)'/g)].map(([, list, rest]) => [list.trim(), rest])
    for (const list of ['collections', 'folderedRequests(col)', 'g.requests', 'environments', 'env.variables', 'cookiesService.cookies']) {
        const tracked = loops.filter(([name, rest]) => name === list && /trackBy: trackBy(Id|Index|Folder)$/.test(rest))
        expect([list, tracked.length]).toEqual([list, 1])
    }
    // Other objects with the same ids after a save.
    const tab: any = new FakeWindow().openTab()
    expect(tab.trackById(0, { id: 'a' })).toBe(tab.trackById(0, { id: 'a' }))
    expect(tab.trackByIndex(3)).toBe(3)
    expect(tab.trackByFolder(0, { folder: null })).toBe(tab.trackByFolder(1, { folder: null }))
})

describe('showing a response', () => {
    const show = (body: string) => {
        const tab: any = new FakeWindow().openTab()
        tab.response = { status: 200, statusText: 'OK', headers: {}, body, size: body.length, time: 1 }
        return tab
    }

    it('formats it once, not on every screen update', () => {
        const tab = show('{"a":"<b>"}')
        const format = jest.spyOn(tab.httpClient, 'formatJson')
        for (let i = 0; i < 5; i++) {
            expect(tab.getSearchHighlightedBody()).toBe('{\n  "a": "&lt;b&gt;"\n}')
        }
        expect(format).toHaveBeenCalledTimes(1)
        tab.responseSearchOpen = true
        tab.responseSearchQuery = 'A'
        expect(tab.getSearchHighlightedBody()).toContain('"<mark>a</mark>"')
        tab.activeResponseTab = 'raw'
        tab.responseSearchOpen = false
        expect(tab.getSearchHighlightedBody()).toBe('{"a":"&lt;b&gt;"}')
        tab.response = { ...tab.response, body: '[1]' }
        expect(tab.getSearchHighlightedBody()).toBe('[1]')
    })

    it('shows the start of a very long one', () => {
        const tab = show('x'.repeat(3_000_000))
        expect(tab.getSearchHighlightedBody()).toHaveLength(2_000_000)
        expect(tab.isResponseCut()).toBe(true)
        expect(tab.getFormattedBody()).toHaveLength(3_000_000)
        expect(show('short').isResponseCut()).toBe(false)
    })
})
