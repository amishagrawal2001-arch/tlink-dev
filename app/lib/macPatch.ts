// macOS updates made of only the files that changed. A release has, next to
// each dmg, a list of every file in the app with its SHA-256
// (`<dmg name>.changes.json.gz`) and a pack with each file deflated on its own
// (`<dmg name>.changes.pack`, scripts/mac-update-files.mjs). The app hashes its
// own files, downloads from the pack (HTTP ranges, neighbours together) the
// ones it doesn't already have, and at Update puts the new app together next
// to the old one (a copy-on-write copy with the changed files put in), checks
// every file against the list and swaps the two as for a dmg (macUpdate.ts).
// Between releases on the same Electron that is tens of MB instead of the
// whole dmg.
//
// Node only (no electron import), so it can be tested outside the app. Files
// go through `original-fs`: Electron's own `fs` shows an .asar file (the app's
// app.asar) as a folder, so it can't be hashed by size, copied or replaced.
//
// 2.1.32 to 2.1.38 did use `fs` and failed at Update. They look for
// `.files.json.gz`/`.files.pack`; under the names above they don't find any
// and download the dmg, which works.

import * as crypto from 'crypto'
import * as fs from 'original-fs'
import * as path from 'path'
import * as zlib from 'zlib'
import { execFile } from 'child_process'
import { pipeline } from 'stream/promises'
import { Transform } from 'stream'
import { promisify } from 'util'
import {
    checkStagedApp, downloadPart, DownloadRefused, type FetchLike, macAssetName, type MacInstall,
    type ReleaseAsset, RELEASES_DOWNLOAD_PREFIX, sha256File, swapInstall, type SwapOptions, swapPaths,
} from './macUpdate'

const execFileAsync = promisify(execFile)

/** The release's file list and pack for this build. */
export interface MacFiles {
    version: string
    /** The dmg's name without `.dmg`: the files' names start with it. */
    base: string
    listUrl: string
    listSize: number
    listSha256: string
    packUrl: string
    packSize: number
}

export interface FileEntry { path: string, type: 'file', mode: number, size: number, sha256: string, offset: number, csize: number }
export interface DirEntry { path: string, type: 'dir', mode: number }
export interface LinkEntry { path: string, type: 'link', target: string }
export type Entry = FileEntry | DirEntry | LinkEntry

export interface FileList {
    format: 1
    version: string
    packSize: number
    entries: Entry[]
}

/** A downloaded update made of changed files: `dir` holds the list, the files and what was already here. */
export interface MacFilesDownload {
    version: string
    dir: string
}

/** The update can't be made from changed files (refused, damaged, not as listed): use the dmg. */
export class FilesUnusable extends Error {}

const FILES_DIR = /^tlink-Nexterm-[\w.-]+-macos-[\w-]+\.files$/
const SHA256 = /^[0-9a-f]{64}$/
// More than this share of the dmg to download: download the dmg instead.
const MAX_SHARE = 0.6
const PARALLEL_DOWNLOADS = 4
// Files at most this far apart in the pack come with one request (up to
// MAX_RUN bytes, unless one file alone is bigger): what lies between them is
// quicker to load along than another request is to answer. 2.1.60 to 2.1.61
// changed 5,540 files, most under 4 KB, and took minutes with a request each.
const MAX_GAP = 32 * 1024
const MAX_RUN = 4 * 1024 * 1024
const PARALLEL_HASHES = 8

/**
 * The release's file list and pack for this build (architecture, with or
 * without Ollama), or null when the release has none (older releases) or
 * they don't come from this repo's releases with a SHA-256 for the list.
 */
export function pickMacFiles (release: { version: string, assets: ReleaseAsset[] }, build: { arch: string, ollama: boolean }): MacFiles | null {
    if (!/^\d+\.\d+\.\d+$/.test(release.version) || !['arm64', 'x64'].includes(build.arch)) {
        return null
    }
    const base = macAssetName(release.version, build.arch, build.ollama).replace(/\.dmg$/, '')
    const find = (name: string) => release.assets.find(asset => asset.name === name)
    const list = find(`${base}.changes.json.gz`)
    const pack = find(`${base}.changes.pack`)
    if (!list || !pack) {
        return null
    }
    const listSha256 = /^sha256:([0-9a-f]{64})$/i.exec(list.digest ?? '')?.[1]
    const url = (name: string) => `${RELEASES_DOWNLOAD_PREFIX}v${release.version}/${name}`
    if (!listSha256 || list.browser_download_url !== url(list.name) || pack.browser_download_url !== url(pack.name) || !(list.size > 0) || !(pack.size > 0)) {
        return null
    }
    return { version: release.version, base, listUrl: list.browser_download_url, listSize: list.size, listSha256: listSha256.toLowerCase(), packUrl: pack.browser_download_url, packSize: pack.size }
}

