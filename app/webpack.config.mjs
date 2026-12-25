import * as fs from 'fs'
import * as path from 'path'
import pug from 'pug'
import wp from 'webpack'
import * as url from 'url'
import { createRequire } from 'module'
const __dirname = url.fileURLToPath(new URL('.', import.meta.url))
const require = createRequire(import.meta.url)

import { AngularWebpackPlugin } from '@ngtools/webpack'
import { compress } from '../webpack.compress.mjs'
import { createEs2015LinkerPlugin } from '@angular/compiler-cli/linker/babel'
const linkerPlugin = createEs2015LinkerPlugin({
    linkerJitMode: true,
    fileSystem: {
        resolve: path.resolve,
        exists: fs.existsSync,
        dirname: path.dirname,
        relative: path.relative,
        readFile: fs.readFileSync,
    },
})

function copyMonacoAssets () {
    try {
        const monacoRoot = path.dirname(require.resolve('monaco-editor/package.json'))
        const src = path.join(monacoRoot, 'min')
        const dest = path.join(__dirname, 'dist/assets/monaco')
        fs.rmSync(dest, { recursive: true, force: true })
        fs.mkdirSync(dest, { recursive: true })
        fs.cpSync(src, dest, { recursive: true })
    } catch (err) {
        console.warn('Monaco assets not copied:', err?.message ?? err)
    }
}

copyMonacoAssets()

/** Writes dist/index.html, the page the app's window loads, from index.pug. */
const indexPagePlugin = {
    apply (compiler) {
        const source = path.resolve(__dirname, 'index.pug')
        compiler.hooks.thisCompilation.tap('index-page', compilation => {
            compilation.fileDependencies.add(source)
            compilation.emitAsset('index.html', new wp.sources.RawSource(pug.renderFile(source)))
        })
    },
}

// With source maps it puts the text of the style sheets into the code.
const cssLoader = { loader: 'css-loader', options: { sourceMap: !!process.env.TLINK_DEV } }

export default () => ({
    name: 'tlink',
    target: 'node',
    entry: {
        preload: path.resolve(__dirname, 'src/entry.preload.ts'),
        bundle: path.resolve(__dirname, 'src/entry.ts'),
    },
    mode: process.env.TLINK_DEV ? 'development' : 'production',
    optimization: compress(!!process.env.TLINK_DEV),
    context: __dirname,
    // The source maps aren't packaged, so the code doesn't point at them.
    devtool: process.env.TLINK_DEV ? 'source-map' : 'hidden-source-map',
    output: {
        path: path.join(__dirname, 'dist'),
        // Comments naming the source files, which would end up in the license text.
        pathinfo: !!process.env.TLINK_DEV,
        filename: '[name].js',
        publicPath: 'auto',
    },
    resolve: {
        modules: ['src/', 'node_modules', '../node_modules', 'assets/'].map(x => path.join(__dirname, x)),
        extensions: ['.ts', '.js'],
    },
    module: {
        rules: [
            {
                test: /\.(m?)js$/,
                loader: 'babel-loader',
                options: {
                    plugins: [linkerPlugin],
                    compact: false,
                    cacheDirectory: true,
                },
                resolve: {
                    fullySpecified: false,
                },
            },
            {
                test: /\.ts$/,
                use: {
                    loader: '@ngtools/webpack',
                },
            },
            {
                test: /monaco-editor[\\/].*\\.ttf$/,
                type: 'asset/resource',
            },
            { test: /\.scss$/, use: ['style-loader', cssLoader, 'sass-loader'] },
            { test: /\.css$/, use: ['style-loader', cssLoader, 'sass-loader'] },
            {
                test: /\.(png|svg|ttf|eot|otf|woff|woff2)(\?v=[0-9]\.[0-9]\.[0-9])?$/,
                type: 'asset',
            },
        ],
    },
    externals: {
        '@electron/remote': 'commonjs @electron/remote',
        child_process: 'commonjs child_process',
        electron: 'commonjs electron',
        fs: 'commonjs fs',
        module: 'commonjs module',
        mz: 'commonjs mz',
        path: 'commonjs path',
    },
    plugins: [
        indexPagePlugin,
        new wp.optimize.ModuleConcatenationPlugin(),
        new wp.DefinePlugin({
            'process.type': '"renderer"',
        }),
        new AngularWebpackPlugin({
            tsconfig: path.resolve(__dirname, 'tsconfig.json'),
            directTemplateLoading: false,
            jitMode: true,
        })
    ],
})
