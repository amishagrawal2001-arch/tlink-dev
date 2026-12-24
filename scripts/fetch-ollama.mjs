#!/usr/bin/env node
/**
 * Download the Ollama server that NexTerm bundles when
 * TLINK_BUNDLE_OLLAMA=1 is set at build time.
 *
 *   node scripts/fetch-ollama.mjs              # host platform/arch only
 *   node scripts/fetch-ollama.mjs --version v0.40.18
 *   node scripts/fetch-ollama.mjs --archive <file>   # an archive already on disk
 *
 * Ollama runs models with llama.cpp's `llama-server`, a separate program
 * it looks for next to itself (llm/llama_binary.go); without it every
 * chat fails with HTTP 500 "error starting llama-server". So the binary,
 * llama-server and the CPU libraries go in, in the archive's own layout,
 * at the paths app/lib/ollama.ts looks for:
 *   extras-ollama/mac/{ollama,llama-server,*.dylib,…}           (darwin, universal)
 *   extras-ollama/linux/bin/ollama + linux/lib/ollama/…         (linux, host-arch only)
 *   extras-ollama/windows/ollama.exe + windows/lib/ollama/…     (windows, host-arch only)
 * The GPU backends (subfolders such as cuda_v12, rocm, vulkan, mlx_*)
 * are left out: they are most of the download (the Windows archive is
 * 1.6 GB). The bundled server runs models on the CPU (and Metal on a
 * Mac); app/lib/ollama.ts starts an installed Ollama instead when there
 * is one.
 *
 * Each CI leg runs in a fresh clone, so fetching host-only keeps
 * cross-arch builds slim: the macOS leg ships only the mac binary, etc.
 * Re-running locally overwrites the host-platform slot in-place.
 *
 * The bundled binaries are gitignored (see .gitignore `extras-ollama/`
 * entries) — CI runs this before electron-builder pulls extras-ollama/
 * into the app resources via scripts/bundle-ollama.mjs.
 *
 * Source: https://github.com/ollama/ollama (MIT). No auth required;
 * releases are public. Pin the version so a mid-release bump doesn't
 * silently ship a new binary to users.
 *
 * Every archive is checked against SHA256 below before it is opened. To
 * move to another version: set DEFAULT_VERSION and take the checksums from
 * sha256sum.txt in that release.
 */
import * as fs from 'node:fs'
import * as path from 'node:path'
import * as url from 'node:url'
import * as childProcess from 'node:child_process'
import * as os from 'node:os'
import * as crypto from 'node:crypto'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'

const __dirname = url.fileURLToPath(new URL('.', import.meta.url))
const repoRoot = path.resolve(__dirname, '..')
const extrasDir = path.resolve(repoRoot, 'extras-ollama')

/**
 * Pin the ollama version explicitly. Bump deliberately with a PR
 * noting the behavioral diff — ollama is close to the AI chat UX so
 * a silent model-compat change could break first-run.
 */
const DEFAULT_VERSION = 'v0.40.18'

/** The archives of DEFAULT_VERSION. */
const SHA256 = {
    'ollama-darwin.tgz': '015261f434d31d7f0781f8ba6b59cc8e1f70ecb562a4e6db44dfdd5e02f7e562',
    'ollama-linux-amd64.tar.zst': 'b82649006cb5b54ed1237fa2d1a26a7f939a4fd03150033759acbff7ff315adf',
    'ollama-linux-arm64.tar.zst': '63f01dae3b65641866991e75e2aecb7aed8a4041f4c2c3c7d92862c5a47ebed6',
    'ollama-windows-amd64.zip': 'ca97292ac1e9acc77fcf473bb2741fa6acd12e3798f261b419680068b7cc4c16',
    'ollama-windows-arm64.zip': '671d27e9f93e14662f3941d705e4b3626fc05bd120055f160489c80c9c552912',
}

const argv = process.argv.slice(2)
const versionArg = argv.find(a => a.startsWith('--version='))
    ?? (argv.indexOf('--version') >= 0 ? argv[argv.indexOf('--version') + 1] : null)
const VERSION = versionArg?.replace(/^--version=/, '') ?? process.env.OLLAMA_VERSION ?? DEFAULT_VERSION

