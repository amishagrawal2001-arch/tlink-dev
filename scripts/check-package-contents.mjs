#!/usr/bin/env node
// NexTerm's source code doesn't go into the installers.
//   trimPlugin    leaves only what the app needs in a staged plugin folder
//   checkPackage  fails the build if a packaged app still has source code in it
//
// Usage: scripts/check-package-contents.mjs <Resources folder of a packaged app>
import * as fs from 'node:fs'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'
import * as asar from '@electron/asar'

/** What a plugin folder has in the app. */
const PLUGIN_ENTRIES = ['package.json', 'dist', 'node_modules']
/** Source code and build files, by name. Only looked for in NexTerm's own folders. */
const SOURCE_FILE = /\.(map|ts|tsx|mts|cts|scss|pug|md|sh|mjs|patch)$|(^|\/)(tsconfig[^/]*\.json|yarn\.lock|jest\.config\.js)$/
/** NexTerm's code points at a source map only in development. */
const MAP_COMMENT = /^\/\/# sourceMappingURL=\S+\.map\s*$/m
/** A source file of ours, as webpack names it. */
const SOURCE_PATH = /\.\/(src|lib)\/[\w./-]+(?<!\.d)\.(ts|pug|scss)\b/
/** Compressed code has far more than this on a line; ours has about 40. */
const MIN_CHARS_PER_LINE = 200

/** Every file under `dir` as a relative path with forward slashes, without what is in node_modules. */
function ownFiles (dir, rel = '') {
    return fs.readdirSync(path.join(dir, rel), { withFileTypes: true }).flatMap(entry => {
        const child = rel ? `${rel}/${entry.name}` : entry.name
        if (entry.name === 'node_modules') {
            return []
        }
        return entry.isDirectory() ? ownFiles(dir, child) : [child]
    })
}

export function trimPlugin (dir) {
    for (const name of fs.readdirSync(dir)) {
        if (!PLUGIN_ENTRIES.includes(name)) {
            fs.rmSync(path.join(dir, name), { recursive: true, force: true })
        }
    }
    for (const file of ownFiles(dir)) {
        if (file.endsWith('.map')) {
            fs.rmSync(path.join(dir, file))
        }
    }
}

/** Why this isn't compressed code, or null. */
export function readableCode (text, isLicense = false) {
    if (MAP_COMMENT.test(text)) {
        return 'points at its source map'
    }
    if (SOURCE_PATH.test(text)) {
        return `names a source file: ${SOURCE_PATH.exec(text)[0]}`
    }
    const lines = text.split('\n').length
    return !isLicense && lines > 20 && text.length / lines < MIN_CHARS_PER_LINE ? `is readable: ${lines} lines, ${Math.round(text.length / lines)} characters each` : null
}

/** What is in the app at `resources` that shouldn't be: one line of text for each. */
export function findSource (resources) {
    const problems = []
    const checkCode = (name, text) => {
        const reason = readableCode(text, name.endsWith('.LICENSE.txt'))
        if (reason) {
            problems.push(`${name} ${reason}`)
        }
    }

    const plugins = path.join(resources, 'builtin-plugins')
    const names = fs.readdirSync(plugins, { withFileTypes: true }).filter(x => x.isDirectory()).map(x => x.name)
    if (!names.length) {
        problems.push('builtin-plugins has no plugins')
    }
    for (const name of names) {
        const dir = path.join(plugins, name)
        problems.push(...fs.readdirSync(dir).filter(x => !PLUGIN_ENTRIES.includes(x)).map(x => `builtin-plugins/${name}/${x}`))
        for (const file of ownFiles(dir)) {
            if (SOURCE_FILE.test(file)) {
                problems.push(`builtin-plugins/${name}/${file}`)
            } else if (/^dist\/.*\.js(\.LICENSE\.txt)?$/.test(file)) {
                checkCode(`builtin-plugins/${name}/${file}`, fs.readFileSync(path.join(dir, file), 'utf8'))
            }
        }
    }

    const archive = path.join(resources, 'app.asar')
    for (const entry of asar.listPackage(archive)) {
        const file = entry.replaceAll('\\', '/').replace(/^\//, '')
        if (/(^|\/)node_modules(\/|$)/.test(file) || file.startsWith('dist/assets/')) {
            continue
        }
        if (SOURCE_FILE.test(file)) {
            problems.push(`app.asar/${file}`)
        } else if (/^dist\/[^/]*\.js(\.LICENSE\.txt)?$/.test(file)) {
            checkCode(`app.asar/${file}`, asar.extractFile(archive, path.normalize(file)).toString('utf8'))
        }
    }
    const unpacked = path.join(resources, 'app.asar.unpacked')
    if (fs.existsSync(unpacked)) {
        problems.push(...ownFiles(unpacked).filter(x => SOURCE_FILE.test(x)).map(x => `app.asar.unpacked/${x}`))
    }

    // The license of the code NexTerm was built from asks for it.
    if (!fs.existsSync(path.join(resources, 'LICENSE.txt'))) {
        problems.push('LICENSE.txt is missing')
    }
    return problems
}

export function checkPackage (resources) {
    const problems = findSource(resources)
    if (problems.length) {
        const shown = problems.slice(0, 40).map(x => `  ${x}`).join('\n')
        throw new Error(`The package has source code or build files in it (${problems.length}):\n${shown}`)
    }
    console.log(`No source code in ${resources}`)
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
    checkPackage(process.argv[2])
}
