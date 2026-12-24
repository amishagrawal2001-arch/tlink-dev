/**
 * The collections, environments, cookies and history are lists in the config.
 * Every tab and window shows the same ones, so they're always read from the
 * config, never kept as a copy: saving an old copy would undo what another
 * tab or window saved since. After a change elsewhere the list holds new
 * objects, and an entry held from before is found again by its id.
 */
export function indexOfEntry<T extends { id: string }> (list: T[], entry: T): number {
    // The object itself first: imported requests can share an id.
    const index = list.indexOf(entry)
    return index >= 0 ? index : list.findIndex(x => x.id === entry.id)
}

export function findEntry<T extends { id: string }> (list: T[], entry: T): T | null {
    return list[indexOfEntry(list, entry)] ?? null
}
