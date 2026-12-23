#!/usr/bin/env node
// Checks the Windows installers before they're uploaded:
//   node scripts/check-windows-installer.mjs <folder with the setup .exe files> <arch>
//
// The installer unpacks the app with an old 7-Zip plugin that skips files it
// can't decode without an error, so an installer packed with a newer filter
// installs an app without its .exe files. Every installer's compression is
// checked, and the x64 one is installed and compared with the packaged app
// (the build machine can't run an arm64 app).
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import url from 'node:url'

/** What the installer's 7-Zip plugin can decode. */
const DECODABLE = new Set(['LZMA2', 'LZMA', 'BCJ', 'Copy'])

/** The compression methods in `7z l -slt` output that the installer can't decode. */
export function undecodableMethods (listing) {
    const methods = new Set()
    for (const line of listing.split(/\r?\n/)) {
        const match = /^Method = (.*)$/.exec(line)
        for (const method of match?.[1].trim().split(/\s+/).filter(Boolean) ?? []) {
            methods.add(method.split(':')[0])
        }
    }
    if (!methods.size) {
        throw new Error('7-Zip listed no compression methods')
    }
    return [...methods].filter(method => !DECODABLE.has(method))
}

/** Files of `packaged` that are missing from `installed` or have another size. */
export function differences (packaged, installed) {
    const result = []
    const walk = relative => {
        for (const entry of fs.readdirSync(path.join(packaged, relative), { withFileTypes: true })) {
            const file = path.join(relative, entry.name)
            if (entry.isDirectory()) {
                walk(file)
                continue
            }
            const target = path.join(installed, file)
            if (!fs.existsSync(target)) {
                result.push(`missing: ${file}`)
            } else if (fs.statSync(target).size !== fs.statSync(path.join(packaged, file)).size) {
                result.push(`another size: ${file}`)
            }
        }
    }
    walk('')
    return result
}

function check (folder, arch) {
    const installers = fs.readdirSync(folder).filter(name => name.endsWith('.exe'))
    if (!installers.length) {
        throw new Error(`No installers in ${folder}`)
    }
    const work = fs.mkdtempSync(path.join(os.tmpdir(), 'nx-'))
    for (const name of installers) {
        const out = path.join(work, name)
        execFileSync('7z', ['e', path.join(folder, name), `-o${out}`, '-r', 'app-*.7z', '-y'], { stdio: 'ignore' })
        const packages = fs.readdirSync(out)
        if (!packages.length) {
            throw new Error(`${name}: no app package inside`)
        }
        for (const file of packages) {
            const listing = execFileSync('7z', ['l', '-slt', path.join(out, file)], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 })
            const bad = undecodableMethods(listing)
            if (bad.length) {
                throw new Error(`${name}: ${file} uses ${bad.join(', ')}, which the installer can't unpack`)
            }
            console.log(`${name}: ${file} can be unpacked by the installer`)
        }
        fs.rmSync(out, { recursive: true, force: true })
    }

    if (arch !== 'x64') {
        return
    }
    // dist/win-unpacked is from the last build pass: the variant without Ollama.
    const installer = installers.find(name => !name.includes('-ollama'))
    if (!installer) {
        throw new Error('No installer without Ollama to install')
    }
    const target = path.join(work, 'app')
    const started = Date.now()
    // /D has to be last and unquoted.
    const run = spawnSync(path.resolve(folder, installer), ['/S', '/currentuser', `/D=${target}`], { windowsVerbatimArguments: true, timeout: 10 * 60 * 1000 })
    if (run.error || run.status !== 0) {
        throw new Error(`${installer} stopped with ${run.error?.message ?? `exit code ${run.status}`}`)
    }
    const wrong = differences(path.join('dist', 'win-unpacked'), target)
    if (wrong.length) {
        throw new Error(`${installer}: ${wrong.length} files aren't installed correctly:\n  ${wrong.slice(0, 20).join('\n  ')}`)
    }
    console.log(`${installer}: installed in ${Math.round((Date.now() - started) / 1000)} s, every packaged file is there`)
}

if (process.argv[1] && import.meta.url === url.pathToFileURL(process.argv[1]).href) {
    check(process.argv[2], process.argv[3])
}
