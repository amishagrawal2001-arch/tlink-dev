import * as fs from 'node:fs'
import * as path from 'node:path'
import { Arch } from 'electron-builder'
import signMacApp from './adhoc-sign-macos.mjs'
import { checkArchitecture, dropForeignPrebuilds, dropIntelFiles } from './check-architecture.mjs'
import { checkPackage } from './check-package-contents.mjs'

/** electron-builder runs this for every package, on every system. */
export default async function afterPack (context) {
    const { packager, appOutDir, electronPlatformName } = context
    const name = packager.appInfo.productFilename
    const mac = electronPlatformName === 'darwin'
    const app = mac ? path.join(appOutDir, `${name}.app`, 'Contents') : appOutDir
    const resources = path.join(app, mac ? 'Resources' : 'resources')
    const program = mac ? path.join(app, 'MacOS', name) : path.join(app, electronPlatformName === 'win32' ? `${name}.exe` : packager.executableName)
    if (mac && Arch[context.arch] === 'arm64') {
        dropIntelFiles(app)
    }
    dropForeignPrebuilds(resources, electronPlatformName, Arch[context.arch])
    if (mac && !fs.existsSync(path.join(resources, 'extras', 'freerdp', 'mac', 'sdl-freerdp'))) {
        throw new Error('The Remote Desktop program is missing: run scripts/build-freerdp.sh for this processor first')
    }
    checkArchitecture(program, resources, Arch[context.arch])
    checkPackage(resources)
    await signMacApp(context)
}
