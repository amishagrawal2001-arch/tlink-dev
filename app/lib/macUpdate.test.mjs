// node --experimental-strip-types --test app/lib/macUpdate.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as crypto from 'node:crypto'
import * as fs from 'node:fs'
import * as http from 'node:http'
import * as os from 'node:os'
import * as path from 'node:path'
import { execFileSync, spawn } from 'node:child_process'

import { appBundleFor, downloadMacUpdate, macAssetName, pickMacUpdate, prepareMacInstall, RELEASES_DOWNLOAD_PREFIX } from './macUpdate.ts'

const sha = data => crypto.createHash('sha256').update(data).digest('hex')
const asset = (name, extra = {}) => ({
    name,
    browser_download_url: `${RELEASES_DOWNLOAD_PREFIX}v2.1.24/${name}`,
    size: 100,
    digest: `sha256:${'a'.repeat(64)}`,
    ...extra,
})
const release = {
    version: '2.1.24',
    assets: [
        asset('tlink-Nexterm-2.1.24-macos-arm64.dmg'),
        asset('tlink-Nexterm-2.1.24-macos-arm64-ollama.dmg', { digest: `sha256:${'b'.repeat(64)}` }),
        asset('tlink-Nexterm-2.1.24-macos-x64.dmg'),
        asset('tlink-Nexterm-2.1.24-setup-x64.exe'),
    ],
}

test('picks the dmg for this build', () => {
    const update = pickMacUpdate(release, { arch: 'arm64', ollama: true })
    assert.deepEqual(update, {
        version: '2.1.24',
        name: 'tlink-Nexterm-2.1.24-macos-arm64-ollama.dmg',
        url: `${RELEASES_DOWNLOAD_PREFIX}v2.1.24/tlink-Nexterm-2.1.24-macos-arm64-ollama.dmg`,
        size: 100,
        sha256: 'b'.repeat(64),
    })
    assert.equal(pickMacUpdate(release, { arch: 'x64', ollama: false })?.name, 'tlink-Nexterm-2.1.24-macos-x64.dmg')
    assert.equal(macAssetName('2.1.24', 'arm64', false), 'tlink-Nexterm-2.1.24-macos-arm64.dmg')
})

test('takes nothing it cannot check or that comes from elsewhere', () => {
    assert.equal(pickMacUpdate(release, { arch: 'x64', ollama: true }), null, 'no such build in the release')
    const name = 'tlink-Nexterm-2.1.24-macos-arm64.dmg'
    for (const changed of [
        { digest: null },
        { digest: 'md5:abc' },
        { browser_download_url: `https://example.com/${name}` },
        { browser_download_url: `${RELEASES_DOWNLOAD_PREFIX}v2.1.23/${name}` },
        { size: 0 },
    ]) {
        assert.equal(pickMacUpdate({ version: '2.1.24', assets: [asset(name, changed)] }, { arch: 'arm64', ollama: false }), null, JSON.stringify(changed))
    }
    assert.equal(pickMacUpdate({ ...release, version: '2.1.24/../x' }, { arch: 'arm64', ollama: false }), null)
    assert.equal(pickMacUpdate(release, { arch: 'ia32', ollama: false }), null)
})

test('finds the app bundle from the executable', () => {
    assert.equal(appBundleFor('/Applications/NexTerm.app/Contents/MacOS/NexTerm'), '/Applications/NexTerm.app')
    assert.equal(appBundleFor('/usr/local/bin/electron'), null)
})

function serve (body) {
    let requests = 0
    const server = http.createServer((_req, res) => {
        requests++
        res.writeHead(200, { 'content-length': body.length })
        res.end(body)
    })
    return new Promise(resolve => server.listen(0, '127.0.0.1', () => {
        const url = `http://127.0.0.1:${server.address().port}/`
        resolve({ server, requests: () => requests, fetchFn: () => fetch(url) })
    }))
}

