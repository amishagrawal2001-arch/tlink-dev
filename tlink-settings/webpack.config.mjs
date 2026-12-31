import * as path from 'path'
import * as url from 'url'
const __dirname = url.fileURLToPath(new URL('.', import.meta.url))

import config from '../webpack.plugin.config.mjs'

export default () => {
    const cfg = config({
        name: 'settings',
        dirname: __dirname,
    })
    // marked's "browser" file is a CommonJS one without the names the code
    // imports (see tlink-chatgpt/webpack.config.mjs): take the "module" file.
    cfg.resolve.mainFields = ['esm2015', 'module', 'browser', 'main']
    return cfg
}
