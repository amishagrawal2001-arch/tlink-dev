/// <reference path="./clone-deep.d.ts" />
import { ConfigProxy } from '../src/configProxy'

const defaults = { name: '', colors: { name: 'AdventureTime', background: '#1f1d45', cursor: '#efbf38' } }
const open = (saved: Record<string, any>) => new ConfigProxy(saved, defaults) as any

describe('ConfigProxy: a member that is an object', () => {
    it('gets the new fields, and drops the ones the new value does not have', () => {
        const saved: Record<string, any> = { colors: { name: 'Old', cursor: '#000000' } }
        const tab = open(saved)
        tab.colors = { name: 'Dracula', background: '#1e1f29' }
        expect([tab.colors.name, tab.colors.background, tab.colors.cursor]).toEqual(['Dracula', '#1e1f29', '#efbf38'])
        expect(saved.colors).toEqual({ name: 'Dracula', background: '#1e1f29' })
    })

    it('follows when the saved object was replaced before (Apply in Color Templates)', () => {
        const saved: Record<string, any> = {}
        const tabs = [open(saved), open(saved)]
        saved.colors = { name: 'Dracula', background: '#1e1f29' }
        for (const tab of tabs) {
            tab.colors = { name: 'Dracula', background: '#1e1f29' }
        }
        expect(tabs.map(tab => tab.colors.background)).toEqual(['#1e1f29', '#1e1f29'])
        expect(saved.colors).toEqual({ name: 'Dracula', background: '#1e1f29' })
    })

    it('goes back to the defaults with nothing', () => {
        const saved: Record<string, any> = { colors: { name: 'Dracula' } }
        const tab = open(saved)
        tab.colors = null
        expect(tab.colors.name).toBe('AdventureTime')
        expect(saved.colors).toEqual({})
    })

    it('can be set to itself, and keeps no helper functions in the saved settings', () => {
        const saved: Record<string, any> = { colors: { name: 'Dracula' } }
        const tab = open(saved)
        tab.colors = tab.colors // eslint-disable-line no-self-assign
        expect(tab.colors.name).toBe('Dracula')
        expect(Object.keys(saved.colors).filter(name => name.startsWith('__'))).toEqual([])
    })
})
