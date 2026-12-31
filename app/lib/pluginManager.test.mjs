// node --experimental-strip-types --test app/lib/pluginManager.test.mjs
// Installs packages with the app's own plugin installer from a registry made
// for this run. npm's downloader (pacote) is patched to work with tar 8
// (app/patches): without the patch every install fails.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import * as fs from 'node:fs'
import * as http from 'node:http'
import { createRequire, registerHooks } from 'node:module'
import * as os from 'node:os'
import * as path from 'node:path'
import { after, before, test } from 'node:test'
import { gzipSync } from 'node:zlib'

// The bundler finds these for the app
registerHooks({ resolve: (name, context, next) => next(name === './certificates' ? './certificates.ts' : name, context) })
globalThis.require = createRequire(import.meta.url)
const { PluginManager } = await import('./pluginManager.ts')

function header (name, size, { type = '0', link = '', mode = 0o644 } = {}) {
    const block = Buffer.alloc(512)
    block.write(name, 0)
    block.write(`${mode.toString(8).padStart(7, '0')}\0`, 100)
    block.write('0000000\x000000000\0', 108)
    block.write(`${size.toString(8).padStart(11, '0')}\0`, 124)
    block.write('00000000000\0        ', 136)
    block.write(type, 156)
    block.write(link, 157)
    block.write('ustar\x0000', 257)
    block.write(`${block.reduce((sum, byte) => sum + byte, 0).toString(8).padStart(6, '0')}\0 `, 148)
    return block
}

function entry (name, text, options) {
    const content = Buffer.from(text)
    return Buffer.concat([header(name, content.length, options), content, Buffer.alloc((512 - content.length % 512) % 512)])
}

const manifest = name => entry('package/package.json', JSON.stringify({ name, version: '1.0.0', keywords: ['tlink-plugin'], bin: { tool: 'tool.js' } }))
const archive = (...entries) => gzipSync(Buffer.concat([...entries, Buffer.alloc(1024)]))

let folder
let server
let manager
let packages

before(async () => {
    folder = fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-manager-test-'))
    packages = {
        'tlink-one': archive(
            manifest('tlink-one'), entry('package/tool.js', '#!/usr/bin/env node\n'),
            entry('package/.gitignore', 'x'), entry('package/dist/index.js', 'one'.repeat(100000)),
        ),
        'tlink-two': archive(manifest('tlink-two'), entry('package/dist/index.js', 'two')),
        'tlink-tampered': archive(manifest('tlink-tampered'), entry('package/dist/index.js', 'not what was published')),
        'tlink-outside': archive(
            manifest('tlink-outside'), header('package/out', 0, { type: '2', link: path.join(folder, 'outside') }),
            entry('package/out/link.txt', 'x'), entry('package/../../../../up.txt', 'x'),
        ),
    }
    fs.mkdirSync(path.join(folder, 'outside'))
    server = http.createServer((request, response) => {
        const [, name] = request.url.split('/')
        if (!packages[name]) {
            response.statusCode = 404
            return response.end('{}')
        }
        if (request.url.endsWith('.tgz')) {
            return response.end(packages[name])
        }
        const published = name === 'tlink-tampered' ? Buffer.from('something else') : packages[name]
        const dist = {
            tarball: `http://127.0.0.1:${server.address().port}/${name}/-/${name}-1.0.0.tgz`,
            integrity: `sha512-${createHash('sha512').update(published).digest('base64')}`,
        }
        response.setHeader('Content-Type', 'application/json')
        response.end(JSON.stringify({ name, 'dist-tags': { latest: '1.0.0' }, versions: { '1.0.0': { name, version: '1.0.0', bin: { tool: 'tool.js' }, dist } } }))
    })
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    manager = new PluginManager(() => ({ registry: `http://127.0.0.1:${server.address().port}/`, cache: path.join(folder, 'cache') }))
})

after(() => {
    server.closeAllConnections()
    server.close()
    fs.rmSync(folder, { recursive: true, force: true })
})

const read = (...parts) => fs.readFileSync(path.join(folder, ...parts), 'utf8')

test('installs a plugin, keeps the others, and removes only the one asked for', async () => {
    const plugins = path.join(folder, 'plugins')
    const modules = path.join(plugins, 'node_modules')
    fs.mkdirSync(plugins)
    await manager.install(plugins, 'tlink-one', '1.0.0')
    assert.equal(read('plugins', 'node_modules', 'tlink-one', 'dist', 'index.js'), 'one'.repeat(100000))
    assert.deepEqual(fs.readdirSync(path.join(modules, 'tlink-one')).sort(), ['.npmignore', 'dist', 'package.json', 'tool.js'])
    if (process.platform !== 'win32') {
        assert.equal(fs.statSync(path.join(modules, 'tlink-one', 'dist', 'index.js')).mode & 0o777, 0o644)
        assert.equal(fs.statSync(path.join(modules, 'tlink-one', 'tool.js')).mode & 0o111, 0o111)
    }
    await manager.install(plugins, 'tlink-two', '1.0.0')
    assert.equal(read('plugins', 'node_modules', 'tlink-two', 'dist', 'index.js'), 'two')
    assert.ok(fs.existsSync(path.join(modules, 'tlink-one', 'package.json')))
    await manager.uninstall(plugins, 'tlink-one')
    assert.ok(!fs.existsSync(path.join(modules, 'tlink-one')))
    assert.ok(fs.existsSync(path.join(modules, 'tlink-two', 'package.json')))
})

test('refuses a download that is not what was published', async () => {
    const plugins = path.join(folder, 'tampered')
    fs.mkdirSync(plugins)
    await assert.rejects(manager.install(plugins, 'tlink-tampered', '1.0.0'), { code: 'EINTEGRITY' })
    assert.ok(!fs.existsSync(path.join(plugins, 'node_modules', 'tlink-tampered')))
})

test('writes nothing outside the plugin\'s folder', async () => {
    const plugins = path.join(folder, 'deep', 'plugins')
    fs.mkdirSync(plugins, { recursive: true })
    await manager.install(plugins, 'tlink-outside', '1.0.0').catch(() => null)
    assert.deepEqual(fs.readdirSync(path.join(folder, 'outside')), [])
    for (const dir of [folder, path.join(folder, 'deep'), plugins, path.join(plugins, 'node_modules')]) {
        assert.ok(!fs.existsSync(path.join(dir, 'up.txt')), dir)
    }
})
