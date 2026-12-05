/** Append `chunk` and keep only the last `max` characters. */
export function appendCapped (buffer: string, chunk: string, max: number): string {
    const next = buffer + chunk
    return next.length > max ? next.slice(-max) : next
}
