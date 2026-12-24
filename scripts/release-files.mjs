#!/usr/bin/env node
// Checks a release's files before they are published:
//   node scripts/release-files.mjs <folder>
// Every installer must be there, in one version, and each update feed must
// name a file of the release with its size and checksum: installed apps
// download exactly that.
import * as fs from 'node:fs'
import * as path from 'node:path'
import * as url from 'node:url'
import * as crypto from 'node:crypto'

const PREFIX = 'tlink-Nexterm-'
const variants = archs => archs.flatMap(arch => [arch, `${arch}-ollama`])

/** Each feed and the installer it is for. */
export function feeds (version) {
    return new Map([
        ...variants(['x64', 'arm64']).map(x => [`latest-${x}.yml`, `${PREFIX}${version}-setup-${x}.exe`]),
        ['latest-linux.yml', `${PREFIX}${version}-linux-x86_64.AppImage`],
        ['latest-linux-arm64.yml', `${PREFIX}${version}-linux-arm64.AppImage`],
        ['latest-ollama-linux.yml', `${PREFIX}${version}-linux-x86_64-ollama.AppImage`],
        ['latest-ollama-linux-arm64.yml', `${PREFIX}${version}-linux-arm64-ollama.AppImage`],
    ])
}

export function expectedFiles (version) {
    return [
        ...variants(['x64', 'arm64']).flatMap(x => ['.dmg', '.changes.json.gz', '.changes.pack'].map(ext => `${PREFIX}${version}-macos-${x}${ext}`)),
        ...[...feeds(version)].flat(),
        ...variants(['x64', 'arm64']).map(x => `${PREFIX}${version}-setup-${x}.exe.blockmap`),
    ].sort()
}

function sha512 (file) {
    const hash = crypto.createHash('sha512')
    const buffer = Buffer.alloc(8 << 20)
    const fd = fs.openSync(file, 'r')
    try {
        for (let n; (n = fs.readSync(fd, buffer)) > 0;) {
            hash.update(buffer.subarray(0, n))
        }
    } finally {
        fs.closeSync(fd)
    }
    return hash.digest('base64')
}

/** What is wrong with the files in this folder; empty when nothing is. */
export function check (folder) {
    const names = fs.readdirSync(folder)
    const versions = [...new Set(names.map(x => /^tlink-Nexterm-(.+)-macos-x64\.dmg$/.exec(x)?.[1]).filter(Boolean))]
    if (versions.length !== 1) {
        return { problems: [`expected one macOS x64 installer, found ${versions.length}`], extra: [] }
    }
    const version = versions[0]
    const expected = expectedFiles(version)
    const problems = expected.filter(x => !names.includes(x)).map(x => `missing: ${x}`)
    problems.push(...names.filter(x => fs.statSync(path.join(folder, x)).size === 0).map(x => `empty: ${x}`))
    for (const [feed, installer] of feeds(version)) {
        if (!names.includes(feed) || !names.includes(installer)) {continue}
        const text = fs.readFileSync(path.join(folder, feed), 'utf8')
        const field = name => new RegExp(`^[\\s-]*${name}: ['"]?([^'"\\s]+)`, 'm').exec(text)?.[1]
        const file = path.join(folder, installer)
        for (const [what, got, want] of [
            ['version', field('version'), version],
            ['file', field('url'), installer],
            ['size', field('size'), String(fs.statSync(file).size)],
            ['sha512', field('sha512'), sha512(file)],
        ]) {
            if (got !== want) {problems.push(`${feed}: ${what} is ${got}, should be ${want}`)}
        }
    }
    return { version, problems, extra: names.filter(x => !expected.includes(x)) }
}

if (process.argv[1] && path.resolve(process.argv[1]) === url.fileURLToPath(import.meta.url)) {
    const { version, problems, extra } = check(process.argv[2])
    for (const x of extra) {console.log(`also: ${x}`)}
    for (const x of problems) {console.error(x)}
    if (problems.length) {process.exit(1)}
    console.log(`${version}: all ${expectedFiles(version).length} files are there, and the update feeds match them`)
}