function isInteger (value: unknown, max = Number.MAX_SAFE_INTEGER): value is number {
    return Number.isSafeInteger(value) && (value as number) >= 0 && (value as number) <= max
}

/** A path inside the app, written the one way (no `..`, `.`, `//`, leading or trailing `/`). */
function isInsidePath (value: string): boolean {
    return value.length > 0 && !value.includes('\0') && path.posix.normalize(value) === value && !path.posix.isAbsolute(value) && !value.split('/').includes('..') && value !== '.'
}

function parseJson (text: string): any {
    try {
        return JSON.parse(text)
    } catch {
        throw new FilesUnusable('The update\'s file list isn\'t valid JSON.')
    }
}

/**
 * The file list, checked: each entry's path inside the app and listed once,
 * its folder listed before it, files' bytes inside the pack, links pointing
 * inside the app. Throws FilesUnusable on anything else.
 */
export function parseFileList (text: string, packSize: number): FileList {
    const list = parseJson(text)
    if (list?.format !== 1 || typeof list.version !== 'string' || !isInteger(list.packSize) || list.packSize !== packSize || !Array.isArray(list.entries)) {
        throw new FilesUnusable('The update\'s file list isn\'t one this version reads.')
    }
    const types = new Map<string, string>()
    for (const entry of list.entries) {
        const where = typeof entry?.path === 'string' ? entry.path : '?'
        const bad = (why: string) => new FilesUnusable(`The update's file list has a bad entry (${where}: ${why}).`)
        if (!isInsidePath(where)) {
            throw bad('path')
        }
        if (types.has(where)) {
            throw bad('listed twice')
        }
        const parent = path.posix.dirname(where)
        if (parent !== '.' && types.get(parent) !== 'dir') {
            throw bad('its folder isn\'t listed before it')
        }
        if (entry.type === 'dir') {
            if (!isInteger(entry.mode, 0o7777)) {
                throw bad('mode')
            }
        } else if (entry.type === 'file') {
            if (!isInteger(entry.mode, 0o7777) || !isInteger(entry.size) || typeof entry.sha256 !== 'string' || !SHA256.test(entry.sha256) || !isInteger(entry.offset) || !isInteger(entry.csize) || entry.csize < 1 || entry.offset + entry.csize > list.packSize) {
                throw bad('file fields')
            }
        } else if (entry.type === 'link') {
            const { target } = entry
            if (typeof target !== 'string' || !target || target.includes('\0') || path.posix.isAbsolute(target) || path.posix.normalize(path.posix.join(parent, target)).split('/')[0] === '..') {
                throw bad('link target')
            }
        } else {
            throw bad('type')
        }
        types.set(where, entry.type)
    }
    return list as FileList
}

/** The gzipped file list's text; FilesUnusable when it doesn't unzip. */
function readFileList (file: string): string {
    try {
        return zlib.gunzipSync(fs.readFileSync(file)).toString('utf8')
    } catch {
        throw new FilesUnusable('The update\'s file list is damaged.')
    }
}

/** Runs `work` on every item, `limit` at a time; the first error stops new ones and is thrown. */
async function eachLimit<T> (items: T[], limit: number, work: (item: T) => Promise<void>): Promise<void> {
    let next = 0
    let failed: unknown = null
    const worker = async () => {
        while (failed === null && next < items.length) {
            const item = items[next++]
            try {
                await work(item)
            } catch (error) {
                failed ??= error
            }
        }
    }
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
    if (failed !== null) {
        throw failed instanceof Error ? failed : new Error(failed as string)
    }
}

/** Every file in `dir` (not following links): path inside it → size. */
function filesIn (dir: string): Map<string, number> {
    const found = new Map<string, number>()
    const visit = (rel: string) => {
        for (const entry of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
            const child = rel ? `${rel}/${entry.name}` : entry.name
            if (entry.isDirectory()) {
                visit(child)
            } else if (entry.isFile()) {
                found.set(child, fs.lstatSync(path.join(dir, child)).size)
            }
        }
    }
    visit('')
    return found
}

/**
 * What of the list the installed app already has. A listed file is hashed
 * where the app has a file of its size at its path; then, for what is still
 * missing, every other file of a missing size (a file moved or renamed).
 * Returns the files to download (one per content) and their packed size,
 * and where in the app each content already here is (by SHA-256).
 */
