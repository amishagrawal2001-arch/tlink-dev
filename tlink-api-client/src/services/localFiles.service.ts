import { Injectable } from '@angular/core'
import { createHash } from 'crypto'
import { PlatformService } from 'tlink-core'
import { APIClientOptions } from '../api/interfaces'
import { sendsBody } from './requestBody'

const ALLOWED_KEY = 'tlink.apiClient.allowedUploads'
const MAX_ALLOWED = 1000

/** The files on this computer that a request uploads. */
export function uploadedFiles (options: APIClientOptions): string[] {
    if (!sendsBody(options.method)) {
        return []
    }
    if (options.bodyType === 'binary') {
        return options.binaryPath ? [options.binaryPath] : []
    }
    if (options.bodyType !== 'form-data') {
        return []
    }
    const files = (options.formData ?? []).filter(f => f.enabled && f.key && f.kind === 'file').map(f => f.filePath ?? '')
    return [...new Set(files.filter(Boolean))]
}

/** Where a request goes: a file allowed for one server isn't for another. */
function serverOf (url: string): string {
    try {
        return new URL(url).host
    } catch {
        return url
    }
}

/**
 * Asks before a request uploads a file that wasn't picked in this tab. An
 * imported collection, a pasted cURL command or a request that came with
 * config sync can name any file on this computer, and Send would upload it.
 * Allowing it is remembered for that file and server. Only fingerprints are
 * stored (localStorage, this computer only).
 */
@Injectable({ providedIn: 'root' })
export class LocalFilesService {
    constructor (private platform: PlatformService) { }

    /** `options` with its variables filled in; `picked` are the files picked in the tab. True to go ahead. */
    async confirmUpload (options: APIClientOptions, picked: ReadonlySet<string>): Promise<boolean> {
        const server = serverOf(options.url)
        const fingerprint = (file: string) => createHash('sha256').update(`${server}\0${file}`).digest('hex')
        const allowed = this.allowed()
        const files = uploadedFiles(options).filter(file => !allowed.includes(fingerprint(file)))
        if (!files.length) {
            return true
        }
        const unexpected = files.filter(file => !picked.has(file))
        if (unexpected.length && !await this.ask(unexpected, server)) {
            return false
        }
        try {
            window.localStorage.setItem(ALLOWED_KEY, JSON.stringify([...allowed, ...files.map(fingerprint)].slice(-MAX_ALLOWED)))
        } catch {
            // Storage unavailable: it asks again next time.
        }
        return true
    }

    private async ask (files: string[], server: string): Promise<boolean> {
        const { response } = await this.platform.showMessageBox({
            type: 'warning',
            message: files.length === 1 ? 'Upload this file?' : 'Upload these files?',
            detail: [
                `This request sends ${files.length === 1 ? 'a file' : 'files'} from this computer to ${server}:`,
                '',
                ...files,
                '',
                'The path came with a saved or imported request: you didn\'t pick the file here. Send it only if you expect that.',
            ].join('\n'),
            buttons: ['Don\'t send', 'Send'],
            defaultId: 0,
            cancelId: 0,
        })
        return response === 1
    }

    private allowed (): string[] {
        try {
            const saved: unknown = JSON.parse(window.localStorage.getItem(ALLOWED_KEY) ?? '[]')
            return Array.isArray(saved) ? saved.filter((item): item is string => typeof item === 'string') : []
        } catch {
            return []
        }
    }
}
