import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

import { MCP_CA_BUNDLE_FILE, refreshCaBundleFor, systemCaBundle } from '../src/mcp/caBundle'
import { findMcpPreset, findSamePresetServer, McpPreset, mcpServerFromPreset, presetEnv } from '../src/mcp/presets'

const pem = (name: string) => `-----BEGIN CERTIFICATE-----\n${name}\n-----END CERTIFICATE-----`
const fetch = findMcpPreset('fetch') as McpPreset
const time = findMcpPreset('time') as McpPreset

describe('Certificate bundle for Python servers that fetch pages', () => {
    it('joins the public and the system\'s trusted certificates, once each', () => {
        const source = (type: 'bundled' | 'system') => type === 'bundled' ? [pem('public-1'), pem('public-2')] : [pem('work-inspection-root'), pem('public-1')]
        expect(systemCaBundle(source)).toBe(`${[pem('public-1'), pem('public-2'), pem('work-inspection-root')].join('\n')}\n`)
    })

    it('has none where Node.js can\'t list certificates', () => {
        expect(systemCaBundle(null as any)).toBeNull()
        expect(systemCaBundle(() => [])).toBeNull()
        expect(systemCaBundle(() => { throw new Error('unsupported') })).toBeNull()
    })

    it('writes AI Chat\'s bundle before the server starts, and only that file', () => {
        const writes: string[] = []
        const using = { bundle: () => 'PEM', write: (file: string) => writes.push(file) }
        const file = path.join('/cfg/ai-chat', MCP_CA_BUNDLE_FILE)
        expect(refreshCaBundleFor({ SSL_CERT_FILE: file, A: '1' }, using)).toEqual({ SSL_CERT_FILE: file, A: '1' })
        expect(refreshCaBundleFor({ SSL_CERT_FILE: '/etc/ssl/cert.pem' }, using)).toEqual({ SSL_CERT_FILE: '/etc/ssl/cert.pem' })
        expect(refreshCaBundleFor({}, using)).toEqual({})
        expect(writes).toEqual([file])
    })

    it('keeps the last bundle when a new one can\'t be written, and starts without one when there\'s none', () => {
        const file = path.join('/elsewhere/ai-chat', MCP_CA_BUNDLE_FILE)
        const failing = { bundle: () => 'PEM', write: () => { throw new Error('EACCES') } }
        expect(refreshCaBundleFor({ SSL_CERT_FILE: file, A: '1' }, { ...failing, exists: () => true })).toEqual({ SSL_CERT_FILE: file, A: '1' })
        // A path synced from another computer: no file at all.
        expect(refreshCaBundleFor({ SSL_CERT_FILE: file, A: '1' }, { ...failing, exists: () => false })).toEqual({ A: '1' })
        expect(refreshCaBundleFor({ SSL_CERT_FILE: file }, { bundle: () => null, exists: () => false })).toEqual({})
        expect(refreshCaBundleFor({ SSL_CERT_FILE: file }, { bundle: () => null, exists: () => true })).toEqual({ SSL_CERT_FILE: file })
    })

    it('makes the folder and writes the file', () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-ca-'))
        try {
            const file = path.join(dir, 'ai-chat', MCP_CA_BUNDLE_FILE)
            refreshCaBundleFor({ SSL_CERT_FILE: file }, { bundle: () => `${pem('x')}\n` })
            expect(fs.readFileSync(file, 'utf8')).toBe(`${pem('x')}\n`)
        } finally {
            fs.rmSync(dir, { recursive: true, force: true })
        }
    })

    it('points the web reader at the bundle, when this computer can list its certificates', () => {
        const dataDir = path.resolve('/cfg/ai-chat')
        expect(presetEnv(fetch, { dataDir, systemCertificates: true })).toEqual({ SSL_CERT_FILE: path.join(dataDir, MCP_CA_BUNDLE_FILE) })
        expect(presetEnv(fetch, { dataDir })).toEqual({})
        expect(presetEnv(time, { dataDir, systemCertificates: true })).toEqual({})
        // Adding it again finds the one already added.
        const server = mcpServerFromPreset(fetch, { dataDir, systemCertificates: true }, false)
        expect(findSamePresetServer([{ ...server, id: 'old' }], mcpServerFromPreset(fetch, { dataDir, systemCertificates: true }, false))?.id).toBe('old')
    })
})
