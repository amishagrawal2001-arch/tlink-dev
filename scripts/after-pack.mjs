import * as path from 'node:path'
import signMacApp from './adhoc-sign-macos.mjs'
import { checkPackage } from './check-package-contents.mjs'

/** electron-builder runs this for every package, on every system. */
export default async function afterPack (context) {
    const resources = context.electronPlatformName === 'darwin'
        ? path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`, 'Contents', 'Resources')
        : path.join(context.appOutDir, 'resources')
    checkPackage(resources)
    await signMacApp(context)
}
