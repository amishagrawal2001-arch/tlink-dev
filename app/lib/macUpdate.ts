// macOS updates. electron-updater hands macOS updates to Squirrel.Mac, which
// installs only apps signed with an Apple Developer ID; the macOS builds
// aren't, so Update used to open the release page. Instead the app downloads
// the release's dmg for its own build, checks it against the SHA-256 GitHub
// lists for the file, copies the new app next to the old one and, once the
// app has quit, swaps the two and starts it again.
//
// Node only (no electron import), so it can be tested outside the app.

import * as crypto from 'crypto'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { execFile } from 'child_process'
import { Readable, Transform } from 'stream'
import { pipeline } from 'stream/promises'
import type { ReadableStream as WebReadableStream } from 'stream/web'
import { promisify } from 'util'

const execFileAsync = promisify(execFile)

export const RELEASES_DOWNLOAD_PREFIX = 'https://github.com/amishagrawal2001-arch/tlink-dev/releases/download/'

/** A release asset as the GitHub API lists it. */
export interface ReleaseAsset {
    name: string
    browser_download_url: string
    size: number
    digest?: string | null
}

/** The dmg to download for this build. */
export interface MacUpdate {
    version: string
    name: string
    url: string
    size: number
    sha256: string
}

/** The dmg's name for a version and build (scripts/build-macos.mjs). */
export function macAssetName (version: string, arch: string, ollama: boolean): string {
    return `tlink-Nexterm-${version}-macos-${arch}${ollama ? '-ollama' : ''}.dmg`
}

/**
 * The release's dmg for this build (architecture, with or without the
 * bundled Ollama), or null when the release has none or it isn't
 * downloadable from this repo's releases with a SHA-256 to check it by.
 */
export function pickMacUpdate (release: { version: string, assets: ReleaseAsset[] }, build: { arch: string, ollama: boolean }): MacUpdate | null {
    if (!/^\d+\.\d+\.\d+$/.test(release.version) || !['arm64', 'x64'].includes(build.arch)) {
        return null
    }
    const name = macAssetName(release.version, build.arch, build.ollama)
    const asset = release.assets.find(item => item.name === name)
    if (!asset) {
        return null
    }
    const sha256 = /^sha256:([0-9a-f]{64})$/i.exec(asset.digest ?? '')?.[1]
    const url = `${RELEASES_DOWNLOAD_PREFIX}v${release.version}/${name}`
    if (!sha256 || asset.browser_download_url !== url || !(asset.size > 0)) {
        return null
    }
    return { version: release.version, name, url, size: asset.size, sha256: sha256.toLowerCase() }
}

/** What downloadMacUpdate needs from fetch (Electron's net.fetch in the app). */
export type FetchLike = (url: string, init?: { headers?: Record<string, string>, signal?: AbortSignal }) => Promise<{ ok: boolean, status: number, body: unknown }>

// No data for this long: the connection is dropped and the download goes on
// from where it stopped. A 2.1.28 download hung at 47% for good: the
// connection stalled without an error and nothing timed it out.
const STALL_MS = 60_000
// Tries in a row that add nothing before the download fails.
const MAX_FRUITLESS_TRIES = 4
const RETRY_DELAY_MS = 3000

/** An HTTP answer that another try won't change (404, 403…). */
export class DownloadRefused extends Error {}

const DOWNLOAD_NAME = /^tlink-Nexterm-[\w.-]+-macos-[\w-]+\.dmg(?:\.part)?$/

export async function sha256File (file: string): Promise<string> {
    const hash = crypto.createHash('sha256')
    await pipeline(fs.createReadStream(file), hash)
    return hash.digest('hex')
}

/**
 * One request for the rest of a download into `part`, which holds `have`
 * bytes: of the whole file from its start, or, for a piece (`base` given: a
 * file inside the update pack), of the `size` bytes from `base` on. The
 * answer is appended when the server sends the range asked for; a whole file
 * starts `part` over for a whole-file download and is refused for a piece.
 * Gives up when no data comes for `stallMs`. Returns the size of `part`
 * afterwards, also when it fails (`error`): the next try goes on from there.
 */
