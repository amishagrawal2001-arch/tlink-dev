// node --experimental-strip-types --test app/lib/macUpdate.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as crypto from 'node:crypto'
import * as fs from 'node:fs'
import * as http from 'node:http'
import * as os from 'node:os'
import * as path from 'node:path'
import { execFileSync, spawn } from 'node:child_process'
import './updaterTestHooks.mjs'

const { ADMIN_APPLESCRIPT, appBundleFor, downloadMacUpdate, macAssetName, pickMacUpdate, prepareMacInstall, RELEASES_DOWNLOAD_PREFIX, startInstall, swapPaths } = await import('./macUpdate.ts')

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

// A server that answers request n with handler(req, res, n); close() also drops hung connections.
function serveWith (handler) {
    const ranges = []
    const sockets = new Set()
    const server = http.createServer((req, res) => {
        ranges.push(req.headers.range ?? null)
        handler(req, res, ranges.length)
    })
    server.on('connection', socket => {
        sockets.add(socket)
        socket.on('close', () => sockets.delete(socket))
    })
    return new Promise(resolve => server.listen(0, '127.0.0.1', () => {
        const url = `http://127.0.0.1:${server.address().port}/`
        resolve({
            ranges: () => ranges,
            fetchFn: (_url, init) => fetch(url, init),
            close: () => {
                for (const socket of sockets) {
                    socket.destroy()
                }
                server.close()
            },
        })
    }))
}

const fast = { stallMs: 300, retryDelayMs: 10 }
const rangeStart = req => Number(/^bytes=(\d+)-$/.exec(req.headers.range ?? '')?.[1] ?? 0)
// The rest of the file from where the request's range starts, as a 206.
function sendRest (req, res, body) {
    const start = rangeStart(req)
    res.writeHead(206, { 'content-length': body.length - start, 'content-range': `bytes ${start}-${body.length - 1}/${body.length}` })
    res.end(body.subarray(start))
}

async function withDownloadDir (run) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mac-update-test-'))
    try {
        await run(dir)
    } finally {
        fs.rmSync(dir, { recursive: true, force: true })
    }
}

test('goes on from where a stalled connection stopped', async () => {
    const body = crypto.randomBytes(200_000)
    const { ranges, fetchFn, close } = await serveWith((req, res, n) => {
        if (n === 1) {
            // Part of the file, then nothing: the connection hangs without an error.
            res.writeHead(200, { 'content-length': body.length })
            res.write(body.subarray(0, 80_000))
            return
        }
        sendRest(req, res, body)
    })
    try {
        await withDownloadDir(async dir => {
            const update = { version: '2.1.30', name: 'tlink-Nexterm-2.1.30-macos-arm64.dmg', url: 'x', size: body.length, sha256: sha(body) }
            const progress = []
            const file = await downloadMacUpdate(update, { dir, fetchFn, onProgress: percent => progress.push(percent), ...fast })
            assert.deepEqual(fs.readFileSync(file), body)
            assert.equal(ranges().length, 2)
            assert.equal(ranges()[0], null)
            assert.match(ranges()[1], /^bytes=[1-9]\d*-$/, 'the second request asks for the rest only')
            assert.ok(progress.every((value, i) => i === 0 || value > progress[i - 1]), 'progress never goes back')
            assert.equal(progress.at(-1), 100)
            assert.deepEqual(fs.readdirSync(dir), [update.name])
        })
    } finally {
        close()
    }
})

test('starts again when the server sends the whole file instead of the rest', async () => {
    const body = crypto.randomBytes(150_000)
    const { ranges, fetchFn, close } = await serveWith((_req, res, n) => {
        res.writeHead(200, { 'content-length': body.length })
        if (n === 1) {
            res.write(body.subarray(0, 50_000))
            return
        }
        res.end(body)
    })
    try {
        await withDownloadDir(async dir => {
            const update = { version: '2.1.30', name: 'tlink-Nexterm-2.1.30-macos-arm64.dmg', url: 'x', size: body.length, sha256: sha(body) }
            const file = await downloadMacUpdate(update, { dir, fetchFn, ...fast })
            assert.deepEqual(fs.readFileSync(file), body)
            assert.equal(ranges().length, 2)
        })
    } finally {
        close()
    }
})

test('goes on from the part an earlier run left', async () => {
    const body = crypto.randomBytes(200_000)
    const { ranges, fetchFn, close } = await serveWith((req, res) => sendRest(req, res, body))
    try {
        await withDownloadDir(async dir => {
            const update = { version: '2.1.30', name: 'tlink-Nexterm-2.1.30-macos-arm64.dmg', url: 'x', size: body.length, sha256: sha(body) }
            fs.writeFileSync(path.join(dir, `${update.name}.part`), body.subarray(0, 120_000))
            fs.writeFileSync(path.join(dir, 'tlink-Nexterm-2.1.29-macos-arm64.dmg.part'), 'older')
            const file = await downloadMacUpdate(update, { dir, fetchFn, ...fast })
            assert.deepEqual(fs.readFileSync(file), body)
            assert.deepEqual(ranges(), ['bytes=120000-'])
            assert.deepEqual(fs.readdirSync(dir), [update.name], 'an older version\'s part is removed')
        })
    } finally {
        close()
    }
})

