import { Injectable } from '@angular/core'
import { PlatformService } from '../api/platform'
import { CodeItem, codeFingerprint, codeItems, newCodeFingerprints } from '../syncedCode'

const UNREVIEWED_KEY = 'tlink.sync.unreviewedCode'
const MAX_UNREVIEWED = 5000

const FIELD_LABELS: Record<CodeItem['field'], string> = {
    command: 'Command',
    args: 'Arguments',
    env: 'Environment variable',
    proxyCommand: 'Proxy command',
    scripts: 'Login scripts',
    preScript: 'Pre-request script',
    postScript: 'Post-request script',
    agentForward: 'Agent forwarding',
    x11: 'X11 forwarding',
    forwardedPorts: 'Port forwards',
}

/**
 * Asks before something that arrived through config sync runs for the first
 * time on this computer: a profile's command, environment, proxy command or
 * login scripts, its agent or X11 forwarding or port forwards, an API
 * request's scripts (see `CODE_FIELDS`). Config sync
 * records what a download brought that this computer's config didn't have
 * (`noteDownload`); opening a profile or tab, or sending a request, asks
 * (`confirm`) if it holds any of that. Allowing it once is remembered.
 * What was there before, or typed here, runs without asking.
 *
 * Only fingerprints are stored (localStorage, this computer only), not the
 * values, which can hold secrets.
 */
@Injectable({ providedIn: 'root' })
export class SyncedCodeService {
    private askQueue: Promise<unknown> = Promise.resolve()

    constructor (private platform: PlatformService) { }

    /** After a config sync download: `before` and `after` are the whole config. */
    noteDownload (before: unknown, after: unknown): void {
        const arrived = newCodeFingerprints(before, after)
        if (arrived.length) {
            this.save([...this.unreviewed(), ...arrived])
        }
    }

    /**
     * Before running what `value` holds (a profile, a tab's saved state,
     * request options): true to go ahead. Asks, naming `what`, if any of it
     * came from config sync and hasn't been allowed; one question at a time.
     */
    async confirm (value: unknown, what: string): Promise<boolean> {
        const decision = this.askQueue.then(async () => {
            const unreviewed = this.unreviewed()
            if (!unreviewed.size) {
                return true
            }
            const flagged = codeItems(value).filter(item => unreviewed.has(codeFingerprint(item)))
            if (!flagged.length) {
                return true
            }
            if (!await this.ask(flagged, what)) {
                return false
            }
            const allowed = new Set(flagged.map(codeFingerprint))
            this.save([...unreviewed].filter(fingerprint => !allowed.has(fingerprint)))
            return true
        })
        this.askQueue = decision.catch(() => false)
        return decision
    }

    private async ask (items: CodeItem[], what: string): Promise<boolean> {
        const shown = (text: string) => text.length > 300 ? `${text.slice(0, 300)}…` : text
        const lines = items.map(item => item.field === 'env'
            // The name only: a variable's value can be a secret.
            ? `${FIELD_LABELS.env}: ${item.text.split('=')[0]}`
            : `${FIELD_LABELS[item.field]}: ${shown(item.text)}`)
        const { response } = await this.platform.showMessageBox({
            type: 'warning',
            message: `Run settings that came from config sync?`,
            detail: [
                `${what} has settings that run on this computer or on the server with your permissions, or give the server access to this computer. They arrived through config sync and haven't run here before:`,
                '',
                ...lines,
                '',
                'Run them only if you (or someone you trust) set them up.',
            ].join('\n'),
            buttons: ['Don\'t run', 'Run'],
            defaultId: 0,
            cancelId: 0,
        })
        return response === 1
    }

    private unreviewed (): Set<string> {
        try {
            const saved: unknown = JSON.parse(window.localStorage.getItem(UNREVIEWED_KEY) ?? '[]')
            return new Set(Array.isArray(saved) ? saved.filter((item): item is string => typeof item === 'string') : [])
        } catch {
            return new Set()
        }
    }

    private save (fingerprints: string[]): void {
        try {
            window.localStorage.setItem(UNREVIEWED_KEY, JSON.stringify([...new Set(fingerprints)].slice(-MAX_UNREVIEWED)))
        } catch {
            // Storage unavailable: nothing is recorded, so nothing asks.
        }
    }
}
