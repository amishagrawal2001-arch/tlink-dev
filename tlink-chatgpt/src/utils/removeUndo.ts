/**
 * Take items out of a list so Undo can put them back where they were:
 * AI Chat's Delete (one message) and Clear (all of them).
 */

export interface RemovedItem<T> {
    item: T
    /** Where it was in the list it was removed from. */
    index: number
}

/** The list without `items`, and each removed item with its old position (ascending). */
export function removeItems<T> (list: readonly T[], items: readonly T[]): { kept: T[], removed: RemovedItem<T>[] } {
    const remove = new Set(items)
    const kept: T[] = []
    const removed: RemovedItem<T>[] = []
    list.forEach((item, index) => {
        if (remove.has(item)) {
            removed.push({ item, index })
        } else {
            kept.push(item)
        }
    })
    return { kept, removed }
}

/**
 * Put removed items back at their old positions. Items added to the end
 * since (a new question and its reply) stay after them. One that is
 * already in the list (same `key`, e.g. a message id that another window
 * saved back) is not added twice.
 */
export function restoreItems<T> (list: readonly T[], removed: readonly RemovedItem<T>[], key: (item: T) => unknown = item => item): T[] {
    const result = [...list]
    const present = new Set(list.map(key))
    for (const { item, index } of [...removed].sort((a, b) => a.index - b.index)) {
        if (present.has(key(item))) {
            continue
        }
        result.splice(Math.min(index, result.length), 0, item)
        present.add(key(item))
    }
    return result
}
