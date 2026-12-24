import { API_CLIENT_SECRET_PATHS, readableRequestOptions, UNREADABLE_ADDRESS } from '../src/secretFields'
import { ENCRYPTED_SECRET_PREFIX, mapSecretPaths, openSecret, sealSecret } from '../../tlink-core/src/secrets'
import { clone, FakeWindow, request } from './fakes'

const cipher = {
    encrypt: (plain: string) => Buffer.from(plain).toString('base64'),
    decrypt: (data: string) => Buffer.from(data, 'base64').toString(),
}
/** The config as it is on disk. */
const onDisk = (window: FakeWindow) => {
    const store = clone(window.config.store)
    mapSecretPaths(store, API_CLIENT_SECRET_PATHS, value => sealSecret(cipher, value))
    return store
}

describe('the config file', () => {
    it('has no readable credentials', () => {
        const window = new FakeWindow()
        window.env.setVariable('token', 'EXTRACTED')
        const tab: any = window.openTab({ options: request({
            url: 'https://a.test/?key=URLKEY', method: 'POST', body: '{"password":"BODYPW"}', bodyType: 'json',
            formData: [{ key: 'pw', value: 'FORMPW', kind: 'text', enabled: true }],
            graphql: { query: '{ me }', variables: '{"pw":"GQLPW"}' },
            proxy: 'http://me:PROXYPW@corp:3128',
        }) })
        window.history.record(tab.snapshotOptions(), { status: 200, statusText: 'OK', headers: {}, body: 'ANSWER', size: 6, time: 1 })
        const text = JSON.stringify(onDisk(window))
        for (const secret of ['EXTRACTED', 'URLKEY', 'BODYPW', 'FORMPW', 'GQLPW', 'PROXYPW', 'ANSWER']) {
            expect([secret, text.includes(secret)]).toEqual([secret, false])
        }

        // Read again it is the same.
        const store = onDisk(window)
        mapSecretPaths(store, API_CLIENT_SECRET_PATHS, value => openSecret(cipher, value))
        expect(store).toEqual(clone(window.config.store))
    })

    it('has a saved request\'s proxy password encrypted and its address readable', () => {
        const window = new FakeWindow()
        const tab: any = window.openTab({ options: request({ proxy: 'http://me:p@ss:PROXYPW@corp:3128' }) })
        tab.newCollectionName = 'Team'
        tab.createCollection()
        tab.confirmSaveToCollection(tab.collections[0])
        const { options } = onDisk(window).apiClient.collections[0].requests[0]
        expect(options.url).toBe('https://api.test/items')
        expect(options.proxy).toBe('http://me@corp:3128')
        expect(options.proxyPassword).toMatch(ENCRYPTED_SECRET_PREFIX)
        tab.proxy = ''
        tab.loadRequest(tab.collections[0].requests[0])
        expect(tab.proxy).toBe('http://me:p@ss:PROXYPW@corp:3128')
    })

    it('leaves a variable that already exists as the user marked it', () => {
        const window = new FakeWindow()
        window.env.create('dev')
        window.env.setActive(window.env.environments[0].id)
        window.env.update({ ...window.env.environments[0], variables: [{ key: 'page', value: '1', enabled: true, secret: false }] })
        window.env.setVariable('page', '2')
        window.env.setVariable('token', 'x')
        expect(window.env.environments[0].variables).toEqual([
            { key: 'page', value: '2', enabled: true, secret: false }, { key: 'token', value: 'x', enabled: true, secret: true },
        ])
    })
})

it('a history entry of another computer is listed, not sent', () => {
    const foreign = `${ENCRYPTED_SECRET_PREFIX}AAAA`
    const window = new FakeWindow()
    window.history.record(request({ url: foreign, body: foreign }), { status: 200, statusText: 'OK', headers: {}, body: '', size: 0, time: 1 })
    const tab: any = window.openTab()
    tab.send = async () => { throw new Error('sent') }
    const before = clone(tab.snapshotOptions())
    expect(tab.historyUrl(window.history.entries[0])).toBe(UNREADABLE_ADDRESS)
    tab.rerunHistory(window.history.entries[0].id)
    expect(clone(tab.snapshotOptions())).toEqual(before)
    expect(window.notes.join()).toMatch(/another computer/)
    expect(readableRequestOptions(request({ body: foreign }))).toMatchObject({ unreadable: true, options: { body: '' } })
})