async function fetchRest (url: string, options: { part: string, base?: number, have: number, size: number, fetchFn: FetchLike, stallMs: number, onBytes: (size: number) => void }): Promise<{ size: number, error?: Error }> {
    const { part, base, have } = options
    const piece = base !== undefined
    const from = (base ?? 0) + have
    const range = piece ? `bytes=${from}-${base + options.size - 1}` : from > 0 ? `bytes=${from}-` : null
    const controller = new AbortController()
    let timer = setTimeout(() => controller.abort(), options.stallMs)
    const awake = () => {
        clearTimeout(timer)
        timer = setTimeout(() => controller.abort(), options.stallMs)
    }
    try {
        const response = await options.fetchFn(url, { signal: controller.signal, ...range ? { headers: { Range: range } } : {} })
        if (response.status === 416) {
            // The range is past the end: what we have is wrong. Start again.
            fs.rmSync(part, { force: true })
            return { size: 0, error: new Error('Download failed: HTTP 416') }
        }
        if (!response.ok || !response.body) {
            const retry = response.status === 408 || response.status === 429 || response.status >= 500
            throw retry ? new Error(`Download failed: HTTP ${response.status}`) : new DownloadRefused(`Download failed: HTTP ${response.status}`)
        }
        // 206: the range asked for, appended. 200: the whole file again.
        if (response.status !== 206 && piece) {
            throw new DownloadRefused('The server sent the whole file, not the part asked for.')
        }
        const start = response.status === 206 ? have : 0
        let received = start
        const meter = new Transform({
            transform (chunk: Buffer, _encoding, callback) {
                awake()
                received += chunk.length
                options.onBytes(received)
                callback(null, chunk)
            },
        })
        await pipeline(Readable.fromWeb(response.body as WebReadableStream), meter, fs.createWriteStream(part, { flags: start > 0 ? 'a' : 'w' }))
        return { size: fs.statSync(part).size }
    } catch (error) {
        if (error instanceof DownloadRefused) {
            throw error
        }
        const size = fs.existsSync(part) ? fs.statSync(part).size : 0
        const failure = error instanceof Error ? error : new Error(String(error))
        return { size, error: controller.signal.aborted ? new Error(`The download stalled (no data for ${Math.round(options.stallMs / 1000)} s).`) : failure }
    } finally {
        clearTimeout(timer)
    }
}

/**
 * Downloads `size` bytes of `url` from `base` on (no `base`: the whole file)
 * into `part`, going on from what `part` already holds. A connection that
 * stalls or breaks is dropped and the next try goes on from where it
 * stopped. Throws when tries in a row add nothing (`part` is kept, for a
 * later try) or when the server refuses (DownloadRefused). Returns the size
 * of `part`: `size`, or less when the server ended the file early.
 */
export async function downloadPart (url: string, options: { part: string, base?: number, size: number, fetchFn: FetchLike, onBytes?: (size: number) => void, stallMs?: number, retryDelayMs?: number }): Promise<number> {
    const { base } = options
    let size = fs.existsSync(options.part) ? fs.statSync(options.part).size : 0
    if (size > options.size) {
        fs.rmSync(options.part, { force: true })
        size = 0
    }
    let fruitless = 0
    while (size < options.size) {
        options.onBytes?.(size)
        const before = size
        const { size: now, error } = await fetchRest(url, { part: options.part, base, have: size, size: options.size, fetchFn: options.fetchFn, stallMs: options.stallMs ?? STALL_MS, onBytes: options.onBytes ?? (() => null) })
        size = now
        if (!error) {
            break
        }
        fruitless = size > before ? 0 : fruitless + 1
        if (fruitless >= MAX_FRUITLESS_TRIES) {
            throw error
        }
        await new Promise(resolve => setTimeout(resolve, options.retryDelayMs ?? RETRY_DELAY_MS))
    }
    return size
}

/**
 * Downloads the dmg into `dir` (kept there, so a second check doesn't fetch
 * it again) and returns its path. A connection that stalls or breaks is
 * dropped and the download goes on from where it stopped, also from a
 * `.part` an earlier run left. Throws when tries in a row add nothing, or
 * when the file doesn't match the release's size and SHA-256 (nothing is left
 * behind then). Older downloads in `dir` are removed.
 */