export async function planFiles (list: FileList, appBundle: string): Promise<{ need: FileEntry[], bytes: number, have: Record<string, string> }> {
    const files = list.entries.filter((entry): entry is FileEntry => entry.type === 'file')
    const installed = filesIn(appBundle)
    const have: Record<string, string> = {}
    const hashed = new Set<string>()
    const hashIfListed = async (rel: string, wanted: Set<string>) => {
        hashed.add(rel)
        const sha256 = await sha256File(path.join(appBundle, rel))
        if (wanted.has(sha256)) {
            have[sha256] ??= rel
        }
    }
    const all = new Set(files.map(entry => entry.sha256))
    await eachLimit(files.filter(entry => installed.get(entry.path) === entry.size), PARALLEL_HASHES, entry => hashIfListed(entry.path, all))
    const missing = files.filter(entry => !have[entry.sha256])
    const missingSizes = new Set(missing.map(entry => entry.size))
    const others = [...installed].filter(([rel, size]) => missingSizes.has(size) && !hashed.has(rel)).map(([rel]) => rel)
    await eachLimit(others, PARALLEL_HASHES, rel => hashIfListed(rel, new Set(missing.map(entry => entry.sha256))))
    const need = new Map<string, FileEntry>()
    for (const entry of files) {
        if (!have[entry.sha256] && !need.has(entry.sha256)) {
            need.set(entry.sha256, entry)
        }
    }
    const needed = [...need.values()].sort((a, b) => a.offset - b.offset)
    return { need: needed, bytes: needed.reduce((sum, entry) => sum + entry.csize, 0), have }
}

/** Files next to each other in the pack, downloaded with one request: `size` bytes from `offset` on. */
export interface Run { offset: number, size: number, files: FileEntry[] }

/** Puts files (sorted by their place in the pack) that lie close together into one run. */
export function joinNeighbours (files: FileEntry[]): Run[] {
    const runs: Run[] = []
    let run: Run | null = null
    for (const entry of files) {
        const gap = run ? entry.offset - run.offset - run.size : -1
        const end = entry.offset + entry.csize
        if (run && gap >= 0 && gap <= MAX_GAP && end - run.offset <= MAX_RUN) {
            run.size = end - run.offset
            run.files.push(entry)
        } else {
            run = { offset: entry.offset, size: entry.csize, files: [entry] }
            runs.push(run)
        }
    }
    return runs
}

/** Where a run is loaded to. The same app and list give the same runs, so a later try finds it again. */
function partName (run: Run): string {
    return run.files.length === 1 ? `${run.files[0].sha256}.part` : `${run.offset}-${run.size}.part`
}

/**
 * Inflates one file of a downloaded run into `target` and checks
 * it is the one listed; throws FilesUnusable and removes both when not.
 */
async function unpack (packed: { file: string, run: Run }, target: string, entry: FileEntry): Promise<void> {
    const start = entry.offset - packed.run.offset
    const hash = crypto.createHash('sha256')
    let size = 0
    const tap = new Transform({
        transform (chunk: Buffer, _encoding, callback) {
            hash.update(chunk)
            size += chunk.length
            callback(null, chunk)
        },
    })
    const temporary = `${target}.tmp`
    try {
        await pipeline(fs.createReadStream(packed.file, { start, end: start + entry.csize - 1 }), zlib.createInflateRaw(), tap, fs.createWriteStream(temporary))
    } catch {
        fs.rmSync(temporary, { force: true })
        fs.rmSync(packed.file, { force: true })
        throw new FilesUnusable(`A downloaded file (${entry.path}) is damaged.`)
    }
    if (size !== entry.size || hash.digest('hex') !== entry.sha256) {
        fs.rmSync(temporary, { force: true })
        fs.rmSync(packed.file, { force: true })
        throw new FilesUnusable(`A downloaded file (${entry.path}) isn't the one listed.`)
    }
    fs.renameSync(temporary, target)
}

/**
 * Downloads the files of the update that the app at `appBundle` doesn't
 * already have into `dir` (kept there: a later try goes on from what came,
 * a second check doesn't fetch them again). Returns null without
 * downloading them when they come to more than MAX_SHARE of `fullSize` (the
 * dmg's size): the dmg is then the better download. `onSize` gets the bytes
 * to download (with what lies between neighbours) before they start. Throws FilesUnusable when the update can't
 * be made this way (the dmg can), and other errors when the connection
 * keeps failing (what came is kept).
 */
