// node --experimental-strip-types --test app/lib/macPatch.test.mjs
// and the same in Electron, whose fs shows .asar files as folders:
// ELECTRON_RUN_AS_NODE=1 node_modules/.bin/electron --experimental-strip-types --test app/lib/macPatch.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as crypto from 'node:crypto'
import * as os from 'node:os'
import * as path from 'node:path'
import { Readable } from 'node:stream'
import './updaterTestHooks.mjs'

const fs = await import('original-fs')
const { downloadMacFiles, FilesUnusable, joinNeighbours, parseFileList, pickMacFiles, planFiles, prepareMacFilesInstall } = await import('./macPatch.ts')
const { RELEASES_DOWNLOAD_PREFIX } = await import('./macUpdate.ts')
const { buildUpdateFiles, detach } = await import('../../scripts/mac-update-files.mjs')

const onMac = process.platform === 'darwin' ? {} : { skip: 'macOS only (plutil, cp -c, ditto)' }
const sha = data => crypto.createHash('sha256').update(data).digest('hex')
const random = (size, seed) => {
    const out = Buffer.alloc(size)
    let block = Buffer.from(seed)
    for (let at = 0; at < size; at += 32) {
        block = crypto.createHash('sha256').update(block).digest()
        block.copy(out, at)
    }
    return out
}
const plist = version => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>CFBundleIdentifier</key><string>org.example.app</string><key>CFBundleShortVersionString</key><string>${version}</string></dict></plist>
`

/** Writes an app: path → data (Buffer or string), { data, mode } or { link }. */
function makeApp (dir, tree) {
    fs.mkdirSync(dir, { recursive: true })
    for (const [rel, spec] of Object.entries(tree)) {
        const full = path.join(dir, rel)
        fs.mkdirSync(path.dirname(full), { recursive: true })
        if (typeof spec === 'object' && typeof spec.link === 'string') {
            fs.symlinkSync(spec.link, full)
        } else {
            fs.writeFileSync(full, spec?.data ?? spec)
            fs.chmodSync(full, spec?.mode ?? 0o644)
        }
    }
    return dir
}

/** Everything in an app: path → type, mode and content (or link target). */
function snapshot (dir) {
    const found = {}
    const visit = rel => {
        for (const name of fs.readdirSync(path.join(dir, rel)).sort()) {
            const child = rel ? `${rel}/${name}` : name
            const full = path.join(dir, child)
            const stat = fs.lstatSync(full)
            if (stat.isSymbolicLink()) {
                found[child] = `link ${fs.readlinkSync(full)}`
            } else if (stat.isDirectory()) {
                found[child] = `dir ${(stat.mode & 0o7777).toString(8)}`
                visit(child)
            } else {
                found[child] = `file ${(stat.mode & 0o7777).toString(8)} ${sha(fs.readFileSync(full))}`
            }
        }
    }
    visit('')
    return found
}

/** An .asar archive with one file in it (Electron's fs only takes a real one for a folder). */
function asar (name, data) {
    const header = Buffer.from(JSON.stringify({ files: { [name]: { size: data.length, offset: '0' } } }))
    const padded = Math.ceil(header.length / 4) * 4
    const out = Buffer.alloc(16 + padded)
    out.writeUInt32LE(4, 0)
    out.writeUInt32LE(8 + padded, 4)
    out.writeUInt32LE(4 + padded, 8)
    out.writeUInt32LE(header.length, 12)
    header.copy(out, 16)
    return Buffer.concat([out, data])
}

const moved = random(100_000, 'moved')
const OLD = {
    'Contents/Info.plist': plist('1.0.0'),
    'Contents/MacOS/app': { data: random(150_000, 'app 1'), mode: 0o755 },
    'Contents/Resources/app.asar': asar('index.js', random(80_000, 'code 1')),
    'Contents/Resources/same.asar': asar('index.js', random(70_000, 'same code')),
    'Contents/Resources/same.bin': random(200_000, 'same'),
    'Contents/Resources/changed.txt': 'old text',
    'Contents/Resources/mode.txt': { data: 'same text, new mode', mode: 0o644 },
    // Unchanged and bigger than the gap that is loaded along: they part what is asked for into three.
    'Contents/Frameworks/same.bin': random(40_000, 'same, between'),
    'Contents/MacOS/same.bin': random(40_000, 'same, between too'),
    'Contents/Resources/gone.txt': 'not in the new version',
    'Contents/Resources/gone-dir/x.txt': 'nor this',
    'Contents/Resources/moved-from.bin': moved,
    'Contents/Frameworks/Lib.framework/Versions/A/Lib': random(50_000, 'lib A'),
    'Contents/Frameworks/Lib.framework/Versions/Current': { link: 'A' },
    'Contents/Frameworks/Lib.framework/Lib': { link: 'Versions/Current/Lib' },
}
const NEW = {
    'Contents/Info.plist': plist('1.0.1'),
    'Contents/MacOS/app': { data: random(150_000, 'app 2'), mode: 0o755 },
    'Contents/Resources/app.asar': asar('index.js', random(80_000, 'code 2')),
    'Contents/Resources/same.asar': asar('index.js', random(70_000, 'same code')),
    'Contents/Resources/same.bin': random(200_000, 'same'),
    'Contents/Resources/changed.txt': 'new text',
    'Contents/Resources/mode.txt': { data: 'same text, new mode', mode: 0o600 },
    'Contents/Frameworks/same.bin': random(40_000, 'same, between'),
    'Contents/MacOS/same.bin': random(40_000, 'same, between too'),
    'Contents/Resources/sub/moved-to.bin': moved,
    'Contents/Resources/new-1.txt': 'brand new, twice',
    'Contents/Resources/new-2.txt': 'brand new, twice',
    // First file of the pack (offset 0), and changed.
    'Contents/Frameworks/Lib.framework/Versions/B/Lib': random(50_000, 'lib B'),
    'Contents/Frameworks/Lib.framework/Versions/Current': { link: 'B' },
    'Contents/Frameworks/Lib.framework/Lib': { link: 'Versions/Current/Lib' },
}

/** A release made from NEW, an installed app made from OLD, and a fake server for the release's files. */
async function setup () {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nexterm-patch-test-'))
    const newApp = makeApp(path.join(root, 'release', 'NexTerm.app'), NEW)
    const out = path.join(root, 'release', 'tlink-Nexterm-1.0.1-macos-arm64')
    const list = await buildUpdateFiles(newApp, out, '1.0.1')
    const listFile = `${out}.changes.json.gz`
    const packFile = `${out}.changes.pack`
    const installed = makeApp(path.join(root, 'Applications', 'NexTerm.app'), OLD)
    const files = {
        version: '1.0.1', base: 'tlink-Nexterm-1.0.1-macos-arm64',
        listUrl: 'https://release.invalid/list', listSize: fs.statSync(listFile).size, listSha256: sha(fs.readFileSync(listFile)),
        packUrl: 'https://release.invalid/pack', packSize: fs.statSync(packFile).size,
    }
    const server = { requests: [], bytes: 0, wholeForRanges: false, failAfter: Infinity, corrupt: false, corruptEnd: false, cutAt: Infinity }
    const fetchFn = async (url, init) => {
        if (server.requests.length >= server.failAfter) {
            throw new Error('connection reset')
        }
        const file = url === files.listUrl ? listFile : packFile
        const range = init?.headers?.Range ?? null
        server.requests.push({ url, range })
        const size = fs.statSync(file).size
        const match = /^bytes=(\d+)-(\d*)$/.exec(range ?? '')
        const whole = !match || server.wholeForRanges
        const start = whole ? 0 : Number(match[1])
        const end = whole || !match[2] ? size - 1 : Number(match[2])
        let data = fs.readFileSync(file).subarray(start, end + 1)
        if (server.corrupt && file === packFile) {
            data = Buffer.from(data)
            data[0] ^= 0xff
        }
        if (server.corruptEnd && file === packFile) {
            data = Buffer.from(data)
            data[data.length - 1] ^= 0xff
        }
        if (data.length > server.cutAt && file === packFile) {
            // The connection breaks after `cutAt` bytes, and none works after that.
            server.failAfter = 0
            const some = data.subarray(0, server.cutAt)
            server.bytes += some.length
            return { ok: true, status: 206, body: Readable.toWeb(Readable.from((async function * () {
                yield some
                await new Promise(resolve => setTimeout(resolve, 20))
                throw new Error('connection reset')
            })())) }
        }
        server.bytes += data.length
        return { ok: true, status: whole ? 200 : 206, body: Readable.toWeb(Readable.from([data])) }
    }
    const options = { dir: path.join(root, 'updates'), appBundle: installed, fetchFn, fullSize: 10_000_000, retryDelayMs: 1 }
    return { root, newApp, installed, list, files, server, options }
}

test('picks the file list and pack for this build', () => {
    const asset = (name, extra = {}) => ({ name, browser_download_url: `${RELEASES_DOWNLOAD_PREFIX}v2.1.32/${name}`, size: 100, digest: `sha256:${'c'.repeat(64)}`, ...extra })
    const release = {
        version: '2.1.32',
        assets: [
            asset('tlink-Nexterm-2.1.32-macos-arm64-ollama.dmg'),
            asset('tlink-Nexterm-2.1.32-macos-arm64-ollama.changes.json.gz'),
            asset('tlink-Nexterm-2.1.32-macos-arm64-ollama.changes.pack', { size: 5000 }),
            asset('tlink-Nexterm-2.1.32-macos-x64.changes.json.gz', { digest: null }),
            asset('tlink-Nexterm-2.1.32-macos-x64.changes.pack'),
        ],
    }
    assert.deepEqual(pickMacFiles(release, { arch: 'arm64', ollama: true }), {
        version: '2.1.32',
        base: 'tlink-Nexterm-2.1.32-macos-arm64-ollama',
        listUrl: `${RELEASES_DOWNLOAD_PREFIX}v2.1.32/tlink-Nexterm-2.1.32-macos-arm64-ollama.changes.json.gz`,
        listSize: 100,
        listSha256: 'c'.repeat(64),
        packUrl: `${RELEASES_DOWNLOAD_PREFIX}v2.1.32/tlink-Nexterm-2.1.32-macos-arm64-ollama.changes.pack`,
        packSize: 5000,
    })
    // None for this build, no SHA-256 for the list, or from somewhere else: the dmg then.
    assert.equal(pickMacFiles(release, { arch: 'arm64', ollama: false }), null)
    assert.equal(pickMacFiles(release, { arch: 'x64', ollama: false }), null)
    const elsewhere = { ...release, assets: release.assets.map(a => ({ ...a, browser_download_url: a.browser_download_url.replace('github.com', 'example.com') })) }
    assert.equal(pickMacFiles(elsewhere, { arch: 'arm64', ollama: true }), null)
})

test('refuses file lists that reach outside the app or the pack', () => {
    const file = { type: 'file', mode: 0o644, size: 1, sha256: 'a'.repeat(64), offset: 0, csize: 3 }
    const list = entries => JSON.stringify({ format: 1, version: '1.0.1', packSize: 10, entries })
    const ok = [{ path: 'Contents', type: 'dir', mode: 0o755 }, { path: 'Contents/a', ...file }, { path: 'Contents/l', type: 'link', target: 'a' }]
    assert.equal(parseFileList(list(ok), 10).entries.length, 3)
    for (const [why, entries, packSize = 10] of [
        ['parent folder', [{ path: '..', type: 'dir', mode: 0o755 }]],
        ['absolute', [{ path: '/etc', type: 'dir', mode: 0o755 }]],
        ['not normalized', [{ path: 'Contents', type: 'dir', mode: 0o755 }, { path: 'Contents/./a', ...file }]],
        ['folder not listed first', [{ path: 'Contents/a', ...file }]],
        ['listed twice', [...ok, { path: 'Contents/a', ...file }]],
        ['past the pack', [{ path: 'a', ...file, offset: 8 }]],
        ['link out of the app', [{ path: 'Contents', type: 'dir', mode: 0o755 }, { path: 'Contents/l', type: 'link', target: '../../x' }]],
        ['absolute link', [{ path: 'l', type: 'link', target: '/etc/passwd' }]],
        ['bad hash', [{ path: 'a', ...file, sha256: 'xyz' }]],
        ['other pack size', ok, 11],
    ]) {
        assert.throws(() => parseFileList(list(entries), packSize), FilesUnusable, why)
    }
    assert.throws(() => parseFileList('{', 10), FilesUnusable)
    assert.throws(() => parseFileList(JSON.stringify({ format: 2, version: '1', packSize: 10, entries: [] }), 10), FilesUnusable)
})

test('downloads only what changed, neighbours with one request', async () => {
    const { root, list, files, server, options } = await setup()
    try {
        let size = null
        const percents = []
        const download = await downloadMacFiles(files, { ...options, onSize: bytes => { size = bytes }, onProgress: p => percents.push(p) })
        assert.equal(download.version, '1.0.1')
        const byPath = Object.fromEntries(list.entries.map(e => [e.path, e]))
        const want = ['Contents/MacOS/app', 'Contents/Resources/app.asar', 'Contents/Resources/changed.txt', 'Contents/Resources/new-1.txt', 'Contents/Frameworks/Lib.framework/Versions/B/Lib', 'Contents/Info.plist']
        // mode.txt lies between two files that are loaded, so it comes along.
        assert.equal(size, [...want, 'Contents/Resources/mode.txt'].reduce((sum, p) => sum + byPath[p].csize, 0))
        const pieces = server.requests.filter(r => r.url === files.packUrl)
        // new-1 and new-2 are one piece; same, moved and the mode change come from the installed app.
        const ends = (first, last) => `bytes=${byPath[first].offset}-${byPath[last].offset + byPath[last].csize - 1}`
        assert.deepEqual(pieces.map(x => x.range).sort(), [
            ends('Contents/Frameworks/Lib.framework/Versions/B/Lib', 'Contents/Frameworks/Lib.framework/Versions/B/Lib'),
            ends('Contents/Info.plist', 'Contents/MacOS/app'),
            ends('Contents/Resources/app.asar', 'Contents/Resources/new-1.txt'),
        ].sort())
        assert.deepEqual(fs.readdirSync(path.join(download.dir, 'objects')).sort(), want.map(p => byPath[p].sha256).sort())
        assert.ok(pieces.some(r => r.range.startsWith('bytes=0-')), 'the pack\'s first file is asked for as a range too')
        assert.equal(server.bytes, files.listSize + size)
        assert.equal(percents.at(-1), 100)
        assert.deepEqual(percents, [...percents].sort((a, b) => a - b))
        const plan = await planFiles(list, options.appBundle)
        assert.ok(plan.have[byPath['Contents/Resources/sub/moved-to.bin'].sha256].endsWith('moved-from.bin'))
    } finally {
        fs.rmSync(root, { recursive: true, force: true })
    }
})

test('goes on from the files already downloaded after a connection failure', async () => {
    const { root, files, server, options } = await setup()
    try {
        server.failAfter = 3
        await assert.rejects(downloadMacFiles(files, { ...options, stallMs: 1000 }), error => !(error instanceof FilesUnusable))
        const before = server.requests.length
        server.failAfter = Infinity
        assert.ok(await downloadMacFiles(files, options))
        // The list and the two pieces that came aren't asked for again.
        assert.equal(server.requests.slice(before).filter(r => r.url === files.listUrl).length, 0)
        assert.equal(server.requests.slice(before).length, 3 - 2)
    } finally {
        fs.rmSync(root, { recursive: true, force: true })
    }
})

test('goes on in the middle of neighbours, and not with parts of another release', async () => {
    for (const another of [false, true]) {
        const { root, list, files, server, options } = await setup()
        try {
            const at = p => list.entries.find(e => e.path === p)
            const first = at('Contents/Resources/app.asar')
            const last = at('Contents/Resources/new-1.txt')
            const until = last.offset + last.csize - 1
            // What is there breaks off in the third of the three requests.
            const objects = path.join(options.dir, `${files.base}.files`, 'objects')
            assert.ok(await downloadMacFiles(files, options))
            for (const p of ['Contents/Resources/app.asar', 'Contents/Resources/changed.txt', 'Contents/Resources/new-1.txt']) {
                fs.rmSync(path.join(objects, at(p).sha256))
            }
            server.cutAt = 30_000
            await assert.rejects(downloadMacFiles(files, options), error => !(error instanceof FilesUnusable))
            assert.equal(fs.readdirSync(objects).filter(name => name.endsWith('.part')).length, 1)
            if (another) {
                fs.writeFileSync(path.join(objects, '..', 'files.json.gz'), 'the list of another release')
            }
            server.cutAt = Infinity
            server.failAfter = Infinity
            server.requests.length = 0
            const percents = []
            const download = await downloadMacFiles(files, { ...options, onProgress: p => percents.push(p) })
            assert.deepEqual(server.requests.filter(x => x.url === files.packUrl).map(x => x.range), [`bytes=${first.offset + (another ? 0 : 30_000)}-${until}`])
            assert.equal(percents.at(-1), 100)
            assert.equal(fs.readdirSync(objects).filter(name => name.endsWith('.part')).length, 0)
            for (const name of fs.readdirSync(objects)) {
                assert.equal(sha(fs.readFileSync(path.join(download.dir, 'objects', name))), name)
            }
        } finally {
            fs.rmSync(root, { recursive: true, force: true })
        }
    }
})

test('joins files that lie close together in the pack', () => {
    const file = (offset, csize) => ({ path: `f${offset}`, type: 'file', mode: 0o644, size: 1, sha256: 'a'.repeat(64), offset, csize })
    const joined = files => joinNeighbours(files.map(x => file(...x))).map(x => [x.offset, x.size, x.files.length])
    const KB = 1024
    const MB = 1024 * KB
    assert.deepEqual(joined([]), [])
    assert.deepEqual(joined([[0, 10], [10, 5], [20, 5]]), [[0, 25, 3]])
    assert.deepEqual(joined([[0, 10], [10 + 32 * KB, 5]]), [[0, 15 + 32 * KB, 2]])
    assert.deepEqual(joined([[0, 10], [11 + 32 * KB, 5]]), [[0, 10, 1], [11 + 32 * KB, 5, 1]])
    // Not more than 4 MB in one request, but a bigger file stays whole.
    assert.deepEqual(joined([[0, 3 * MB], [3 * MB, MB], [4 * MB, 1]]), [[0, 4 * MB, 2], [4 * MB, 1, 1]])
    assert.deepEqual(joined([[0, 90 * MB], [90 * MB, 1], [90 * MB + 1, 1]]), [[0, 90 * MB, 1], [90 * MB, 2, 2]])
    // Files that overlap (a list made wrong) aren't joined.
    assert.deepEqual(joined([[0, 10], [5, 10]]), [[0, 10, 1], [5, 10, 1]])
})

test('falls back to the dmg when the pieces are no good or too big', async () => {
    for (const [why, change, expect] of [
        ['server ignores ranges', s => { s.server.wholeForRanges = true }, FilesUnusable],
        ['damaged pack', s => { s.server.corrupt = true }, FilesUnusable],
        ['damaged last file of neighbours', s => { s.server.corruptEnd = true }, FilesUnusable],
        ['list not the release\'s', s => { s.files.listSha256 = 'd'.repeat(64) }, FilesUnusable],
        ['list for another version', s => { s.files.version = '1.0.2' }, FilesUnusable],
    ]) {
        const s = await setup()
        try {
            change(s)
            await assert.rejects(downloadMacFiles(s.files, s.options), expect, why)
        } finally {
            fs.rmSync(s.root, { recursive: true, force: true })
        }
    }
    const s = await setup()
    try {
        // The changed files are more than 60% of the dmg: download the dmg instead.
        assert.equal(await downloadMacFiles(s.files, { ...s.options, fullSize: 1000 }), null)
        assert.equal(s.server.requests.filter(r => r.url === s.files.packUrl).length, 0)
    } finally {
        fs.rmSync(s.root, { recursive: true, force: true })
    }
})

test('puts the new version together next to the installed one', onMac, async () => {
    const { root, newApp, installed, files, options } = await setup()
    try {
        const before = snapshot(installed)
        const download = await downloadMacFiles(files, options)
        const prepared = await prepareMacFilesInstall({ download, appBundle: installed, version: '1.0.1', pid: 4242, releaseUrl: 'https://release.invalid/page', tmpDir: root })
        assert.ok(!('error' in prepared), prepared.error)
        const [pid, target, staged, backup, remove, fallback] = prepared.args
        assert.deepEqual([pid, target, remove, fallback], ['4242', installed, download.dir, 'https://release.invalid/page'])
        assert.equal(staged, path.join(root, 'Applications', '.NexTerm-1.0.1-update.app'))
        assert.equal(backup, path.join(root, 'Applications', '.NexTerm-previous.app'))
        assert.deepEqual(snapshot(staged), snapshot(newApp))
        assert.deepEqual(snapshot(installed), before, 'the installed app is left alone')
        assert.ok(fs.readFileSync(prepared.script, 'utf8').startsWith('#!/bin/sh'))
    } finally {
        fs.rmSync(root, { recursive: true, force: true })
    }
})

test('puts the new version together in its own folder where an administrator has to swap it in', onMac, async () => {
    const { root, newApp, installed, files, options } = await setup()
    const apps = path.join(root, 'Applications')
    try {
        const before = snapshot(installed)
        const download = await downloadMacFiles(files, options)
        fs.chmodSync(apps, 0o555)
        const updates = path.join(root, 'updates')
        const prepared = await prepareMacFilesInstall({ download, appBundle: installed, version: '1.0.1', pid: 4242, releaseUrl: 'https://release.invalid/page', tmpDir: root, stagingDir: updates, adminFolders: [apps] })
        assert.ok(!('error' in prepared), prepared.error)
        const [, target, staged, backup, remove, fallback, prompt] = prepared.args
        assert.deepEqual([target, remove, fallback], [installed, download.dir, 'https://release.invalid/page'])
        assert.equal(staged, path.join(updates, 'NexTerm-1.0.1-update.app'))
        assert.equal(backup, path.join(apps, '.NexTerm-previous.app'))
        assert.equal(prompt, `NexTerm wants to install version 1.0.1 in ${apps}.`)
        assert.deepEqual(snapshot(staged), snapshot(newApp))
        assert.deepEqual(snapshot(installed), before, 'the installed app is left alone')
        assert.deepEqual(fs.readdirSync(apps), ['NexTerm.app'])
        assert.match(fs.readFileSync(prepared.script, 'utf8'), /with administrator privileges/)
    } finally {
        fs.chmodSync(apps, 0o755)
        fs.rmSync(root, { recursive: true, force: true })
    }
})

test('says so when the new version can\'t be put together', onMac, async () => {
    const { root, installed, files, options } = await setup()
    try {
        const download = await downloadMacFiles(files, options)
        // A downloaded file went missing since.
        const object = fs.readdirSync(path.join(download.dir, 'objects'))[0]
        fs.rmSync(path.join(download.dir, 'objects', object))
        const prepared = await prepareMacFilesInstall({ download, appBundle: installed, version: '1.0.1', pid: 1, releaseUrl: 'https://release.invalid/page', tmpDir: root })
        assert.match(prepared.error, /^Couldn't put the new version together: The update is missing /)
        assert.ok(!fs.existsSync(path.join(root, 'Applications', '.NexTerm-1.0.1-update.app')), 'nothing left behind')
    } finally {
        fs.rmSync(root, { recursive: true, force: true })
    }
})

test('a busy disk image gets more goes, and one that stays mounted fails nothing', async t => {
    t.mock.method(console, 'warn', () => {})
    const image = busyFor => {
        const calls = []
        return { calls, pause: 1, run: args => {
            calls.push(args.join(' '))
            if (calls.length <= busyFor) {
                throw new Error('hdiutil: couldn\'t eject "disk4" - Resource busy')
            }
        } }
    }
    const free = image(0)
    assert.equal(await detach('/mnt/a', free), true)
    assert.deepEqual(free.calls, ['detach /mnt/a -force'])
    const busy = image(2)
    assert.equal(await detach('/mnt/a', busy), true)
    assert.equal(busy.calls.length, 3)
    const stuck = image(99)
    assert.equal(await detach('/mnt/a', stuck), false)
    assert.equal(stuck.calls.length, 5)
})
