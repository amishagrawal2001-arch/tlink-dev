#!/usr/bin/env node
// For each macOS dmg, two release files that let an installed app update by
// downloading only the files that changed (app/lib/macPatch.ts):
//   <name>.changes.json.gz  every entry of the app (gzipped JSON): path, type and
//                      mode, and for a file its size, SHA-256 and where its
//                      bytes are in the pack
//   <name>.changes.pack  each file's bytes deflated on their own, one after
//                      another (a file that is in the app twice is in it once)
//
// Also checks the signature of the app in each dmg, and fails if it's broken.
//
// Usage: scripts/mac-update-files.mjs <folder with the dmgs> <output folder>
import * as crypto from 'node:crypto'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import * as zlib from 'node:zlib'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

export const FORMAT = 1
const deflateRaw = promisify(zlib.deflateRaw)

/** Everything in `appDir`, each folder before what is in it, in a fixed order. */
function walk (appDir) {
    const found = []
    const visit = rel => {
        for (const name of fs.readdirSync(path.join(appDir, rel)).sort()) {
            const child = rel ? `${rel}/${name}` : name
            const stat = fs.lstatSync(path.join(appDir, child))
            found.push({ rel: child, stat })
            if (stat.isDirectory()) {
                visit(child)
            }
        }
    }
    visit('')
    return found
}

/**
 * Writes `<outBase>.changes.json.gz` and `<outBase>.changes.pack` for the app at
 * `appDir` (an .app folder) and returns the file list.
 */
export async function buildUpdateFiles (appDir, outBase, version) {
    const packName = `${path.basename(outBase)}.changes.pack`
    const fd = fs.openSync(`${outBase}.changes.pack`, 'w')
    let offset = 0
    const stored = new Map()
    const entries = []
    try {
        for (const { rel, stat } of walk(appDir)) {
            const mode = stat.mode & 0o7777
            if (stat.isSymbolicLink()) {
                entries.push({ path: rel, type: 'link', target: fs.readlinkSync(path.join(appDir, rel)) })
            } else if (stat.isDirectory()) {
                entries.push({ path: rel, type: 'dir', mode })
            } else if (stat.isFile()) {
                const data = fs.readFileSync(path.join(appDir, rel))
                const sha256 = crypto.createHash('sha256').update(data).digest('hex')
                let where = stored.get(sha256)
                if (!where) {
                    const packed = await deflateRaw(data, { level: 9 })
                    fs.writeSync(fd, packed)
                    where = { offset, csize: packed.length }
                    offset += packed.length
                    stored.set(sha256, where)
                }
                entries.push({ path: rel, type: 'file', mode, size: data.length, sha256, ...where })
            } else {
                throw new Error(`${rel} is not a file, folder or symlink`)
            }
        }
    } finally {
        fs.closeSync(fd)
    }
    const list = { format: FORMAT, version, pack: packName, packSize: offset, entries }
    fs.writeFileSync(`${outBase}.changes.json.gz`, zlib.gzipSync(JSON.stringify(list), { level: 9 }))
    return list
}

/**
 * Unmounts a disk image; false when it stays mounted. macOS may still be busy
 * with a new image (it failed the v2.1.44 build), so there are a few goes. One
 * that stays mounted isn't worth failing for: what was needed from it is done.
 */
export async function detach (mountPoint, { run = args => execFileSync('/usr/bin/hdiutil', args, { stdio: ['ignore', 'ignore', 'inherit'] }), goes = 5, pause = 3000 } = {}) {
    for (let go = 1; go <= goes; go++) {
        try {
            run(['detach', mountPoint, '-force'])
            return true
        } catch (error) {
            console.warn(`Could not unmount ${mountPoint} (${go} of ${goes}): ${error.message}`)
            if (go < goes) {
                await new Promise(resolve => setTimeout(resolve, pause))
            }
        }
    }
    return false
}

async function main (dmgDir, outDir) {
    fs.mkdirSync(outDir, { recursive: true })
    const dmgs = fs.readdirSync(dmgDir).filter(name => name.endsWith('.dmg'))
    for (const name of dmgs) {
        const mountPoint = fs.mkdtempSync(path.join(os.tmpdir(), 'nexterm-files-'))
        execFileSync('/usr/bin/hdiutil', ['attach', path.join(dmgDir, name), '-nobrowse', '-noautoopen', '-readonly', '-mountpoint', mountPoint])
        try {
            const app = fs.readdirSync(mountPoint).find(entry => entry.endsWith('.app'))
            if (!app) {
                throw new Error(`${name} has no app in it`)
            }
            const appDir = path.join(mountPoint, app)
            // Every file as it was signed: the dmg can change the app (HFS+ rewrites accented names).
            execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', '--verbose=2', appDir], { stdio: ['ignore', 'ignore', 'inherit'] })
            const version = execFileSync('/usr/bin/plutil', ['-extract', 'CFBundleShortVersionString', 'raw', path.join(appDir, 'Contents', 'Info.plist')], { encoding: 'utf8' }).trim()
            const list = await buildUpdateFiles(appDir, path.join(outDir, path.basename(name, '.dmg')), version)
            const files = list.entries.filter(entry => entry.type === 'file').length
            console.log(`${name}: ${files} files, pack ${(list.packSize / 1e6).toFixed(1)} MB`)
        } finally {
            if (await detach(mountPoint)) {
                fs.rmSync(mountPoint, { recursive: true, force: true })
            }
        }
    }
    if (!dmgs.length) {
        console.log(`No dmg in ${dmgDir}`)
    }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    const [dmgDir, outDir] = process.argv.slice(2)
    if (!dmgDir || !outDir) {
        console.error('Usage: scripts/mac-update-files.mjs <folder with the dmgs> <output folder>')
        process.exit(2)
    }
    await main(dmgDir, outDir)
}
