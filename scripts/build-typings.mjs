#!/usr/bin/env node
import fs from 'node:fs'
import sh from 'shelljs'
import * as vars from './vars.mjs'
import log from 'npmlog'

const failed = []

vars.builtinPlugins.forEach(plugin => {
    log.info('typings', plugin)
    // Clean previous declaration output to avoid TS5055 "would overwrite input file"
    sh.rm('-rf', `${plugin}/typings`)
    if (sh.exec(`yarn tsc --project ${plugin}/tsconfig.typings.json`).code !== 0) {
        failed.push(plugin)
    }
    // A plugin that also compiles tlink-license-client's source gets its
    // declarations in typings/<plugin>/src. Its package.json names
    // typings/index.d.ts, and without that file every other plugin would be
    // checked with no types for it.
    const nested = `./${plugin}/src/index`
    if (!fs.existsSync(`${plugin}/typings/index.d.ts`) && fs.existsSync(`${plugin}/typings/${nested}.d.ts`)) {
        fs.writeFileSync(`${plugin}/typings/index.d.ts`, `export * from '${nested}'\nexport { default } from '${nested}'\n`)
    }
})

if (failed.length) {
    log.error('typings', `type errors in: ${failed.join(', ')}`)
    process.exit(1)
}
