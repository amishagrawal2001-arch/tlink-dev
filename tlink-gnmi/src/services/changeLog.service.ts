import { Injectable } from '@angular/core'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { GnmiProfile, GnmiSetChange, GnmiSetResult } from '../api'

/** A value read just before a change, shown in the review and kept in the log. */
export interface GnmiValueBefore {
    path: string
    value?: unknown
    /** The device has no value at this path (NotFound). */
    missing?: boolean
    /** Why the value couldn't be read. */
    error?: string
}

/** One line of the change log. */
export interface GnmiChangeLogLine {
    time: string
    /** Ties a request's `sending` line to its outcome line. */
    id: string
    event: 'sending' | 'applied' | 'failed'
    target: string
    address: string
    username?: string
    changes?: GnmiSetChange[]
    before?: GnmiValueBefore[]
    applied?: GnmiSetResult['results']
    error?: string
}

/**
 * Every Set the app sends, one JSON line per event in
 * `<userData>/gnmi-changes/<profile id>.jsonl`: a `sending` line (target,
 * changes, the values read before) written BEFORE the request goes out,
 * then an `applied` or `failed` line. If the first line can't be written,
 * the change isn't sent. The password is never written.
 */
@Injectable({ providedIn: 'root' })
export class GnmiChangeLogService {
    /** Where the log files live; tests point it at a temporary folder. */
    rootDir (): string {
        try {
            const nodeRequire = (window as unknown as { require?: (m: string) => unknown }).require
            const remote = nodeRequire ? nodeRequire('@electron/remote') : null
            const userData = (remote as { app?: { getPath: (n: string) => string } } | null)?.app?.getPath('userData')
            if (userData) { return path.join(userData, 'gnmi-changes') }
        } catch {
            // not in Electron (tests): fall through
        }
        return path.join(os.homedir(), '.tlink', 'gnmi-changes')
    }

    /** The log file of one target. */
    fileFor (profile: GnmiProfile): string {
        return path.join(this.rootDir(), `${profile.id.replace(/[^a-zA-Z0-9._-]/g, '_')}.jsonl`)
    }

    /**
     * Logs a request about to be sent and returns its id. Throws when the
     * log can't be written, so the caller doesn't send the change.
     */
    begin (profile: GnmiProfile, changes: GnmiSetChange[], before?: GnmiValueBefore[]): string {
        const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
        try {
            this.append(profile, { id, event: 'sending', changes, before })
        } catch (err) {
            throw new Error(`The change log can't be written (${(err as Error).message}), so nothing was sent.`)
        }
        return id
    }

    /** Logs how a request ended. A failure to write is reported, not thrown. */
    finish (profile: GnmiProfile, id: string, outcome: { applied: GnmiSetResult['results'] } | { error: string }): void {
        try {
            this.append(profile, 'error' in outcome
                ? { id, event: 'failed', error: outcome.error }
                : { id, event: 'applied', applied: outcome.applied })
        } catch (err) {
            console.error('Could not write the gNMI change log:', err)
        }
    }

    /** The last `limit` lines of a target's log, oldest first. */
    read (profile: GnmiProfile, limit = 200): GnmiChangeLogLine[] {
        let text = ''
        try {
            text = fs.readFileSync(this.fileFor(profile), 'utf8')
        } catch {
            return []
        }
        return text.split('\n').filter(Boolean).slice(-limit).flatMap(line => {
            try {
                return [JSON.parse(line) as GnmiChangeLogLine]
            } catch {
                return []
            }
        })
    }

    private append (profile: GnmiProfile, line: Omit<GnmiChangeLogLine, 'time' | 'target' | 'address' | 'username'>): void {
        const o = profile.options
        const full: GnmiChangeLogLine = {
            time: new Date().toISOString(),
            target: profile.name,
            address: o.port ? `${o.host}:${o.port}` : o.host,
            username: o.noLogin ? undefined : o.username ?? undefined,
            ...line,
        }
        fs.mkdirSync(this.rootDir(), { recursive: true, mode: 0o700 })
        fs.appendFileSync(this.fileFor(profile), JSON.stringify(full) + '\n', { mode: 0o600 })
    }
}
