import { randomId } from '../src/utils/randomId'

it('makes a different version 4 UUID every time', () => {
    const ids = Array.from({ length: 5000 }, randomId)
    expect(new Set(ids).size).toBe(ids.length)
    for (const id of ids) {
        expect(id).toMatch(/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/)
    }
    // Every other digit takes every value
    for (const place of [...ids[0]].map((_, i) => i).filter(i => ![8, 13, 14, 18, 19, 23].includes(i))) {
        expect(new Set(ids.map(id => id[place])).size).toBe(16)
    }
})
