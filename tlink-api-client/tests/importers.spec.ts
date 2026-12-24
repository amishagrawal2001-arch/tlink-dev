import { importPostman } from '../src/services/importers'

const collection = (item: any[], extra = {}) => ({ info: { name: 'Shop' }, item, ...extra })
const get = (name: string, extra = {}) => ({ name, request: { method: 'GET', url: 'https://a.test/', ...extra } })
const bearer = (token: string) => ({ type: 'bearer', bearer: [{ key: 'token', value: token }] })

describe('importing a Postman collection', () => {
    it('gives requests the auth of their folder or collection', () => {
        const { collection: c, warnings } = importPostman(collection([
            get('plain'),
            { name: 'Admin', auth: bearer('folder'), item: [get('in folder'), { name: 'Deep', item: [get('deeper')] }, get('own', { auth: bearer('own') })] },
            { name: 'Public', auth: { type: 'noauth' }, item: [get('open')] },
        ], { auth: bearer('collection') }))
        const auth = Object.fromEntries(c.requests.map(r => [r.name, r.options.auth]))
        expect(auth['plain']).toEqual({ type: 'bearer', token: 'collection' })
        expect(auth['in folder']).toEqual({ type: 'bearer', token: 'folder' })
        expect(auth['deeper']).toEqual({ type: 'bearer', token: 'folder' })
        expect(auth['own']).toEqual({ type: 'bearer', token: 'own' })
        expect(auth['open']).toEqual({ type: 'none' })
        expect(warnings).toEqual([])
    })

    it('says what it left out', () => {
        const script = (exec: string[]) => [{ listen: 'test', script: { exec } }]
        const { warnings } = importPostman(collection([
            { ...get('signed', { auth: { type: 'hawk' } }), event: script(['pm.test("ok")']) },
            { ...get('empty script'), event: script(['']) },
        ], { event: script(['x()']) }))
        expect(warnings).toEqual([
            { path: 'Shop', message: 'scripts are not imported' },
            { path: '/signed', message: 'unsupported auth: hawk' },
            { path: '/signed', message: 'scripts are not imported' },
        ])
    })

    it('makes one form field for each file', () => {
        const file = (src: any) => ({ key: 'doc', type: 'file', src })
        const { collection: c } = importPostman(collection([get('up', {
            method: 'POST', body: { mode: 'formdata', formdata: [file(['/a.txt', '/b.txt']), file('/c.txt'), file(null), { key: 't', value: 'x' }] },
        })]))
        expect(c.requests[0].options.formData?.map(f => [f.kind, f.filePath ?? f.value])).toEqual([
            ['file', '/a.txt'], ['file', '/b.txt'], ['file', '/c.txt'], ['file', ''], ['text', 'x'],
        ])
    })
})
