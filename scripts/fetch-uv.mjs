#!/usr/bin/env node
/**
 * Download the `uv` and `uvx` programs the app bundles, so AI Chat's
 * ready-made MCP servers that run on Python (Git, Read web pages, Time
 * zones) work without the user installing uv first.
 *
 *   node scripts/fetch-uv.mjs            # host platform only (ARCH env overrides the arch)
 *   node scripts/fetch-uv.mjs --all      # every platform
 *
 * Places them at:
 *   extras/uv/{mac-arm64|mac-x64|linux-x64|linux-arm64|linux-armv7|windows-x64|windows-arm64}/uv[.exe], uvx[.exe]
 *
 * AI Chat (tlink-chatgpt/src/mcp/bundledUv.ts) puts that folder at the END
 * of an MCP server's PATH, so a uv the user installed still wins.
 *
 * Each archive is checked against the SHA-256 pinned below before it's
 * unpacked: a release file that changed after we pinned it fails the build.
 * The binaries are gitignored; CI runs this before electron-builder copies
 * extras/ into the app's resources.
 *
 * Source: https://github.com/astral-sh/uv (MIT or Apache-2.0). Linux uses
 * the static musl builds, which run on any distribution.
 *
 * To move to another version: set VERSION, then take each archive's
 * checksum from its `.sha256` file in that release
 * (https://github.com/astral-sh/uv/releases/download/<version>/<archive>.sha256).
 * Pick a release that has been out for a couple of weeks.
 */
import * as childProcess from 'node:child_process'
import * as crypto from 'node:crypto'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import * as url from 'node:url'

const __dirname = url.fileURLToPath(new URL('.', import.meta.url))
const extrasDir = path.resolve(__dirname, '..', 'extras', 'uv')

/** Released 2026-11-24. */
const VERSION = '0.13.10'

/** Keep the folder names in step with platformDir() in tlink-chatgpt/src/mcp/bundledUv.ts. */
const PLATFORMS = {
    'mac-arm64': { target: 'aarch64-apple-darwin', archive: 'tar.gz', sha256: 'e419bf07533bdbf48795fc793601c834dd79db57a8c49ce8e25cfe3a8639958d' },
    'mac-x64': { target: 'x86_64-apple-darwin', archive: 'tar.gz', sha256: '153e03197588204c04fc4c81cc4bafbfa4280222a385e4ee36a87aeec0ae63b4' },
    'linux-x64': { target: 'x86_64-unknown-linux-musl', archive: 'tar.gz', sha256: '5597970380083a340b7983af05a84824b4db1c62b7059c796935b7fd6dc95fd2' },
    'linux-arm64': { target: 'aarch64-unknown-linux-musl', archive: 'tar.gz', sha256: '68174084fe40b6300361c5b2038066120dc62c92920c22a0f31f6fc74b066b57' },
    'linux-armv7': { target: 'armv7-unknown-linux-musleabihf', archive: 'tar.gz', sha256: 'f6980b09607379c9974241da2ae11bde7960010d2f9b7a21099fae67ffbad30a' },
    'windows-x64': { target: 'x86_64-pc-windows-msvc', archive: 'zip', sha256: '297b3881fe1adfb922becc2c1613202abb41dc83ea5ff43d472aa087ca1f8683' },
    'windows-arm64': { target: 'aarch64-pc-windows-msvc', archive: 'zip', sha256: 'f223bcd3fa010174ffeeb885cc1d5334bb81388640c65baa5b8b42b47017337e' },
}

/** Map arch spellings (CI matrices use x86_64, amd64, armhf…) to Node's. */
function normalizeArch (raw) {
    const arch = String(raw || '').toLowerCase()
    if (arch === 'x86_64' || arch === 'amd64') { return 'x64' }
    if (arch === 'aarch64') { return 'arm64' }
    if (arch === 'armhf' || arch === 'armv7l') { return 'arm' }
    return arch
}

/** The host's folder name. ARCH wins: the macOS CI legs run on arm64 runners for both arches. */
function hostPlatform () {
    const arch = normalizeArch(process.env.ARCH || process.arch)
    if (process.platform === 'darwin') { return arch === 'arm64' ? 'mac-arm64' : 'mac-x64' }
    if (process.platform === 'win32') { return arch === 'arm64' ? 'windows-arm64' : 'windows-x64' }
    if (process.platform === 'linux') {
        if (arch === 'arm64') { return 'linux-arm64' }
        if (arch === 'arm') { return 'linux-armv7' }
        return 'linux-x64'
    }
    throw new Error(`No uv build for ${process.platform}/${arch}`)
}

