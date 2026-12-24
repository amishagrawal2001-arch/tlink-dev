import { execFileSync } from 'child_process'
import { exportCode, exportCurl, importCurl } from '../src/services/curl'
import { request, startServer, TestServer } from './fakes'

const JSON_TYPE = { key: 'Content-Type', value: 'application/json', enabled: true }
const FORM_TYPE = { key: 'Content-Type', value: 'application/x-www-form-urlencoded', enabled: true }

describe('reading a cURL command', () => {
    it('reads every kind of quoting', () => {
        const at = (data: string) => importCurl(`curl https://a.test/ -H 'Content-Type: application/json' --data-raw ${data}`)
        // Chrome on macOS and Linux copies a body with a ' or ! in it as $'…'.
        expect(at(String.raw`$'{"note":"it\'s caf\u00e9 \xc3\xa9\u0021\\n"}'`).body).toBe(String.raw`{"note":"it's café é!\n"}`)
        expect(at(String.raw`'{"note":"it'\''s done"}'`).body).toBe('{"note":"it\'s done"}')
        expect(at(String.raw`"{\"a\":\"\$5 \d\"}"`).body).toBe(String.raw`{"a":"$5 \d"}`)
        expect(at('\'\'').body).toBe('')
        for (const quoted of [String.raw`$'it\'s'`, String.raw`'it'\''s'`]) {
            expect(at(quoted).url).toBe('https://a.test/')
        }
    })

    it('goes on after a line continuation, and stops where the command ends', () => {
        const r = importCurl('curl "https://a.test/it\'s" \\\n  -H \'A: 1\' \\\r\n  -H \'B: 2\' | jq .data > out.json')
        expect(r.url).toBe('https://a.test/it\'s')
        expect(r.headers.map(h => `${h.key}=${h.value}`)).toEqual(['A=1', 'B=2'])
    })

    it('reads short options written together with their value or with others', () => {
        expect(importCurl('curl -XDELETE https://a.test/item/1')).toMatchObject({ method: 'DELETE', url: 'https://a.test/item/1' })
        expect(importCurl('curl -sSL -XPUT -HA:1 https://a.test/')).toMatchObject({
            method: 'PUT', url: 'https://a.test/', headers: [{ key: 'A', value: '1', enabled: true }],
        })
        expect(importCurl('curl -sk https://a.test/').tls).toEqual({ rejectUnauthorized: false })
    })

    it('doesn\'t take the option after a switch for its value', () => {
        for (const option of ['-i', '-v', '--compressed', '-L', '--http2', '-s']) {
            expect(importCurl(`curl ${option} -X POST https://a.test/`)).toMatchObject({ method: 'POST', url: 'https://a.test/' })
        }
    })

    it('doesn\'t take the value of an option it skips for the address', () => {
        expect(importCurl('curl -o out.json --connect-timeout 5 a.test/x').url).toBe('http://a.test/x')
    })

    it('puts the data in the address with -G', () => {
        expect(importCurl('curl -G https://a.test/find -d q=1 --data-urlencode "name=a b&c"')).toMatchObject({
            method: 'GET', bodyType: 'none', body: '', url: 'https://a.test/find?q=1&name=a%20b%26c',
        })
    })

    it('reads -d as the form curl sends', () => {
        expect(importCurl('curl https://a.test/ -d user=me -d mail=me%40a.test')).toMatchObject({
            method: 'POST', bodyType: 'urlencoded', body: 'user=me\nmail=me@a.test', headers: [FORM_TYPE],
        })
        // Text the form editor would send differently stays as it is.
        expect(importCurl('curl https://a.test/ -d \'{"a": 1}\'')).toMatchObject({
            bodyType: 'text', body: '{"a": 1}', headers: [FORM_TYPE],
        })
        expect(importCurl('curl https://a.test/ -d note=a%26b')).toMatchObject({ bodyType: 'text', body: 'note=a%26b' })
    })

    it('reads JSON and files', () => {
        expect(importCurl('curl https://a.test/ --json \'{"a":1}\'')).toMatchObject({ method: 'POST', bodyType: 'json', body: '{"a":1}' })
        expect(importCurl('curl https://a.test/ --json @/tmp/up.json')).toMatchObject({
            method: 'POST', bodyType: 'binary', binaryPath: '/tmp/up.json', headers: [JSON_TYPE, { key: 'Accept' }],
        })
        expect(importCurl('curl https://a.test/ --data-binary @/tmp/up.bin')).toMatchObject({
            method: 'POST', bodyType: 'binary', binaryPath: '/tmp/up.bin', body: '',
        })
        expect(importCurl('curl https://a.test/ -F note=hi -F \'doc=@/tmp/a b.txt;type=text/plain\'')).toMatchObject({
            method: 'POST',
            bodyType: 'form-data',
            formData: [
                { key: 'note', value: 'hi', kind: 'text', enabled: true },
                { key: 'doc', value: '', kind: 'file', filePath: '/tmp/a b.txt', enabled: true },
            ],
        })
    })

    it('reads logins, certificates and the proxy', () => {
        const pass = ['p', 'w'].join(':')
        expect(importCurl(`curl -u me:${pass} https://a.test/`).auth).toEqual({ type: 'basic', username: 'me', password: pass })
        const bearer = importCurl('curl https://a.test/ -H "Authorization: Bearer abc"')
        expect(bearer.auth).toEqual({ type: 'bearer', token: 'abc' })
        // With the header left in it was sent twice.
        expect(bearer.headers).toEqual([])
        expect(importCurl('curl --cert c.pem --key k.pem --cacert ca.pem -x corp:3128 -m 5 https://a.test/')).toMatchObject({
            tls: { clientCertPath: 'c.pem', clientKeyPath: 'k.pem', caPath: 'ca.pem' }, proxy: 'http://corp:3128', timeout: 5000,
        })
    })

    it('says what is wrong', () => {
        expect(() => importCurl('wget https://a.test')).toThrow('does not look like a cURL command')
        expect(() => importCurl('curl -X POST')).toThrow('No URL')
        expect(() => importCurl('curl https://a.test -H')).toThrow('Missing value for -H')
    })
})

