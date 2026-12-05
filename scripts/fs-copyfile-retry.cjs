// Preload shim: retry fs.copyFile and fs.promises.copyFile on EBUSY/
// EPERM/EACCES. Loaded via NODE_OPTIONS=--require in the Windows CI
// leg so the patch lands before electron-builder (or any other
// module) captures a reference to the unpatched function.
//
// Why: Windows signtool invocations during electron-builder's
// packaging pass trigger Defender real-time scans that briefly
// lock the files being signed; electron-builder's concurrent
// copyFile pass then hits EBUSY on *unrelated* files that live in
// the same output tree, and the whole job dies with no installers.
// The retries below swallow those transient locks without masking
// real I/O errors (anything other than EBUSY/EPERM/EACCES still
// fails on the first attempt).
'use strict'

const fs = require('fs')

const DELAYS_MS = [50, 100, 200, 400, 800, 1500, 3000]
const RETRYABLE = new Set(['EBUSY', 'EPERM', 'EACCES'])

function isRetryable (err) {
    return err && RETRYABLE.has(err.code)
}

// Callback form: fs.copyFile(src, dest, [mode], cb)
const origCopyFile = fs.copyFile
fs.copyFile = function retryingCopyFile (src, dest, modeOrCb, cb) {
    const callback = typeof modeOrCb === 'function' ? modeOrCb : cb
    const mode = typeof modeOrCb === 'function' ? 0 : modeOrCb
    let attempt = 0
    const tryOnce = () => {
        origCopyFile.call(fs, src, dest, mode, err => {
            if (!err) return callback(null)
            if (!isRetryable(err) || attempt >= DELAYS_MS.length) return callback(err)
            const d = DELAYS_MS[attempt++]
            console.warn(`[fs-copyfile-retry] ${err.code} on ${dest} — retry ${attempt}/${DELAYS_MS.length} in ${d}ms`)
            setTimeout(tryOnce, d)
        })
    }
    tryOnce()
}

// Promise form: fs.promises.copyFile(src, dest, [mode])
// Node's fs/promises implementation does NOT dispatch through
// fs.copyFile (it calls the internal binding directly), so patch it
// independently.
const origPromisesCopyFile = fs.promises.copyFile.bind(fs.promises)
fs.promises.copyFile = async function retryingPromisesCopyFile (src, dest, mode) {
    let lastErr
    for (let i = 0; i <= DELAYS_MS.length; i++) {
        try {
            return await origPromisesCopyFile(src, dest, mode)
        } catch (e) {
            lastErr = e
            if (!isRetryable(e) || i === DELAYS_MS.length) throw e
            const d = DELAYS_MS[i]
            console.warn(`[fs-copyfile-retry] ${e.code} on ${dest} — retry ${i + 1}/${DELAYS_MS.length} in ${d}ms`)
            await new Promise(r => setTimeout(r, d))
        }
    }
    throw lastErr
}