function exeNames (platform) {
    return platform.startsWith('windows-') ? ['uv.exe', 'uvx.exe'] : ['uv', 'uvx']
}

function sha256 (buffer) {
    return crypto.createHash('sha256').update(buffer).digest('hex')
}

/** The file with this name anywhere under dir (the Unix archives keep them in a uv-<target>/ folder). */
function findFile (dir, name) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name)
        if (entry.isFile() && entry.name === name) { return full }
        if (entry.isDirectory()) {
            const found = findFile(full, name)
            if (found) { return found }
        }
    }
    return null
}

function unpack (archivePath, kind, outDir) {
    if (kind === 'zip' && process.platform === 'win32') {
        childProcess.execFileSync('powershell', ['-NoProfile', '-Command', `Expand-Archive -Path '${archivePath}' -DestinationPath '${outDir}' -Force`], { stdio: 'inherit' })
    } else if (kind === 'zip') {
        childProcess.execFileSync('unzip', ['-oq', archivePath, '-d', outDir], { stdio: 'inherit' })
    } else {
        childProcess.execFileSync('tar', ['-xzf', archivePath, '-C', outDir], { stdio: 'inherit' })
    }
}

/** Whether this platform's programs are already there, from this version. */
function alreadyPresent (platform) {
    const stamp = path.join(extrasDir, platform, 'VERSION')
    return exeNames(platform).every(name => fs.existsSync(path.join(extrasDir, platform, name)))
        && fs.existsSync(stamp) && fs.readFileSync(stamp, 'utf8').trim() === VERSION
}

async function fetchOne (platform) {
    const spec = PLATFORMS[platform]
    if (!spec) {
        throw new Error(`Unknown platform ${platform}. Known: ${Object.keys(PLATFORMS).join(', ')}`)
    }
    if (alreadyPresent(platform)) {
        console.log(`  ${platform}: uv ${VERSION} already present`)
        return
    }
    const archive = `uv-${spec.target}.${spec.archive}`
    const releaseUrl = `https://github.com/astral-sh/uv/releases/download/${VERSION}/${archive}`
    console.log(`  ${platform}: downloading ${archive}`)
    const response = await fetch(releaseUrl)
    if (!response.ok) {
        throw new Error(`Couldn't download ${releaseUrl}: ${response.status} ${response.statusText}`)
    }
    const buffer = Buffer.from(await response.arrayBuffer())
    const got = sha256(buffer)
    if (got !== spec.sha256) {
        throw new Error(`SHA-256 mismatch for ${archive}: expected ${spec.sha256}, got ${got}`)
    }
    console.log(`  ${platform}: checksum OK (${got.slice(0, 12)}…)`)

    const work = fs.mkdtempSync(path.join(os.tmpdir(), 'fetch-uv-'))
    try {
        const archivePath = path.join(work, archive)
        fs.writeFileSync(archivePath, buffer)
        const unpacked = path.join(work, 'out')
        fs.mkdirSync(unpacked)
        unpack(archivePath, spec.archive, unpacked)
        const outDir = path.join(extrasDir, platform)
        fs.rmSync(outDir, { recursive: true, force: true })
        fs.mkdirSync(outDir, { recursive: true })
        for (const name of exeNames(platform)) {
            const found = findFile(unpacked, name)
            if (!found) {
                throw new Error(`${name} isn't in ${archive}`)
            }
            fs.copyFileSync(found, path.join(outDir, name))
            if (process.platform !== 'win32') {
                fs.chmodSync(path.join(outDir, name), 0o755)
            }
        }
        fs.writeFileSync(path.join(outDir, 'VERSION'), `${VERSION}\n`)
        console.log(`  ${platform}: installed to ${outDir}`)
    } finally {
        fs.rmSync(work, { recursive: true, force: true })
    }
}

const targets = process.argv.includes('--all') ? Object.keys(PLATFORMS) : [hostPlatform()]
console.log(`fetch-uv: version=${VERSION}, targets=${targets.join(',')}`)
try {
    for (const platform of targets) {
        await fetchOne(platform)
    }
    console.log('fetch-uv: done')
} catch (error) {
    console.error(`fetch-uv: ${error.message || error}`)
    process.exit(1)
}