test('gives up after tries that bring nothing, keeping what came for the next time', async () => {
    const body = crypto.randomBytes(100_000)
    const { ranges, fetchFn, close } = await serveWith((_req, res, n) => {
        if (n === 1) {
            res.writeHead(200, { 'content-length': body.length })
            res.write(body.subarray(0, 30_000))
        }
        // Later requests get no answer at all.
    })
    try {
        await withDownloadDir(async dir => {
            const update = { version: '2.1.30', name: 'tlink-Nexterm-2.1.30-macos-arm64.dmg', url: 'x', size: body.length, sha256: sha(body) }
            await assert.rejects(downloadMacUpdate(update, { dir, fetchFn, ...fast }), /stalled/)
            assert.equal(ranges().length, 5, 'one try that brought data, then four that brought nothing')
            const part = path.join(dir, `${update.name}.part`)
            assert.ok(fs.existsSync(part) && fs.statSync(part).size > 0, 'the part stays for the next try')
        })
    } finally {
        close()
    }
})

test('fails at once when the server refuses the file', async () => {
    let calls = 0
    await withDownloadDir(async dir => {
        const update = { version: '2.1.30', name: 'tlink-Nexterm-2.1.30-macos-arm64.dmg', url: 'x', size: 10, sha256: 'c'.repeat(64) }
        await assert.rejects(downloadMacUpdate(update, { dir, fetchFn: async () => { calls++; return { ok: false, status: 403, body: null } }, ...fast }), /HTTP 403/)
        assert.equal(calls, 1)
        assert.deepEqual(fs.readdirSync(dir), [])
    })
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

test('puts the new version together in its own folder where an administrator has to swap it in', onMac, async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mac-install-test-'))
    const apps = path.join(root, 'Applications')
    try {
        const target = path.join(apps, 'NexTerm.app')
        makeApp(target, 'org.tlink', '2.1.19')
        fs.chmodSync(apps, 0o555)
        const updates = path.join(root, 'updates')
        assert.deepEqual(swapPaths(target, '2.1.24', { stagingDir: updates, adminFolders: [apps] }), {
            staged: path.join(updates, 'NexTerm-2.1.24-update.app'), backup: path.join(apps, '.NexTerm-previous.app'), admin: true,
        })
        // Only the folders an administrator's password is for (/Applications by default).
        assert.match(swapPaths(target, '2.1.24', { stagingDir: updates }).error, /can't replace itself/)
        fs.chmodSync(apps, 0o755)
        assert.equal(swapPaths(target, '2.1.24', { stagingDir: updates, adminFolders: [apps] }).admin, false, 'no password when the folder can be written')
    } finally {
        fs.chmodSync(apps, 0o755)
        fs.rmSync(root, { recursive: true, force: true })
    }
})

// Stands in for osascript: the real one without the password (the test has
// given the folder back its write access, as root has it), or a refusal, as
// when nobody gives an administrator's name and password.
function fakeOsascript (root, bin, allow) {
    fs.writeFileSync(path.join(bin, 'osascript'), `#!/bin/sh
for last; do case "$last" in "NexTerm wants"*) echo "$last" > "${path.join(root, 'prompt')}";; esac; done
${allow ? `left=$#
while [ "$left" -gt 0 ]; do
    arg="$1"; shift; left=$((left - 1))
    set -- "$@" "\${arg% with administrator privileges}"
done
exec /usr/bin/osascript "$@"` : 'echo "execution error: User canceled. (-128)" >&2\nexit 1'}
`, { mode: 0o755 })
}

/** An installation that needs a password, started; `app` stands in for the running NexTerm. */
async function adminInstall (allow, check) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mac-install-test-'))
    const apps = path.join(root, 'Applications')
    const target = path.join(apps, 'NexTerm.app')
    const app = spawn('/bin/sleep', ['60'])
    const quit = () => new Promise(resolve => {
        app.once('exit', resolve)
        app.kill()
    })
    const { PATH } = process.env
    try {
        makeApp(target, 'org.tlink', '2.1.19')
        const dmg = makeDmg(root, 'org.tlink', '2.1.24')
        fs.chmodSync(apps, 0o555)
        const updates = path.join(root, 'updates')
        const prepared = await prepareMacInstall({ dmg, appBundle: target, version: '2.1.24', pid: app.pid, tmpDir: root, stagingDir: updates, adminFolders: [apps] })
        assert.ok(!('error' in prepared), prepared.error)
        assert.equal(prepared.admin, true)
        const staged = path.join(updates, 'NexTerm-2.1.24-update.app')
        assert.equal(prepared.args[2], staged)
        assert.equal(fs.readFileSync(path.join(staged, 'Contents', 'MacOS', 'version.txt'), 'utf8'), '2.1.24')
        assert.deepEqual(fs.readdirSync(apps), ['NexTerm.app'], 'nothing written to the folder before the password')
        fs.chmodSync(apps, 0o755)
        // The 10 minutes a cancelled quit is waited for, shortened.
        fs.writeFileSync(prepared.script, fs.readFileSync(prepared.script, 'utf8').replace('-lt 600', '-lt 2'))
        const bin = path.join(root, 'bin')
        fs.mkdirSync(bin)
        fs.writeFileSync(path.join(bin, 'open'), `#!/bin/sh\necho "$1" >> "${path.join(root, 'opened')}"\n`, { mode: 0o755 })
        fakeOsascript(root, bin, allow)
        process.env.PATH = `${bin}:/usr/bin:/bin`
        const { allowed, ended } = startInstall(prepared)
        process.env.PATH = PATH
        const version = () => fs.readFileSync(path.join(target, 'Contents', 'MacOS', 'version.txt'), 'utf8')
        const opened = () => fs.existsSync(path.join(root, 'opened')) ? fs.readFileSync(path.join(root, 'opened'), 'utf8').trim().split('\n') : []
        assert.equal(await allowed, allow)
        assert.equal(fs.readFileSync(path.join(root, 'prompt'), 'utf8').trim(), `NexTerm wants to install version 2.1.24 in ${apps}.`)
        assert.equal(app.exitCode ?? app.signalCode, null, 'the app is still open when the password was asked for')
        assert.equal(version(), '2.1.19', 'and in place')
        await check({ apps, target, dmg, staged, ended, quit, version, opened })
        assert.equal(fs.existsSync(staged), false, 'the new copy is moved in or removed')
    } finally {
        process.env.PATH = PATH
        app.kill()
        fs.chmodSync(apps, 0o755)
        fs.rmSync(root, { recursive: true, force: true })
    }
}

test('swaps the app in with an administrator\'s password, once it has quit', onMac, async () => {
    await adminInstall(true, async ({ apps, target, dmg, ended, quit, version, opened }) => {
        await quit()
        await ended
        assert.equal(version(), '2.1.24')
        assert.deepEqual(fs.readdirSync(apps), ['NexTerm.app'], 'no old version left')
        assert.equal(fs.existsSync(dmg), false, 'download removed')
        assert.deepEqual(opened(), [target])
    })
})

test('leaves the app open and the download there when no administrator allows it', onMac, async () => {
    await adminInstall(false, async ({ dmg, ended, version, opened }) => {
        await ended
        assert.equal(version(), '2.1.19')
        assert.deepEqual(opened(), [], 'nothing opens')
        assert.ok(fs.existsSync(dmg), 'the next Update needs no download')
    })
})

test('starts the old version and shows the disk image when macOS refuses the swap', onMac, async () => {
    await adminInstall(true, async ({ apps, target, dmg, ended, quit, version, opened }) => {
        fs.chmodSync(apps, 0o555)
        await quit()
        await ended
        assert.equal(version(), '2.1.19', 'old version still there')
        assert.deepEqual(opened(), [target, dmg])
        assert.ok(fs.existsSync(dmg), 'disk image kept for the user')
    })
})

test('gives up when the app does not quit after the password', onMac, async () => {
    await adminInstall(true, async ({ dmg, ended, version, opened }) => {
        await ended
        assert.equal(version(), '2.1.19')
        assert.deepEqual(opened(), [], 'the app that is still open is left alone')
        assert.ok(fs.existsSync(dmg))
    })
})

test('hands paths to the administrator\'s script unchanged', onMac, () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mac-install-test-'))
    try {
        // The real osascript, without asking for the password.
        const lines = ADMIN_APPLESCRIPT.map(line => line.replace(' with administrator privileges', ''))
        assert.equal(lines.filter((line, i) => line !== ADMIN_APPLESCRIPT[i]).length, 1)
        const out = path.join(root, 'out')
        const args = [path.join(root, 'Application Support', 'NexTerm-2.1.24-update.app'), 'it\'s "quoted" $HOME `date` \\ back', '']
        execFileSync('/usr/bin/osascript', [...lines.flatMap(line => ['-e', line]), 'prompt', 'printf "%s|" "$@" > "$OUT"', ...args], { env: { ...process.env, OUT: out } })
        assert.equal(fs.readFileSync(out, 'utf8'), args.map(arg => `${arg}|`).join(''))
    } finally {
        fs.rmSync(root, { recursive: true, force: true })
    }
})