describe('exporting', () => {
    let server: TestServer
    beforeAll(async () => { server = await startServer((_, res) => res.end('ok')) })
    afterAll(async () => server.close())

    /** Runs the command in a shell and gives what the server got. */
    const run = (command: string) => {
        // Not execFileSync: the server is in this process.
        return new Promise<any>((resolve, reject) => {
            const before = server.received.length
            require('child_process').execFile('sh', ['-c', `${command} -s --noproxy '*'`], (e: any) => e ? reject(e) : resolve(server.received[before]))
        })
    }
    const curlInstalled = (() => {
        try {
            execFileSync('curl', ['--version'])
            return true
        } catch {
            return false
        }
    })()
    const withCurl = curlInstalled ? it : it.skip

    withCurl('sends the form with both of its fields', async () => {
        const got = await run(exportCurl(request({ url: server.url, method: 'POST', bodyType: 'urlencoded', body: 'a=1 2\nb=x@y' })))
        expect(got.body.toString()).toBe('a=1+2&b=x%40y')
        expect(got.headers['content-type']).toBe('application/x-www-form-urlencoded')
    })

    withCurl('sends an apostrophe and a line break', async () => {
        const body = '{"note":"it\'s\n$HOME `x` \\\\ !"}'
        const got = await run(exportCurl(request({ url: server.url, method: 'PUT', bodyType: 'json', body })))
        expect(got.method).toBe('PUT')
        expect(got.body.toString()).toBe(body)
        expect(got.headers['content-type']).toBe('application/json')
    })

    withCurl('sends GraphQL, and text without calling it a form', async () => {
        const graphql = { query: '{ me }', variables: '{"a":1}', operationName: '' }
        const got = await run(exportCurl(request({ url: server.url, method: 'POST', bodyType: 'graphql', graphql })))
        expect(JSON.parse(got.body.toString())).toEqual({ query: '{ me }', variables: { a: 1 }, operationName: null })
        const text = await run(exportCurl(request({ url: server.url, method: 'POST', bodyType: 'text', body: '@hi' })))
        expect(text.body.toString()).toBe('@hi')
        expect(text.headers['content-type']).toContain('text/plain')
    })

    it('has no body on a GET, and asks for the headers with -I', () => {
        expect(exportCurl(request({ bodyType: 'json', body: '{}' }))).toBe('curl \'https://api.test/items\'')
        expect(exportCurl(request({ method: 'HEAD' }))).toBe('curl -I \'https://api.test/items\'')
    })

    it('has the API key in the address, the certificate options and the whole proxy', () => {
        const command = exportCurl(request({
            url: 'https://{{host}}/items?a=1',
            auth: { type: 'apikey', apiKeyName: 'key', apiKeyValue: '{{key}}', apiKeyLocation: 'query' },
            tls: { rejectUnauthorized: false, caPath: '/ca.pem' },
            proxy: 'http://me@corp:3128',
            proxyPassword: 'pw',
        }))
        expect(command).toBe('curl \'https://{{host}}/items?a=1&key={{key}}\' -k --cacert \'/ca.pem\' -x \'http://me:pw@corp:3128\'')
        // As the user saved it before the password was kept apart.
        expect(exportCurl(request({ proxy: 'http://me:pw@corp:3128' }))).toContain('-x \'http://me:pw@corp:3128\'')
    })

    it('keeps {{variables}} in a form', () => {
        const form = request({ method: 'POST', bodyType: 'urlencoded', body: 'token={{ token }}\nb=2' })
        expect(exportCurl(form)).toContain('--data-raw \'token={{token}}&b=2\'')
        expect(exportCode(form, 'fetch')).toContain('body: "token={{token}}&b=2"')
    })

    it('gives back the same request when its own command is imported', () => {
        const original = request({
            method: 'POST', bodyType: 'json', body: '{"it\'s":"\\n"}', headers: [JSON_TYPE],
            auth: { type: 'basic', username: 'me', password: 'it\'s' },
        })
        expect(importCurl(exportCurl(original))).toMatchObject({
            url: original.url, method: 'POST', bodyType: 'json', body: original.body, headers: [JSON_TYPE], auth: original.auth,
        })
    })

    it('has the body, the address and the login in the code too', () => {
        const code = exportCode(request({
            method: 'POST', bodyType: 'urlencoded', body: 'a=1\nb=2',
            auth: { type: 'apikey', apiKeyName: 'key', apiKeyValue: 'k1', apiKeyLocation: 'query' },
        }), 'fetch')
        expect(code).toContain('"https://api.test/items?key=k1"')
        expect(code).toContain('body: "a=1&b=2"')
        expect(code).toContain('application/x-www-form-urlencoded')
    })
})
