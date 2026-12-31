// Run: node --experimental-strip-types --test app/lib/pluginCompatibility.test.mjs
import assert from 'node:assert/strict'
import test from 'node:test'
import { angularCoreForPlugins, templateForNewAngular } from '../src/pluginCompatibility.ts'

const seen = []
const record = name => value => { seen.push([name, value]); return name }
const core = {
    Component: Object.assign(record('Component'), { prototype: { ngMetadataName: 'Component' } }),
    Directive: record('Directive'),
    Pipe: record('Pipe'),
    ɵɵdefineComponent: record('define'),
    ɵɵdefineDirective: record('define'),
    ɵɵdefinePipe: record('define'),
    Injectable: record('Injectable'),
}
const last = () => seen.at(-1)[1]

test('a component of an older plugin belongs to its module', () => {
    const angular = angularCoreForPlugins(core)
    assert.equal(angular.Component({ selector: 'a' }), 'Component')
    assert.deepEqual(last(), { selector: 'a', standalone: false })
    angular.Directive()
    assert.deepEqual(last(), { standalone: false })
    angular.Pipe({ name: 'p' })
    assert.deepEqual(last(), { name: 'p', standalone: false })
    angular['ɵɵdefineComponent']({ type: 1 })
    assert.deepEqual(last(), { type: 1, standalone: false })
})

test('a component that says what it is stays as it is', () => {
    const angular = angularCoreForPlugins(core)
    for (const metadata of [{ standalone: true, template: 'a@for' }, { imports: [], template: 'a@for' }]) {
        angular.Component(metadata)
        assert.deepEqual(last(), metadata)
    }
    angular['ɵɵdefineComponent']({ type: 1, standalone: true })
    assert.equal(last().standalone, true)
})

test('everything else is the real Angular, plus InjectFlags', () => {
    const angular = angularCoreForPlugins(core)
    assert.equal(angular.Injectable, core.Injectable)
    assert.equal(angular.Component.prototype.ngMetadataName, 'Component')
    assert.equal(angular.InjectFlags.Optional, 8)
    assert.equal(core.InjectFlags, undefined)
})

test('an "@" in a text is not taken for a block', () => {
    for (const [text, expected] of [
        ['Example: admin@fortigate-1', 'Example: admin&#64;fortigate-1'],
        ['<input placeholder="user@switch">', '<input placeholder="user&#64;switch">'],
        ['admin@router-1', 'admin@router-1'],
        ['<div [@error]="x" @fade></div>', '<div [@error]="x" @fade></div>'],
        ['<b>a</b>@if (x) { <i>b</i> }', '<b>a</b>@if (x) { <i>b</i> }'],
        ['<p @error="x">', '<p @error="x">'],
    ]) {
        assert.equal(templateForNewAngular(text), expected)
    }
})
