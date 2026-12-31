#!/usr/bin/env node
/**
 * Reads the template of every component with Angular's own parser. The app
 * compiles its templates when it starts, so a mistake in one (for example a
 * plain "@" or "}" in a text) isn't seen by the build: the app wouldn't start.
 *
 * Run: node scripts/check-templates.mjs [file…]
 */
import fs from 'node:fs'
import path from 'node:path'
import * as url from 'node:url'
import { execFileSync } from 'node:child_process'
import '@angular/compiler'
import { parseTemplate } from '@angular/compiler'
import pug from 'pug'
import ts from 'typescript'
import { allPackages } from './vars.mjs'

const root = path.resolve(url.fileURLToPath(new URL('.', import.meta.url)), '..')

/** The text of a template, or of the parts it is put together from: `${Base.template} ${require('./x.pug')}`. */
function partsOf (value, file) {
    const read = name => {
        const from = path.resolve(path.dirname(file), name)
        const icon = other => fs.readFileSync(path.resolve(path.dirname(from), other), 'utf8')
        return { file: from, text: from.endsWith('.pug') ? pug.renderFile(from, { doctype: 'html', pretty: true, require: icon }) : fs.readFileSync(from, 'utf8') }
    }
    if (ts.isStringLiteralLike(value)) {
        return [value.parent.name?.getText() === 'templateUrl' ? read(value.text) : { file, text: value.text }]
    }
    const parts = []
    const visit = node => {
        if (ts.isCallExpression(node) && node.expression.getText() === 'require' && ts.isStringLiteralLike(node.arguments[0])) {
            parts.push(read(node.arguments[0].text))
        } else if (ts.isPropertyAccessExpression(node) && node.name.text === 'template') {
            parts.push(null) // another class's template, checked there
        } else {
            ts.forEachChild(node, visit)
        }
    }
    visit(value)
    return parts.length ? parts.filter(Boolean) : [{ file, unreadable: value.getText().slice(0, 80) }]
}

/** The templates in a source file: { name, file, text }. */
export function templatesOf (file, source = fs.readFileSync(file, 'utf8')) {
    const found = []
    const add = (name, value) => found.push(...partsOf(value, file).map(part => ({ name, ...part })))
    const visit = node => {
        if (ts.isDecorator(node) && ts.isCallExpression(node.expression) && node.expression.expression.getText() === 'Component') {
            for (const property of node.expression.arguments[0]?.properties ?? []) {
                if (['template', 'templateUrl'].includes(property.name?.getText())) {
                    add(node.parent.name?.getText() ?? '?', property.initializer)
                }
            }
        } else if (ts.isPropertyDeclaration(node) && node.name.getText() === 'template' && node.initializer) {
            add(node.parent.name?.getText() ?? '?', node.initializer)
        }
        ts.forEachChild(node, visit)
    }
    visit(ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true))
    return found
}

export function errorsOf (template) {
    if (template.unreadable) {
        return [`can't be read here: ${template.unreadable}`]
    }
    return (parseTemplate(template.text, template.file, { preserveWhitespaces: false }).errors ?? []).map(e => e.toString().replace(/\s+/g, ' ').slice(0, 300))
}

if (process.argv[1] === url.fileURLToPath(import.meta.url)) {
    const files = process.argv.length > 2 ? process.argv.slice(2) : execFileSync('git', ['ls-files', '--', ...['app', 'tlink-license-client', ...allPackages].map(name => `${name}/src`)], { cwd: root, encoding: 'utf8' })
        .split('\n').filter(f => /\.ts$/.test(f) && !/\.(spec|d)\.ts$/.test(f)).map(f => path.join(root, f))
    let count = 0
    let bad = 0
    for (const file of files) {
        for (const template of templatesOf(file)) {
            count++
            for (const error of errorsOf(template)) {
                bad++
                console.error(`${path.relative(root, template.file)} (${template.name}): ${error}`)
            }
        }
    }
    console.log(`${count} templates, ${bad} errors`)
    process.exitCode = bad || !count ? 1 : 0
}
