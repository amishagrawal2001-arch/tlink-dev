import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import * as asar from '@electron/asar'
import { checkPackage, findSource, readableCode, trimPlugin } from './check-package-contents.mjs'

const COMPRESSED = `(()=>{${'var a=1;'.repeat(500)}})()`
const READABLE = '// Opens the connection\nfunction connect (host) {\n    return open(host)\n}\n'.repeat(20)

function write (root, files) {
    for (const [name, text] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true })
        fs.writeFileSync(path.join(root, name), text)
    }
}

function scratch (t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'package-contents-'))
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
    return dir
}

/** A packaged app's Resources folder; `files` are added to it, `app` to its app.asar. */
async function packaged (t, { files = {}, app = {} } = {}) {
    const dir = scratch(t)
    const resources = path.join(dir, 'Resources')
    write(resources, {
        'LICENSE.txt': 'license',
        'builtin-plugins/.stage-meta.json': '{}',
        'builtin-plugins/tlink-core/package.json': '{}',
        'builtin-plugins/tlink-core/dist/index.js': COMPRESSED,
        // The libraries are other people's code and stay as they are.
        'builtin-plugins/tlink-core/node_modules/lib/index.ts': READABLE,
        ...files,
    })
    write(path.join(dir, 'app'), {
        'package.json': '{}',
        'dist/main.js': COMPRESSED,
        'dist/main.js.LICENSE.txt': '/*! a library, MIT */\n'.repeat(50),
        'node_modules/lib/index.js': READABLE,
        'node_modules/lib/index.js.map': '{}',
        ...app,
    })
    await asar.createPackage(path.join(dir, 'app'), path.join(resources, 'app.asar'))
    return resources
}

test('a staged plugin keeps only what the app needs', t => {
    const dir = scratch(t)
    write(dir, {
        'package.json': '{}', 'README.md': '', 'BUG_FIXES.md': '', 'yarn.lock': '', '.gitignore': '',
        'src/index.ts': '', 'typings/index.d.ts': '', 'tests/a.spec.ts': '', 'webpack.config.mjs': '',
        'dist/index.js': '', 'dist/index.js.map': '', 'dist/530.index.js': '', 'dist/index.js.LICENSE.txt': '', 'dist/logo.png': '',
        'node_modules/lib/index.js': '', 'node_modules/lib/index.js.map': '',
    })
    trimPlugin(dir)
    assert.deepEqual(fs.readdirSync(dir).sort(), ['dist', 'node_modules', 'package.json'])
    assert.deepEqual(fs.readdirSync(path.join(dir, 'dist')).sort(), ['530.index.js', 'index.js', 'index.js.LICENSE.txt', 'logo.png'])
    assert.equal(fs.existsSync(path.join(dir, 'node_modules/lib/index.js')), true)
})

test('a clean package passes', async t => {
    const resources = await packaged(t)
    assert.deepEqual(findSource(resources), [])
    checkPackage(resources)
})

for (const [what, content, expected] of [
    ['source files of a plugin', { files: { 'builtin-plugins/tlink-core/src/index.ts': 'a' } }, 'builtin-plugins/tlink-core/src'],
    ['a source map of a plugin', { files: { 'builtin-plugins/tlink-core/dist/index.js.map': '{}' } }, 'builtin-plugins/tlink-core/dist/index.js.map'],
    ['uncompressed code of a plugin', { files: { 'builtin-plugins/tlink-core/dist/index.js': READABLE } }, 'builtin-plugins/tlink-core/dist/index.js is readable'],
    ['code that points at its map', { files: { 'builtin-plugins/tlink-core/dist/index.js': `${COMPRESSED}\n//# sourceMappingURL=index.js.map` } }, 'builtin-plugins/tlink-core/dist/index.js points at its source map'],
    ['a source map of the app', { app: { 'dist/bundle.js.map': '{}' } }, 'app.asar/dist/bundle.js.map'],
    ['uncompressed code of the app', { app: { 'dist/bundle.js': READABLE } }, 'app.asar/dist/bundle.js is readable'],
    ['build files of the app', { app: { 'webpack.config.mjs': '', 'tsconfig.json': '{}', 'index.pug': '' } }, 'app.asar/webpack.config.mjs'],
    ['license text that names our files', { files: { 'builtin-plugins/tlink-core/dist/index.js.LICENSE.txt': '/*! ./src/index.ts */' } }, 'builtin-plugins/tlink-core/dist/index.js.LICENSE.txt names a source file: ./src/index.ts'],
    ['an unpacked source map', { files: { 'app.asar.unpacked/dist/main.js.map': '{}' } }, 'app.asar.unpacked/dist/main.js.map'],
]) {
    test(`finds ${what}`, async t => {
        const resources = await packaged(t, content)
        const problems = findSource(resources)
        assert.ok(problems.some(x => x.startsWith(expected)), problems.join('\n'))
        assert.throws(() => checkPackage(resources), /source code or build files/)
    })
}

test('needs the license, and at least one plugin', async t => {
    const resources = await packaged(t)
    fs.rmSync(path.join(resources, 'LICENSE.txt'))
    fs.rmSync(path.join(resources, 'builtin-plugins/tlink-core'), { recursive: true })
    assert.deepEqual(findSource(resources), ['builtin-plugins has no plugins', 'LICENSE.txt is missing'])
})

test('tells readable from compressed code', () => {
    assert.equal(readableCode(COMPRESSED), null)
    assert.match(readableCode(READABLE), /readable/)
    // The source map of a style sheet, with its text, inside the code.
    assert.match(readableCode(`${COMPRESSED};x={sources:["webpack://./src/components/a.component.scss"],sourcesContent:["a{}"]}`), /names a source file/)
    // A library's own package.json.
    assert.equal(readableCode(`${COMPRESSED};x={types:"./lib/main.d.ts"}`), null)
    // A library that writes source maps itself.
    assert.equal(readableCode(`${COMPRESSED};r="//# sourceMappingURL=data:application/json;base64,"+b`), null)
    // Text with line breaks inside compressed code, such as templates.
    assert.equal(readableCode(`${COMPRESSED}\`${'<div>\n'.repeat(15)}\``), null)
})
