/**
 * Where two byte arrays first differ, or -1 when they are the same. For file
 * contents: jest's toEqual goes through a typed array one element at a time,
 * which took minutes for the 9 MB files here.
 */
export function firstDifference (a: Uint8Array, b: Uint8Array): number {
    if (Buffer.compare(a, b) === 0) {
        return -1
    }
    const length = Math.min(a.length, b.length)
    for (let i = 0; i < length; i++) {
        if (a[i] !== b[i]) {
            return i
        }
    }
    return length
}
