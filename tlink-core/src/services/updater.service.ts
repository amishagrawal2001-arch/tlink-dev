/**
 * What the most recent update check found:
 * - `available`: a newer release exists
 * - `up-to-date`: this is the latest release
 * - `failed`: the check couldn't complete (offline, GitHub error...)
 * - `dev-build`: running from source, which updates from git, not releases
 */
export type UpdateCheckResult = 'available' | 'up-to-date' | 'failed' | 'dev-build'

/** A newer release being downloaded so that Update can install it. */
export interface UpdateDownload {
    version: string
    state: 'downloading' | 'ready' | 'installing' | 'failed'
    /** 0 to 100 while downloading, once the download reports it. */
    percent?: number
    /** Bytes to download, once known (macOS: only the changed files when it can). */
    size?: number
    /** Why it failed, as shown under Update. */
    error?: string
    /** While installing on macOS: NexTerm is still open while macOS asks for an administrator's password. */
    password?: boolean
    /** Ready again because nobody gave macOS that password. */
    refused?: boolean
    /** After a failure, Update downloads it again (macOS); otherwise Update opens the release page. */
    retry?: boolean
}

/**
 * A download error as Settings shows it after "failed:": one line, no
 * trailing full stop, a leading capital lowered ("The download stalled" →
 * "the download stalled"; "HTTP 503" stays).
 */
export function downloadErrorText (reason: unknown): string {
    const message = (reason as { message?: unknown } | null)?.message ?? reason
    let text = (typeof message === 'string' ? message : '').replace(/\s+/g, ' ').trim()
    while (text.endsWith('.') || text.endsWith(' ')) {
        text = text.slice(0, -1)
    }
    return (text || 'no reason given').replace(/^([A-Z])(?=[a-z])/, letter => letter.toLowerCase())
}

export abstract class UpdaterService {
    /** Outcome of the last check(), or null before one ran or on platforms that don't report it. */
    lastCheckResult: UpdateCheckResult|null = null
    /**
     * The download of the release the last check found, shown under Update
     * in Settings. null when nothing downloads (no update, or Update opens
     * the release page instead).
     */
    download: UpdateDownload|null = null

    abstract check (): Promise<boolean>
    abstract update (): Promise<void>
}