/**
 * Each archive's layout, relative to its root: where the ollama binary is
 * (`exeDir`) and the folder of llama-server and its libraries (`libDir`).
 * Ollama finds llama-server there (llm/llama_binary.go): next to itself on
 * macOS, in lib/ollama beside ollama.exe on Windows, in ../lib/ollama
 * from bin/ on Linux. The bundle keeps the same layout.
 */
export const LAYOUTS = {
    darwin: { exeDir: '', libDir: '', runner: 'llama-server' },
    linux: { exeDir: 'bin', libDir: 'lib/ollama', runner: 'llama-server' },
    win32: { exeDir: '', libDir: 'lib/ollama', runner: 'llama-server.exe' },
}

/** Normalize various arch spellings to the ollama asset's convention. */
export function normalizeArch (raw) {
    const a = String(raw || '').toLowerCase()
    if (a === 'x86_64' || a === 'amd64' || a === 'x64') { return 'amd64' }
    if (a === 'aarch64' || a === 'arm64') { return 'arm64' }
    return a
}

/**
 * Describe the host build leg. `ARCH` env overrides process.arch so
 * cross-arch CI legs (macos-15 running both arm64 and x86_64 matrices)
 * pick the right asset per leg.
 */
function detectHost () {
    const arch = normalizeArch(process.env.ARCH || process.arch)
    if (process.platform === 'darwin') {
        // Ollama ships a single universal darwin tgz — same binaries for both archs,
        // flat: ollama, llama-server and the libraries side by side.
        return { platform: 'darwin', arch, dir: 'mac', exe: 'ollama', archive: 'ollama-darwin.tgz', extract: 'tgz', ...LAYOUTS.darwin }
    }
    if (process.platform === 'linux') {
        if (arch !== 'amd64' && arch !== 'arm64') {
            // Ollama does not publish linux/armv7 builds. Soft-skip so
            // the tlink armhf leg stays green; the installer builds
            // without Ollama and the user installs it themselves.
            return null
        }
        return { platform: 'linux', arch, dir: 'linux', exe: 'ollama', archive: `ollama-linux-${arch}.tar.zst`, extract: 'zst', ...LAYOUTS.linux }
    }
    if (process.platform === 'win32') {
        if (arch !== 'amd64' && arch !== 'arm64') {
            return null
        }
        return { platform: 'win32', arch, dir: 'windows', exe: 'ollama.exe', archive: `ollama-windows-${arch}.zip`, extract: 'zip', ...LAYOUTS.win32 }
    }
    throw new Error(`Unsupported host platform: ${process.platform}`)
}

/** The checksum an archive must have. Of another version (--version), the one its release lists. */
export async function expectedSha256 (version, archive) {
    if (version === DEFAULT_VERSION) {
        return SHA256[archive]
    }
    const listUrl = `https://github.com/ollama/ollama/releases/download/${version}/sha256sum.txt`
    const res = await fetch(listUrl)
    if (!res.ok) {
        throw new Error(`Failed to download ${listUrl}: ${res.status} ${res.statusText}`)
    }
    const line = (await res.text()).split('\n').find(x => x.trim().endsWith(`/${archive}`))
    if (!line) {
        throw new Error(`No checksum for ${archive} in ${listUrl}`)
    }
    return line.trim().split(/\s+/)[0]
}

/** Download to a file. Throws, and leaves no file, when its checksum isn't the expected one. */
export async function downloadFile (fromUrl, destPath, sha256) {
    const res = await fetch(fromUrl, { redirect: 'follow' })
    if (!res.ok) {
        throw new Error(`Failed to download ${fromUrl}: ${res.status} ${res.statusText}`)
    }
    fs.mkdirSync(path.dirname(destPath), { recursive: true })
    const hash = crypto.createHash('sha256')
    let size = 0
    const measure = new Transform({
        transform (chunk, _encoding, done) {
            hash.update(chunk)
            size += chunk.length
            done(null, chunk)
        },
    })
    try {
        await pipeline(Readable.fromWeb(res.body), measure, fs.createWriteStream(destPath))
        const got = hash.digest('hex')
        if (!sha256 || got !== sha256) {
            throw new Error(`SHA-256 mismatch for ${path.basename(fromUrl)}: expected ${sha256}, got ${got}`)
        }
    } catch (err) {
        fs.rmSync(destPath, { force: true })
        throw err
    }
    return size
}