export async function downloadMacFiles (files: MacFiles, options: { dir: string, appBundle: string, fetchFn: FetchLike, fullSize: number, onProgress?: (percent: number) => void, onSize?: (bytes: number) => void, stallMs?: number, retryDelayMs?: number }): Promise<MacFilesDownload | null> {
    const { fetchFn, onProgress } = options
    fs.mkdirSync(options.dir, { recursive: true })
    const work = path.join(options.dir, `${files.base}.files`)
    for (const entry of fs.readdirSync(options.dir)) {
        if (entry !== path.basename(work) && FILES_DIR.test(entry)) {
            fs.rmSync(path.join(options.dir, entry), { recursive: true, force: true })
        }
    }
    const objects = path.join(work, 'objects')
    fs.mkdirSync(objects, { recursive: true })
    const retry = { stallMs: options.stallMs, retryDelayMs: options.retryDelayMs }

    const listPath = path.join(work, 'files.json.gz')
    if (!fs.existsSync(listPath) || await sha256File(listPath) !== files.listSha256) {
        const part = `${listPath}.part`
        fs.rmSync(listPath, { force: true })
        fs.rmSync(part, { force: true })
        try {
            await downloadPart(files.listUrl, { part, size: files.listSize, fetchFn, ...retry })
        } catch (error: any) {
            fs.rmSync(part, { force: true })
            throw error instanceof DownloadRefused ? new FilesUnusable(error.message) : error
        }
        if (await sha256File(part) !== files.listSha256) {
            fs.rmSync(part, { force: true })
            throw new FilesUnusable('The update\'s file list doesn\'t match the release.')
        }
        fs.renameSync(part, listPath)
        // Parts are named by their place in the pack: with another list that may be another pack.
        for (const name of fs.readdirSync(objects).filter(x => x.endsWith('.part'))) {
            fs.rmSync(path.join(objects, name), { force: true })
        }
    }
    const list = parseFileList(readFileList(listPath), files.packSize)
    if (list.version !== files.version) {
        throw new FilesUnusable(`The update's file list is for ${list.version}, not ${files.version}.`)
    }

    const plan = await planFiles(list, options.appBundle)
    if (plan.bytes > MAX_SHARE * options.fullSize) {
        return null
    }
    fs.writeFileSync(path.join(work, 'have.json'), JSON.stringify(plan.have))
    const runs = joinNeighbours(plan.need)
    const total = runs.reduce((sum, run) => sum + run.size, 0)
    options.onSize?.(total)
    const wanted = new Set([...plan.need.map(entry => entry.sha256), ...runs.map(partName)])
    for (const name of fs.readdirSync(objects)) {
        if (!wanted.has(name)) {
            fs.rmSync(path.join(objects, name), { force: true })
        }
    }

    const received = new Map<Run, number>()
    let shown = -1
    const show = () => {
        let sum = 0
        for (const bytes of received.values()) {
            sum += bytes
        }
        // Never backwards: a file that starts over catches up before it shows more.
        const percent = total ? Math.min(99, Math.floor(sum * 100 / total)) : 99
        if (percent > shown) {
            shown = percent
            onProgress?.(percent)
        }
    }
    show()
    await eachLimit(runs, PARALLEL_DOWNLOADS, async run => {
        const missing = run.files.filter(entry => !fs.existsSync(path.join(objects, entry.sha256)))
        const part = path.join(objects, partName(run))
        if (missing.length) {
            try {
                await downloadPart(files.packUrl, {
                    part, base: run.offset, size: run.size, fetchFn, ...retry,
                    onBytes: bytes => {
                        received.set(run, bytes)
                        show()
                    },
                })
            } catch (error) {
                if (error instanceof DownloadRefused) {
                    fs.rmSync(part, { force: true })
                    throw new FilesUnusable(error.message)
                }
                throw error
            }
            for (const entry of missing) {
                await unpack({ file: part, run }, path.join(objects, entry.sha256), entry)
            }
        }
        fs.rmSync(part, { force: true })
        received.set(run, run.size)
        show()
    })
    onProgress?.(100)
    return { version: files.version, dir: work }
}

/** Removes a file, link (also one whose target is gone) or folder; nothing when there's none. */
function removePath (full: string): void {
    const stat = fs.lstatSync(full, { throwIfNoEntry: false })
    if (!stat) {
        return
    }
    if (stat.isDirectory()) {
        fs.rmSync(full, { recursive: true, force: true })
    } else {
        fs.unlinkSync(full)
    }
}

/** Copies `source` to `target` (a copy-on-write clone where the disk allows). */
function copyFile (source: string, target: string): void {
    fs.copyFileSync(source, target, fs.constants.COPYFILE_FICLONE)
}