export async function downloadMacUpdate (update: MacUpdate, options: { dir: string, fetchFn: FetchLike, onProgress?: (percent: number) => void, stallMs?: number, retryDelayMs?: number }): Promise<string> {
    const { dir, fetchFn, onProgress } = options
    fs.mkdirSync(dir, { recursive: true })
    const file = path.join(dir, update.name)
    const part = `${file}.part`
    for (const entry of fs.readdirSync(dir)) {
        if (entry !== update.name && entry !== path.basename(part) && DOWNLOAD_NAME.test(entry)) {
            fs.rmSync(path.join(dir, entry), { force: true })
        }
    }
    if (fs.existsSync(file)) {
        if (fs.statSync(file).size === update.size && await sha256File(file) === update.sha256) {
            onProgress?.(100)
            return file
        }
        fs.rmSync(file, { force: true })
    }

    let shown = -1
    const show = (size: number) => {
        // Never backwards: a try that starts over catches up before it shows more.
        const percent = Math.min(99, Math.floor(size * 100 / update.size))
        if (percent > shown) {
            shown = percent
            onProgress?.(percent)
        }
    }
    try {
        const size = await downloadPart(update.url, { part, size: update.size, fetchFn, onBytes: show, stallMs: options.stallMs, retryDelayMs: options.retryDelayMs })
        if (size !== update.size || await sha256File(part) !== update.sha256) {
            fs.rmSync(part, { force: true })
            throw new Error('The download doesn\'t match the release (size or SHA-256), so it wasn\'t used.')
        }
    } catch (error) {
        // A connection that kept failing leaves what came, for the next try to go on from.
        if (error instanceof DownloadRefused) {
            fs.rmSync(part, { force: true })
        }
        throw error
    }
    fs.renameSync(part, file)
    onProgress?.(100)
    return file
}

/** The .app bundle the running app is in, from process.execPath; null outside one. */
export function appBundleFor (execPath: string): string | null {
    const bundle = path.resolve(path.dirname(execPath), '..', '..')
    return bundle.endsWith('.app') && path.basename(path.dirname(execPath)) === 'MacOS' ? bundle : null
}

// Runs detached after the app quits: $1 the app's pid, $2 the app bundle,
// $3 the new bundle (copied next to it), $4 where the old one is kept until
// the new one is in place, $5 the download, removed once the new version is
// in place, $6 what to open when it can't be (the dmg, or the release page
// for an update made of changed files). Gives up (and removes the copy) if
// the app is still running after 10 minutes: a quit the user cancelled. If
// macOS refuses the swap (App Management can stop an app changing an app
// bundle), the old version starts again and $6 opens, for the user to
// install the new one by hand.
export const SWAP_SCRIPT = `#!/bin/sh
pid="$1" target="$2" staged="$3" backup="$4" download="$5" fallback="$6"
waited=0
while kill -0 "$pid" 2>/dev/null; do
    if [ "$waited" -ge 600 ]; then
        rm -rf "$staged"
        exit 1
    fi
    sleep 1
    waited=$((waited + 1))
done
if mv "$target" "$backup"; then
    if mv "$staged" "$target"; then
        rm -rf "$backup"
        rm -rf "$download"
        open "$target"
        exit 0
    fi
    mv "$backup" "$target"
fi
rm -rf "$staged"
open "$target"
open "$fallback"
exit 1
`

export interface MacInstall {
    /** Run as `/bin/sh script ...args`, detached, then quit the app. */
    script: string
    args: string[]
}

async function plistValue (plist: string, key: string): Promise<string> {
    const { stdout } = await execFileAsync('/usr/bin/plutil', ['-extract', key, 'raw', plist])
    return stdout.trim()
}

/**
 * Where the new app is put together (next to the old one, so the swap is a
 * rename) and where the old one is kept during the swap; an error instead
 * when the app's folder can't be written (an app run from the dmg, a
 * translocated copy, another user's /Applications).
 */
