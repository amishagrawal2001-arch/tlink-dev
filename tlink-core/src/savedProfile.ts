/**
 * Makes the saved entry the same as `profile`. That may be a view of this
 * very entry (a ConfigProxy, as an open tab has it): it is read before the
 * entry is emptied, or nothing would be left of it.
 */
export function replaceSavedProfile (saved: Record<string, any>, profile: Record<string, any>): void {
    const next = { ...profile }
    for (const key of Object.keys(saved)) {
        // eslint-disable-next-line @typescript-eslint/no-dynamic-delete
        delete saved[key]
    }
    Object.assign(saved, next)
}