/**
 * Makes `staged` (a copy of the installed app) the app the list describes:
 * removes what the new version doesn't have, makes its folders and links,
 * and keeps a file only when its SHA-256 is the listed one, else puts in the
 * downloaded one (or the same content from elsewhere in the installed app).
 * Every file ends up checked against the list.
 */
async function applyFileList (list: FileList, staged: string, sources: { objects: string, appBundle: string, have: Record<string, string> }): Promise<void> {
    const wanted = new Map(list.entries.map(entry => [entry.path, entry]))
    const prune = (rel: string) => {
        for (const name of fs.readdirSync(path.join(staged, rel))) {
            const child = rel ? `${rel}/${name}` : name
            const full = path.join(staged, child)
            const stat = fs.lstatSync(full)
            const type = stat.isSymbolicLink() ? 'link' : stat.isDirectory() ? 'dir' : 'file'
            if (wanted.get(child)?.type !== type) {
                removePath(full)
            } else if (type === 'dir') {
                prune(child)
            }
        }
    }
    prune('')
    for (const entry of list.entries) {
        const full = path.join(staged, entry.path)
        if (entry.type === 'dir') {
            fs.mkdirSync(full, { recursive: true })
            fs.chmodSync(full, entry.mode)
        } else if (entry.type === 'link') {
            let current: string | null = null
            try {
                current = fs.readlinkSync(full)
            } catch { }
            if (current !== entry.target) {
                removePath(full)
                fs.symlinkSync(entry.target, full)
            }
        }
    }
    const files = list.entries.filter((entry): entry is FileEntry => entry.type === 'file')
    await eachLimit(files, PARALLEL_HASHES, async entry => {
        const full = path.join(staged, entry.path)
        const fits = fs.existsSync(full) && fs.statSync(full).size === entry.size && await sha256File(full) === entry.sha256
        if (!fits) {
            const downloaded = path.join(sources.objects, entry.sha256)
            const here = sources.have[entry.sha256]
            const source = fs.existsSync(downloaded) ? downloaded : here ? path.join(sources.appBundle, here) : null
            if (!source) {
                throw new FilesUnusable(`The update is missing ${entry.path}.`)
            }
            removePath(full)
            copyFile(source, full)
            if (await sha256File(full) !== entry.sha256) {
                throw new FilesUnusable(`${entry.path} isn't the one listed after copying it in.`)
            }
        }
        if ((fs.statSync(full).mode & 0o7777) !== entry.mode) {
            fs.chmodSync(full, entry.mode)
        }
    })
}

/**
 * Gets the swap ready for an update made of changed files: copies the
 * installed app next to it, or into `stagingDir` when an administrator's
 * password swaps it in (swapPaths), copy-on-write where the disk allows;
 * makes the copy the listed app and checks it is the same app at the
 * expected version. Returns an error message instead when it can't; the
 * caller then downloads the dmg. `releaseUrl` opens if the swap is refused.
 */
export async function prepareMacFilesInstall (options: { download: MacFilesDownload, appBundle: string, version: string, pid: number, releaseUrl: string, tmpDir?: string } & SwapOptions): Promise<MacInstall | { error: string }> {
    const { download, appBundle, version, pid } = options
    const paths = swapPaths(appBundle, version, options)
    if ('error' in paths) {
        return paths
    }
    const { staged } = paths
    try {
        const text = readFileList(path.join(download.dir, 'files.json.gz'))
        const list = parseFileList(text, JSON.parse(text).packSize)
        const have = JSON.parse(fs.readFileSync(path.join(download.dir, 'have.json'), 'utf8'))
        fs.rmSync(staged, { recursive: true, force: true })
        fs.mkdirSync(path.dirname(staged), { recursive: true })
        try {
            await execFileAsync('/bin/cp', ['-c', '-p', '-R', appBundle, staged])
        } catch {
            fs.rmSync(staged, { recursive: true, force: true })
            await execFileAsync('/usr/bin/ditto', [appBundle, staged])
        }
        await applyFileList(list, staged, { objects: path.join(download.dir, 'objects'), appBundle, have })
    } catch (error: any) {
        fs.rmSync(staged, { recursive: true, force: true })
        return { error: `Couldn't put the new version together: ${error?.message ?? error}` }
    }
    const wrong = await checkStagedApp(appBundle, staged, version)
    if (wrong) {
        return { error: wrong }
    }
    return swapInstall(paths, { appBundle, version, pid, download: download.dir, fallback: options.releaseUrl, tmpDir: options.tmpDir })
}
