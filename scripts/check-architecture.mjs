// Every program in a package must be for the processor the package is made for.
// Packages for another processor than the build computer's once came with this
// computer's Electron: they installed, but never started.
import * as fs from 'node:fs'
import * as path from 'node:path'

const MACH_O = { 0x01000007: 'x64', 0x0100000c: 'arm64' }
const ELF = { 3: 'ia32', 40: 'armv7l', 62: 'x64', 183: 'arm64' }
const PE = { 0x14c: 'ia32', 0x8664: 'x64', 0xaa64: 'arm64' }

function startOf (file) {
    const head = Buffer.alloc(4096)
    const handle = fs.openSync(file, 'r')
    try {
        fs.readSync(handle, head, 0, head.length, 0)
    } finally {
        fs.closeSync(handle)
    }
    return head
}

/** The processors a Mac program or library is for; none when the file isn't one. */
function macArchitectures (head) {
    if (head.readUInt32LE(0) === 0xfeedfacf) {
        return [MACH_O[head.readUInt32LE(4)]]
    }
    // Several in one file. Java's class files start the same way, with a version where the count is.
    const count = head.readUInt32BE(0) === 0xcafebabe ? head.readUInt32BE(4) : 0
    return count > 8 ? [] : Array.from({ length: count }, (_, i) => MACH_O[head.readUInt32BE(8 + i * 20)])
}

/** The processors a program or library is for, from the start of the file. */
export function architecturesOf (file) {
    const head = startOf(file)
    const mac = macArchitectures(head)
    if (mac.length) {
        return mac
    }
    if (head.toString('latin1', 0, 4) === '\x7fELF') {
        return [ELF[head.readUInt16LE(18)]]
    }
    if (head.toString('latin1', 0, 2) === 'MZ') {
        const start = head.readUInt32LE(0x3c)
        return start < head.length - 6 && head.toString('latin1', start, start + 4) === 'PE\0\0' ? [PE[head.readUInt16LE(start + 4)]] : []
    }
    return []
}

/**
 * Takes the Mac programs and libraries that only run on Intel out of an app
 * for Apple chips, with the links to them. Packages bring them for both, and
 * so does Ollama; macOS warns about apps that contain them.
 */
export function dropIntelFiles (folder) {
    const all = fs.readdirSync(folder, { recursive: true, withFileTypes: true })
        .map(entry => ({ entry, file: path.join(entry.parentPath, entry.name) }))
    const intel = new Set(all.filter(({ entry, file }) => {
        const found = entry.isFile() ? macArchitectures(startOf(file)) : []
        return found.length > 0 && found.every(x => x === 'x64')
    }).map(x => fs.realpathSync(x.file)))
    const links = all.filter(({ entry, file }) => entry.isSymbolicLink() && fs.existsSync(file) && intel.has(fs.realpathSync(file)))
    let bytes = 0
    for (const { file } of links) {
        fs.unlinkSync(file)
    }
    for (const file of intel) {
        bytes += fs.statSync(file).size
        fs.unlinkSync(file)
        if (!fs.readdirSync(path.dirname(file)).length) {
            fs.rmdirSync(path.dirname(file))
        }
    }
    console.log(`Left out ${intel.size} files that only run on Intel Macs (${Math.round(bytes / 1e6)} MB)`)
    return intel.size
}

/**
 * Packages bring ready-made parts for every system in "prebuilds", in folders
 * named like "linux-arm64" or "darwin-x64+arm64". Leaves only this package's.
 */
export function dropForeignPrebuilds (folder, platform, arch) {
    const foreign = fs.readdirSync(folder, { recursive: true, withFileTypes: true })
        .filter(entry => entry.isDirectory() && path.basename(entry.parentPath) === 'prebuilds')
        .filter(({ name }) => {
            const [system, processors = ''] = name.split('-')
            return system !== platform || !processors.split('+').includes(arch)
        })
        .map(entry => path.join(entry.parentPath, entry.name))
    for (const dir of foreign) {
        fs.rmSync(dir, { recursive: true })
    }
    console.log(`Left out ${foreign.length} folders with parts for other systems`)
    return foreign.length
}

/** The compiled parts of the app's packages: what node-gyp leaves in build/Release. */
function compiledParts (folder) {
    return fs.readdirSync(folder, { withFileTypes: true }).flatMap(entry => {
        const child = path.join(folder, entry.name)
        if (entry.isDirectory()) {
            return compiledParts(child)
        }
        return entry.isFile() && entry.name.endsWith('.node') && path.basename(folder) === 'Release' ? [child] : []
    })
}

/** The Mac app's Remote Desktop program with its libraries; it once was for Apple chips in both apps. */
function remoteDesktopParts (resources) {
    const folder = path.join(resources, 'extras', 'freerdp', 'mac')
    return fs.existsSync(folder)
        ? fs.readdirSync(folder, { recursive: true, withFileTypes: true })
            .filter(x => x.isFile() && (x.name === 'sdl-freerdp' || x.name.endsWith('.dylib')))
            .map(x => path.join(x.parentPath, x.name))
        : []
}

export function wrongArchitecture (program, resources, arch) {
    return [program, ...compiledParts(resources), ...remoteDesktopParts(resources)]
        .map(file => ({ file, found: architecturesOf(file) }))
        .filter(x => !x.found.includes(arch))
        .map(x => `${path.relative(resources, x.file)} is for ${x.found.join(' and ') || 'an unknown processor'}`)
}

export function checkArchitecture (program, resources, arch) {
    const problems = wrongArchitecture(program, resources, arch)
    if (problems.length) {
        throw new Error(`The package is for ${arch}, but (${problems.length}):\n${problems.slice(0, 40).map(x => `  ${x}`).join('\n')}`)
    }
    console.log(`Everything in the package is for ${arch}`)
}
