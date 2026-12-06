/**
 * What the most recent update check found:
 * - `available`: a newer release exists
 * - `up-to-date`: this is the latest release
 * - `failed`: the check couldn't complete (offline, GitHub error...)
 * - `dev-build`: running from source, which updates from git, not releases
 */
export type UpdateCheckResult = 'available' | 'up-to-date' | 'failed' | 'dev-build'

export abstract class UpdaterService {
    /** Outcome of the last check(), or null before one ran or on platforms that don't report it. */
    lastCheckResult: UpdateCheckResult|null = null

    abstract check (): Promise<boolean>
    abstract update (): Promise<void>
}