/**
 * Extract the downloaded archive into a temp dir and move the ollama
 * binary into place. We shell out to system tools (tar, unzip,
 * Expand-Archive) rather than adding a native zstd dep: CI images and
 * dev machines already carry these.
 */
function extract (archivePath, host) {
    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tlink-ollama-'))
    try {
        switch (host.extract) {
            case 'tgz':
                childProcess.execSync(`tar -xzf "${archivePath}" -C "${workDir}"`, { stdio: 'inherit' })
                break
            case 'zst':
                // -I zstd is widely supported (GNU tar >= 1.31, bsdtar).
                // ubuntu-24.04 CI images and modern macOS both ship tar
                // with zstd support. If this fails, `apt-get install zstd`
                // is the fix on the runner.
                childProcess.execSync(`tar -I zstd -xf "${archivePath}" -C "${workDir}"`, { stdio: 'inherit' })
                break
            case 'zip':
                if (process.platform === 'win32') {
                    childProcess.execSync(
                        `powershell -Command "Expand-Archive -Path '${archivePath}' -DestinationPath '${workDir}' -Force"`,
                        { stdio: 'inherit' },
                    )
                } else {
                    childProcess.execSync(`unzip -qo "${archivePath}" -d "${workDir}"`, { stdio: 'inherit' })
                }
                break
            default:
                throw new Error(`Unknown extract kind: ${host.extract}`)
        }

        return installFromTree(workDir, host, extrasDir)
    } finally {
        fs.rmSync(workDir, { recursive: true, force: true })
    }
}

/**
 * Copy the server out of an extracted archive into `<extras>/<host.dir>`
 * (emptied first): the ollama binary, and the files at the top of its
 * library folder: llama-server and the CPU libraries (symlinks kept as
 * links). Subfolders are GPU backends and are left out. Throws when the
 * archive has no llama-server where Ollama will look for it.
 */
export function installFromTree (treeDir, host, extras) {
    const found = findBinary(treeDir, host.exe)
    if (!found) {
        throw new Error(`Binary ${host.exe} not found inside the archive`)
    }
    let root = path.dirname(found)
    if (host.exeDir) {
        if (path.basename(root) !== host.exeDir) {
            throw new Error(`Expected ${host.exe} in ${host.exeDir}/ inside the archive, found it at ${path.relative(treeDir, found)}`)
        }
        root = path.dirname(root)
    }
    const libSrc = path.join(root, host.libDir)
    if (!fs.existsSync(path.join(libSrc, host.runner))) {
        throw new Error(`${host.runner} not found at ${path.join(host.libDir || '.', host.runner)} beside ${host.exe} in the archive: Ollama couldn't run any model without it`)
    }

    const outDir = path.join(extras, host.dir)
    fs.rmSync(outDir, { recursive: true, force: true })
    const exeOut = path.join(outDir, host.exeDir, host.exe)
    const libOut = path.join(outDir, host.libDir)
    fs.mkdirSync(path.dirname(exeOut), { recursive: true })
    fs.mkdirSync(libOut, { recursive: true })
    fs.copyFileSync(found, exeOut)

    const copied = []
    const skipped = []
    for (const entry of fs.readdirSync(libSrc, { withFileTypes: true })) {
        const from = path.join(libSrc, entry.name)
        const to = path.join(libOut, entry.name)
        if (entry.isDirectory()) {
            skipped.push(entry.name)
        } else if (path.resolve(from) === path.resolve(found)) {
            // the ollama binary itself (macOS keeps it in the same folder): copied above
        } else if (entry.isSymbolicLink()) {
            const target = fs.readlinkSync(from)
            if (path.isAbsolute(target) || target.includes('/') || target.includes('\\')) {
                // a link out of the folder: copy what it points to
                fs.copyFileSync(from, to)
            } else {
                fs.symlinkSync(target, to)
            }
            copied.push(entry.name)
        } else if (entry.isFile()) {
            fs.copyFileSync(from, to)
            copied.push(entry.name)
        }
    }
    const runnerOut = path.join(libOut, host.runner)
    if (host.platform !== 'win32') {
        fs.chmodSync(exeOut, 0o755)
        fs.chmodSync(runnerOut, 0o755)
    }
    return { exe: exeOut, runner: runnerOut, copied, skipped }
}

/**
 * Run `llama-server --version` from the bundle, when this machine can run
 * it (same arch, or the universal macOS build): a missing library fails
 * here, in CI, instead of on the user's first chat.
 */
