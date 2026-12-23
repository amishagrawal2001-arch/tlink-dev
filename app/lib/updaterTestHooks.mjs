// For macUpdate.test.mjs and macPatch.test.mjs, imported before the modules
// they test: resolves those modules' imports as the app's bundler does.
// `original-fs` is Electron's `fs` that shows .asar files as files; Node's
// `fs` always does. In Electron the release script reads the sample app with
// it too (in a release it runs on Node).
import { register } from 'node:module'

register(`data:text/javascript,${encodeURIComponent(`export async function resolve (specifier, context, next) {
    const from = context.parentURL ?? ''
    if (specifier === './macUpdate' && from.endsWith('/macPatch.ts')) {
        return next('./macUpdate.ts', context)
    }
    if (specifier === 'original-fs' && !process.versions.electron) {
        return next('node:fs', context)
    }
    if (specifier === 'node:fs' && process.versions.electron && from.endsWith('/mac-update-files.mjs')) {
        return next('original-fs', context)
    }
    return next(specifier, context)
}`)}`)