export function swapPaths (appBundle: string, version: string): { staged: string, backup: string } | { error: string } {
    const parent = path.dirname(appBundle)
    try {
        fs.accessSync(parent, fs.constants.W_OK)
        fs.accessSync(appBundle, fs.constants.W_OK)
    } catch {
        return { error: `NexTerm can't replace itself in ${parent} (no write access).` }
    }
    const base = path.basename(appBundle, '.app')
    return { staged: path.join(parent, `.${base}-${version}-update.app`), backup: path.join(parent, `.${base}-previous.app`) }
}

/** Null when `staged` is the same app as `appBundle` at `version`, else what's wrong (`staged` is removed then). */
export async function checkStagedApp (appBundle: string, staged: string, version: string): Promise<string | null> {
    try {
        const plist = (bundle: string) => path.join(bundle, 'Contents', 'Info.plist')
        const [id, newId, newVersion] = await Promise.all([
            plistValue(plist(appBundle), 'CFBundleIdentifier'),
            plistValue(plist(staged), 'CFBundleIdentifier'),
            plistValue(plist(staged), 'CFBundleShortVersionString'),
        ])
        if (id !== newId || newVersion !== version) {
            fs.rmSync(staged, { recursive: true, force: true })
            return `The update holds ${newId} ${newVersion}, not ${id} ${version}.`
        }
        return null
    } catch (error: any) {
        fs.rmSync(staged, { recursive: true, force: true })
        return `Couldn't read the new version's Info.plist: ${error?.message ?? error}`
    }
}

/** The swap script (SWAP_SCRIPT) written to a new folder under `tmpDir`; run it as `/bin/sh script ...args`. */
export function writeSwapScript (tmpDir?: string): string {
    const script = path.join(fs.mkdtempSync(path.join(tmpDir ?? os.tmpdir(), 'nexterm-swap-')), 'swap.sh')
    fs.writeFileSync(script, SWAP_SCRIPT, { mode: 0o700 })
    return script
}

/**
 * Gets the swap ready: checks the app's folder can be written (not for an
 * app run from the dmg, a translocated copy or another user's /Applications),
 * copies the new app out of the dmg next to the old one and checks it is the
 * same app at the expected version. Returns an error message instead when it
 * can't; the caller then opens the dmg for the user to drag the app over.
 */
export async function prepareMacInstall (options: { dmg: string, appBundle: string, version: string, pid: number, tmpDir?: string }): Promise<MacInstall | { error: string }> {
    const { dmg, appBundle, version, pid } = options
    const paths = swapPaths(appBundle, version)
    if ('error' in paths) {
        return paths
    }
    const { staged, backup } = paths
    const tmpDir = options.tmpDir ?? os.tmpdir()
    const mountPoint = fs.mkdtempSync(path.join(tmpDir, 'nexterm-update-'))
    let mounted = false
    try {
        await execFileAsync('/usr/bin/hdiutil', ['attach', dmg, '-nobrowse', '-noautoopen', '-readonly', '-mountpoint', mountPoint])
        mounted = true
        const appName = fs.readdirSync(mountPoint).find(entry => entry.endsWith('.app'))
        if (!appName) {
            return { error: 'The downloaded disk image has no app in it.' }
        }
        fs.rmSync(staged, { recursive: true, force: true })
        await execFileAsync('/usr/bin/ditto', [path.join(mountPoint, appName), staged])
    } catch (error: any) {
        fs.rmSync(staged, { recursive: true, force: true })
        return { error: `Couldn't copy the new version out of the disk image: ${error?.message ?? error}` }
    } finally {
        if (mounted) {
            await execFileAsync('/usr/bin/hdiutil', ['detach', mountPoint, '-quiet']).catch(() => execFileAsync('/usr/bin/hdiutil', ['detach', mountPoint, '-force', '-quiet']).catch(() => null))
        }
        fs.rmSync(mountPoint, { recursive: true, force: true })
    }

    const wrong = await checkStagedApp(appBundle, staged, version)
    if (wrong) {
        return { error: wrong }
    }
    return { script: writeSwapScript(tmpDir), args: [String(pid), appBundle, staged, backup, dmg, dmg] }
}