export function checkRunner (runnerPath, host, hostArch = normalizeArch(process.arch)) {
    if (host.platform !== process.platform || (host.platform !== 'darwin' && host.arch !== hostArch)) {
        return `not run (${host.platform}/${host.arch} build on ${process.platform}/${hostArch})`
    }
    const result = childProcess.spawnSync(runnerPath, ['--version'], { encoding: 'utf8', timeout: 60_000 })
    const output = `${result.stdout || ''}${result.stderr || ''}`.trim()
    if (result.error || result.status !== 0) {
        throw new Error(`${runnerPath} --version failed (${result.error?.message ?? `exit code ${result.status}`}): ${output.slice(0, 600)}`)
    }
    return output.split(/\r?\n/).find(line => /version/i.test(line)) ?? output.split(/\r?\n/)[0] ?? 'ok'
}

/** Depth-first scan for the exact filename. */
function findBinary (dir, name) {
    const entries = fs.readdirSync(dir, { withFileTypes: true })
    // Files first: the shallowest match is the archive's own binary.
    for (const entry of entries) {
        if (entry.isFile() && entry.name === name) { return path.join(dir, entry.name) }
    }
    for (const entry of entries) {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) {
            const nested = findBinary(full, name)
            if (nested) { return nested }
        }
    }
    return null
}

async function main () {
    const host = detectHost()
    if (!host) {
        console.log(`fetch-ollama: no release for ${process.platform}/${process.env.ARCH || process.arch} — skipping`)
        return
    }
    const outPath = path.join(extrasDir, host.dir, host.exeDir, host.exe)
    const runnerPath = path.join(extrasDir, host.dir, host.libDir, host.runner)
    const releaseUrl = `https://github.com/ollama/ollama/releases/download/${VERSION}/${host.archive}`
    const archiveArg = argv.find(a => a.startsWith('--archive='))?.replace(/^--archive=/, '')
        ?? (argv.indexOf('--archive') >= 0 ? argv[argv.indexOf('--archive') + 1] : null)

    console.log(`fetch-ollama: version=${VERSION}, target=${host.dir}/${path.join(host.exeDir, host.exe)} + ${path.join(host.libDir || '.', host.runner)}`)

    // Both, or fetch again: a bundle from before llama-server was included has only the binary.
    if (!archiveArg && fs.existsSync(outPath) && fs.existsSync(runnerPath)) {
        console.log(`  already present at ${path.join(extrasDir, host.dir)} — skipping. Delete it to force a refetch.`)
        console.log(`  llama-server: ${checkRunner(runnerPath, host)}`)
        return
    }

    let archive = archiveArg ? path.resolve(archiveArg) : null
    const tmpArchive = path.join(extrasDir, `.tmp-${host.dir}-${host.archive}`)
    if (!archive) {
        console.log(`  downloading ${releaseUrl}`)
        const size = await downloadFile(releaseUrl, tmpArchive, await expectedSha256(VERSION, host.archive))
        console.log(`  downloaded ${(size / 1024 / 1024).toFixed(1)} MiB, checksum OK`)
        archive = tmpArchive
    }

    try {
        const installed = extract(archive, host)
        const size = installed.copied.reduce((sum, name) => sum + fs.statSync(path.join(path.dirname(installed.runner), name)).size, fs.statSync(installed.exe).size)
        console.log(`  installed ${installed.exe}`)
        console.log(`  with ${installed.copied.length} files from ${host.libDir || 'the same folder'} (${(size / 1024 / 1024).toFixed(1)} MiB in all): ${installed.copied.join(', ')}`)
        if (installed.skipped.length) {
            console.log(`  left out (GPU backends): ${installed.skipped.join(', ')}`)
        }
        console.log(`  llama-server: ${checkRunner(installed.runner, host)}`)
    } finally {
        if (fs.existsSync(tmpArchive)) { fs.unlinkSync(tmpArchive) }
    }

    console.log('fetch-ollama: done')
}

if (process.argv[1] && path.resolve(process.argv[1]) === url.fileURLToPath(import.meta.url)) {
    main().catch(err => {
        console.error(`fetch-ollama: ${err.message || err}`)
        if (err.stack) { console.error(err.stack) }
        process.exit(1)
    })
}