test('downloads, checks and keeps the dmg; a second call reuses it', async () => {
    const body = crypto.randomBytes(300_000)
    const { server, requests, fetchFn } = await serve(body)
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mac-update-test-'))
    try {
        fs.writeFileSync(path.join(dir, 'tlink-Nexterm-2.1.20-macos-arm64.dmg'), 'old')
        fs.writeFileSync(path.join(dir, 'keep-me.txt'), 'not ours')
        const update = { version: '2.1.24', name: 'tlink-Nexterm-2.1.24-macos-arm64.dmg', url: 'x', size: body.length, sha256: sha(body) }
        const progress = []
        const file = await downloadMacUpdate(update, { dir, fetchFn, onProgress: percent => progress.push(percent) })
        assert.equal(file, path.join(dir, update.name))
        assert.deepEqual(fs.readFileSync(file), body)
        assert.equal(progress.at(-1), 100)
        assert.ok(progress.every((value, i) => i === 0 || value >= progress[i - 1]))
        assert.deepEqual(fs.readdirSync(dir).sort(), ['keep-me.txt', update.name], 'older downloads removed, other files kept')

        assert.equal(await downloadMacUpdate(update, { dir, fetchFn }), file)
        assert.equal(requests(), 1, 'reused, not fetched again')
    } finally {
        server.close()
        fs.rmSync(dir, { recursive: true, force: true })
    }
})

test('throws and leaves nothing when the download does not match', async () => {
    const body = crypto.randomBytes(5000)
    const { server, fetchFn } = await serve(body)
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mac-update-test-'))
    try {
        const update = { version: '2.1.24', name: 'tlink-Nexterm-2.1.24-macos-arm64.dmg', url: 'x', size: body.length, sha256: 'c'.repeat(64) }
        await assert.rejects(downloadMacUpdate(update, { dir, fetchFn }), /doesn't match/)
        assert.deepEqual(fs.readdirSync(dir), [])
        await assert.rejects(downloadMacUpdate(update, { dir, fetchFn: async () => ({ ok: false, status: 404, body: null }) }), /HTTP 404/)
    } finally {
        server.close()
        fs.rmSync(dir, { recursive: true, force: true })
    }
})

// A fake app bundle: Info.plist with an id and a version, and a marker file.
function makeApp (dir, id, version) {
    fs.mkdirSync(path.join(dir, 'Contents', 'MacOS'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'Contents', 'Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>${id}</string>
<key>CFBundleShortVersionString</key><string>${version}</string>
</dict></plist>
`)
    fs.writeFileSync(path.join(dir, 'Contents', 'MacOS', 'version.txt'), version)
}

function makeDmg (root, id, version) {
    const src = path.join(root, `dmg-src-${version}`)
    makeApp(path.join(src, 'NexTerm.app'), id, version)
    fs.symlinkSync('/Applications', path.join(src, 'Applications'))
    const dmg = path.join(root, `NexTerm-${version}.dmg`)
    execFileSync('/usr/bin/hdiutil', ['create', '-quiet', '-fs', 'HFS+', '-volname', 'NexTerm', '-srcfolder', src, '-format', 'UDZO', dmg])
    return dmg
}

const onMac = process.platform === 'darwin' ? {} : { skip: 'macOS only (hdiutil, ditto, plutil)' }

test('swaps the app once it has quit, then starts it again', onMac, async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mac-install-test-'))
    try {
        const apps = path.join(root, 'Applications')
        const target = path.join(apps, 'NexTerm.app')
        makeApp(target, 'org.tlink', '2.1.19')
        const dmg = makeDmg(root, 'org.tlink', '2.1.24')
        // Stands in for the running app.
        const app = spawn('/bin/sleep', ['2'])
        const prepared = await prepareMacInstall({ dmg, appBundle: target, version: '2.1.24', pid: app.pid, tmpDir: root })
        assert.ok(!('error' in prepared), prepared.error)
        assert.ok(fs.existsSync(path.join(apps, '.NexTerm-2.1.24-update.app')), 'new app copied next to the old one')
        assert.equal(fs.readFileSync(path.join(target, 'Contents', 'MacOS', 'version.txt'), 'utf8'), '2.1.19', 'old app untouched while running')

        // `open` replaced by a stub that records what it would start.
        const bin = path.join(root, 'bin')
        fs.mkdirSync(bin)
        fs.writeFileSync(path.join(bin, 'open'), `#!/bin/sh\necho "$1" >> "${path.join(root, 'opened')}"\n`, { mode: 0o755 })
        const swap = spawn('/bin/sh', [prepared.script, ...prepared.args], { env: { PATH: `${bin}:/usr/bin:/bin` } })
        const code = await new Promise(resolve => swap.on('exit', resolve))
        assert.equal(code, 0)
        assert.equal(fs.readFileSync(path.join(target, 'Contents', 'MacOS', 'version.txt'), 'utf8'), '2.1.24')
        assert.deepEqual(fs.readdirSync(apps), ['NexTerm.app'], 'no copy or old version left')
        assert.equal(fs.existsSync(dmg), false, 'download removed')
        assert.equal(fs.readFileSync(path.join(root, 'opened'), 'utf8').trim(), target)
    } finally {
        fs.rmSync(root, { recursive: true, force: true })
    }
})

test('starts the old version and shows the disk image when the swap is refused', onMac, async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mac-install-test-'))
    const apps = path.join(root, 'Applications')
    try {
        const target = path.join(apps, 'NexTerm.app')
        makeApp(target, 'org.tlink', '2.1.19')
        const dmg = makeDmg(root, 'org.tlink', '2.1.24')
        const prepared = await prepareMacInstall({ dmg, appBundle: target, version: '2.1.24', pid: 999999, tmpDir: root })
        assert.ok(!('error' in prepared), prepared.error)
        // Stands in for macOS refusing to move the app bundle.
        fs.chmodSync(apps, 0o555)
        const bin = path.join(root, 'bin')
        fs.mkdirSync(bin)
        fs.writeFileSync(path.join(bin, 'open'), `#!/bin/sh\necho "$1" >> "${path.join(root, 'opened')}"\n`, { mode: 0o755 })
        const swap = spawn('/bin/sh', [prepared.script, ...prepared.args], { env: { PATH: `${bin}:/usr/bin:/bin` } })
        assert.equal(await new Promise(resolve => swap.on('exit', resolve)), 1)
        assert.equal(fs.readFileSync(path.join(target, 'Contents', 'MacOS', 'version.txt'), 'utf8'), '2.1.19', 'old version still there')
        assert.deepEqual(fs.readFileSync(path.join(root, 'opened'), 'utf8').trim().split('\n'), [target, dmg])
        assert.ok(fs.existsSync(dmg), 'disk image kept for the user')
    } finally {
        fs.chmodSync(apps, 0o755)
        fs.rmSync(root, { recursive: true, force: true })
    }
})

