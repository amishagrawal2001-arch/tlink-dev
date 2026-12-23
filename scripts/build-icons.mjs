// Makes every app icon from the logo (build/icons/icon.svg) and the menu bar
// glyph (build/icons/tray.svg). macOS only (iconutil); run it after changing either:
//
//   node_modules/.bin/electron scripts/build-icons.mjs
//
// It writes build/icons/<size>x<size>.png (Linux, and the logo on the app's
// own screens), build/windows/icon.ico, build/mac/icon.icns and icon.png
// (the logo with the margin and shadow macOS icons have) and the tray images
// in app/assets.

import { app, BrowserWindow } from 'electron'
import { execFileSync } from 'node:child_process'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const logo = fs.readFileSync(path.join(root, 'build/icons/icon.svg'), 'utf8')
const glyph = fs.readFileSync(path.join(root, 'build/icons/tray.svg'), 'utf8')

// Runs in the page: draws an SVG at `size` px and returns its RGBA pixels and
// PNG. `mac` shrinks the logo to the macOS icon grid (824 of 1024) and adds
// its shadow.
function renderInPage (svg, size, mac) {
    return new Promise((resolve, reject) => {
        const image = new Image()
        image.onload = () => {
            const canvas = document.createElement('canvas')
            canvas.width = canvas.height = size
            const context = canvas.getContext('2d')
            context.imageSmoothingQuality = 'high'
            if (mac) {
                // icon.svg's square spans 32–992 of 1024; macOS wants 100–924.
                const scale = 824 / 960
                const drawn = size * scale
                context.shadowColor = 'rgba(0, 0, 0, 0.35)'
                context.shadowBlur = size * 28 / 1024
                context.shadowOffsetY = size * 10 / 1024
                context.drawImage(image, (size - drawn) / 2, (size - drawn) / 2, drawn, drawn)
            } else {
                context.drawImage(image, 0, 0, size, size)
            }
            const rgba = context.getImageData(0, 0, size, size).data
            let binary = ''
            for (let i = 0; i < rgba.length; i += 8192) {
                binary += String.fromCharCode(...rgba.subarray(i, i + 8192))
            }
            resolve({ rgba: btoa(binary), png: canvas.toDataURL('image/png').split(',')[1] })
        }
        image.onerror = () => reject(new Error('the SVG did not load'))
        image.src = 'data:image/svg+xml;base64,' + btoa(svg)
    })
}

let page
async function render (svg, size, mac = false) {
    const result = await page.webContents.executeJavaScript(`(${renderInPage})(${JSON.stringify(svg)}, ${size}, ${mac})`)
    return { rgba: Buffer.from(result.rgba, 'base64'), png: Buffer.from(result.png, 'base64') }
}

// An .ico of 32-bit bitmaps (no PNG entries, as before), largest first.
function ico (images) {
    const entries = images.map(({ size, rgba }) => {
        const maskRow = Math.ceil(size / 32) * 4
        const header = Buffer.alloc(40)
        header.writeUInt32LE(40, 0)
        header.writeInt32LE(size, 4)
        header.writeInt32LE(size * 2, 8)
        header.writeUInt16LE(1, 12)
        header.writeUInt16LE(32, 14)
        header.writeUInt32LE(size * size * 4 + maskRow * size, 20)
        const pixels = Buffer.alloc(size * size * 4)
        for (let y = 0; y < size; y++) {
            for (let x = 0; x < size; x++) {
                const from = (y * size + x) * 4
                const to = ((size - 1 - y) * size + x) * 4
                pixels[to] = rgba[from + 2]
                pixels[to + 1] = rgba[from + 1]
                pixels[to + 2] = rgba[from]
                pixels[to + 3] = rgba[from + 3]
            }
        }
        return { size, data: Buffer.concat([header, pixels, Buffer.alloc(maskRow * size)]) }
    })
    const directory = Buffer.alloc(6 + 16 * entries.length)
    directory.writeUInt16LE(1, 2)
    directory.writeUInt16LE(entries.length, 4)
    let offset = directory.length
    entries.forEach(({ size, data }, i) => {
        const at = 6 + 16 * i
        directory.writeUInt8(size >= 256 ? 0 : size, at)
        directory.writeUInt8(size >= 256 ? 0 : size, at + 1)
        directory.writeUInt16LE(1, at + 4)
        directory.writeUInt16LE(32, at + 6)
        directory.writeUInt32LE(data.length, at + 8)
        directory.writeUInt32LE(offset, at + 12)
        offset += data.length
    })
    return Buffer.concat([directory, ...entries.map(entry => entry.data)])
}

async function main () {
    page = new BrowserWindow({ show: false, webPreferences: { offscreen: true } })
    await page.loadURL('about:blank')
    const write = (file, data) => {
        fs.writeFileSync(path.join(root, file), data)
        console.log('wrote', file)
    }

    for (const size of [16, 32, 64, 128, 256, 512]) {
        write(`build/icons/${size}x${size}.png`, (await render(logo, size)).png)
    }

    const windows = []
    for (const size of [256, 128, 64, 48, 32, 16]) {
        windows.push({ size, rgba: (await render(logo, size)).rgba })
    }
    write('build/windows/icon.ico', ico(windows))

    const iconset = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'nexterm-icons-')), 'icon.iconset')
    fs.mkdirSync(iconset)
    for (const size of [16, 32, 128, 256, 512]) {
        fs.writeFileSync(path.join(iconset, `icon_${size}x${size}.png`), (await render(logo, size, true)).png)
        fs.writeFileSync(path.join(iconset, `icon_${size}x${size}@2x.png`), (await render(logo, size * 2, true)).png)
    }
    execFileSync('/usr/bin/iconutil', ['-c', 'icns', iconset, '-o', path.join(root, 'build/mac/icon.icns')])
    console.log('wrote build/mac/icon.icns')
    fs.rmSync(path.dirname(iconset), { recursive: true, force: true })
    write('build/mac/icon.png', (await render(logo, 512, true)).png)

    const white = glyph.replaceAll('#000000', '#ffffff')
    write('app/assets/tray-darwinTemplate.png', (await render(glyph, 16)).png)
    write('app/assets/tray-darwinTemplate@2x.png', (await render(glyph, 32)).png)
    write('app/assets/tray-darwinHighlightTemplate.png', (await render(white, 16)).png)
    write('app/assets/tray-darwinHighlightTemplate@2x.png', (await render(white, 32)).png)
    write('app/assets/tray.png', (await render(logo, 32)).png)
}

app.dock?.hide()
app.whenReady().then(main).then(() => app.quit(), error => {
    console.error(error)
    app.exit(1)
})
