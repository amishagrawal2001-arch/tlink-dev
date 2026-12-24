import type { PartialProfile, Profile } from './api/profileProvider'
import { restoreProfileSecrets, stripProfileSecrets } from './secrets'

const STORAGE_KEY = 'recentProfiles'

/**
 * The profiles opened last, for the "Recent" part of the profile list. They are kept in localStorage,
 * which isn't encrypted, so without their passwords and other secrets: those come from the saved profile.
 */
export class RecentProfiles {
    constructor (
        private storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>,
        /** The names of the options that are secrets (`ConfigService.secretProfileOptionKeys`). */
        private secretKeys: () => string[],
        private savedProfiles: () => PartialProfile<Profile>[],
    ) { }

    list (max: number): PartialProfile<Profile>[] {
        const recent = this.read().slice(0, max)
        restoreProfileSecrets(recent, this.secretKeys(), id => this.savedProfiles().find(profile => profile.id === id)?.options)
        return recent
    }

    /** Puts a profile first. With a `max` of 0 nothing is remembered. */
    add (profile: PartialProfile<Profile>, max: number): void {
        const others = this.read().filter(other => other.group !== profile.group || other.name !== profile.name)
        this.write([profile, ...others].slice(0, max))
    }

    clear (): void {
        this.storage.removeItem(STORAGE_KEY)
    }

    /** Up to version 2.1.40 the secrets were stored too: drops those copies. */
    dropStoredSecrets (): void {
        if (this.storage.getItem(STORAGE_KEY)) {
            this.write(this.read())
        }
    }

    private read (): PartialProfile<Profile>[] {
        try {
            const stored: unknown = JSON.parse(this.storage.getItem(STORAGE_KEY) ?? '[]')
            return Array.isArray(stored) ? stored : []
        } catch {
            return []
        }
    }

    private write (profiles: PartialProfile<Profile>[]): void {
        // A copy: these are the profiles of the open tabs.
        const copy: PartialProfile<Profile>[] = JSON.parse(JSON.stringify(profiles))
        stripProfileSecrets(copy, this.secretKeys())
        this.storage.setItem(STORAGE_KEY, JSON.stringify(copy))
    }
}
