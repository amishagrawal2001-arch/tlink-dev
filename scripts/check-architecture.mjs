// Every program in a package must be for the processor the package is made for.
// Packages for another processor than the build computer's once came with this
// computer's Electron: they installed, but never started.
import * as fs from 'node:fs'
import * as path from 'node:path'

const MACH_O = { 0x01000007: 'x64', 0x0100000c: 'arm64' }
const ELF = { 3: 'ia32', 40: 'armv7l', 62: 'x64', 183: 'arm64' }
const PE = { 0x14c: 'ia32', 0x8664: 'x64', 0xaa64: 'arm64' }

/** The processors a program or library is for, from the start of the file. */
export function architecturesOf (file) {
    const head = Buffer.alloc(4096)
    const handle = fs.openSync(file, 'r')
    try {
        fs.readSync(handle, head, 0, head.length, 0)
    } finally {
        fs.closeSync(handle)
    }
    if (head.readUInt32LE(0) === 0xfeedfacf) {
        return [MACH_O[head.readUInt32LE(4)]]
    }
    if (head.readUInt32BE(0) === 0xcafebabe) { // several in one file
        return Array.from({ length: Math.min(head.readUInt32BE(4), 8) }, (_, i) => MACH_O[head.readUInt32BE(8 + i * 20)])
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

export function wrongArchitecture (program, resources, arch) {
    return [program, ...compiledParts(resources)]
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
