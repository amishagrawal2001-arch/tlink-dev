// node --experimental-strip-types --test app/lib/certificates.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import * as fs from 'node:fs'
import * as https from 'node:https'
import * as os from 'node:os'
import * as path from 'node:path'
import * as tls from 'node:tls'
import { trustedCertificates } from './certificates.ts'

/** A root certificate and a localhost certificate it signed, made for this run: what an HTTPS inspection shows. */
function inspection () {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'certificates-test-'))
    const openssl = (...args) => execFileSync('openssl', args, { cwd: dir, stdio: 'pipe' })
    openssl('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'root.key', '-out', 'root.pem', '-days', '2', '-subj', '/CN=Test Inspection Root')
    openssl('req', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'site.key', '-out', 'site.csr', '-subj', '/CN=localhost')
    fs.writeFileSync(path.join(dir, 'san.txt'), 'subjectAltName=DNS:localhost')
    openssl('x509', '-req', '-in', 'site.csr', '-CA', 'root.pem', '-CAkey', 'root.key', '-CAcreateserial', '-out', 'site.pem', '-days', '2', '-extfile', 'san.txt')
    const read = name => fs.readFileSync(path.join(dir, name), 'utf8')
    const files = { root: read('root.pem'), key: read('site.key'), cert: read('site.pem') }
    fs.rmSync(dir, { recursive: true })
    return files
}

const get = (port, ca) => new Promise((resolve, reject) => {
    https.get({ host: 'localhost', port, ca, agent: false }, response => {
        response.resume()
        resolve(response.statusCode)
    }).on('error', reject)
})

test('a site behind HTTPS inspection is trusted when the computer, or a CA file, trusts its root', async () => {
    const { root, key, cert } = inspection()
    const server = https.createServer({ key, cert }, (_, response) => response.end('ok'))
    await new Promise(resolve => server.listen(0, 'localhost', resolve))
    const { port } = server.address()
    try {
        await assert.rejects(get(port, trustedCertificates(undefined, () => [])), /certificate/)
        assert.equal(await get(port, trustedCertificates(undefined, () => [root])), 200)
        assert.equal(await get(port, trustedCertificates(root, () => [])), 200)
        // A CA file may hold several certificates.
        assert.equal(await get(port, trustedCertificates(`${tls.rootCertificates[0]}\n${root}`, () => [])), 200)
    } finally {
        server.close()
    }
})

test('the public authorities stay trusted next to a CA file and the computer\'s certificates, each listed once', () => {
    const list = trustedCertificates('from the file\n', () => ['from the computer', tls.rootCertificates[0]])
    assert.deepEqual(list, [...tls.rootCertificates.map(pem => pem.trim()), 'from the computer', 'from the file'])
})

test('still lists the public authorities when the computer\'s certificates can\'t be read', t => {
    t.mock.method(console, 'error', () => {})
    const failing = trustedCertificates(undefined, () => {
        throw new Error('no access')
    })
    assert.equal(failing.length, tls.rootCertificates.length)
    assert.equal(console.error.mock.callCount(), 1)
    assert.ok(trustedCertificates().length >= tls.rootCertificates.length)
})