test('refuses a disk image with another app or version', onMac, async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mac-install-test-'))
    try {
        const apps = path.join(root, 'Applications')
        const target = path.join(apps, 'NexTerm.app')
        makeApp(target, 'org.tlink', '2.1.19')
        const other = await prepareMacInstall({ dmg: makeDmg(root, 'com.example.other', '2.1.24'), appBundle: target, version: '2.1.24', pid: 1, tmpDir: root })
        assert.match(other.error, /holds com\.example\.other 2\.1\.24, not org\.tlink 2\.1\.24/)
        const older = await prepareMacInstall({ dmg: makeDmg(root, 'org.tlink', '2.1.22'), appBundle: target, version: '2.1.24', pid: 1, tmpDir: root })
        assert.match(older.error, /holds org\.tlink 2\.1\.22/)
        assert.deepEqual(fs.readdirSync(apps), ['NexTerm.app'], 'copies removed')
    } finally {
        fs.rmSync(root, { recursive: true, force: true })
    }
})

test('says so when it cannot write the app folder', onMac, async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mac-install-test-'))
    const apps = path.join(root, 'Applications')
    try {
        const target = path.join(apps, 'NexTerm.app')
        makeApp(target, 'org.tlink', '2.1.19')
        fs.chmodSync(apps, 0o555)
        const result = await prepareMacInstall({ dmg: path.join(root, 'none.dmg'), appBundle: target, version: '2.1.24', pid: 1, tmpDir: root })
        assert.match(result.error, /can't replace itself/)
    } finally {
        fs.chmodSync(apps, 0o755)
        fs.rmSync(root, { recursive: true, force: true })
    }
})
