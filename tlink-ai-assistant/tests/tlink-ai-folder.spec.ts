import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import {
    settleTabbyFolder,
    tabbyDataFolder,
    tabbyDataFolderLabel,
} from '../src/utils/tlink-ai-folder.utils'

let home: string
const root = () => path.join(home, '.tlinkAI')
const legacy = () => path.join(home, '.tabby')
const write = (file: string, text = 'x') => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text) }
const settle = () => settleTabbyFolder(home, fs, path, process.platform)

beforeEach(() => { home = fs.mkdtempSync(path.join(os.tmpdir(), 'tlinkai-home-')) })
afterEach(() => { fs.rmSync(home, { recursive: true, force: true }) })

describe('settleTabbyFolder', () => {
    test('moves ~/.tabby (models, config, accounts) to ~/.tlinkAI and links ~/.tabby to it', () => {
        write(path.join(legacy(), 'models', 'TabbyML', 'StarCoder-1B', 'ggml', 'model-00001-of-00001.gguf'), 'weights')
        write(path.join(legacy(), 'config.toml'), '[model.completion.local]\nmodel_id = "StarCoder-1B"\n')
        write(path.join(legacy(), 'ee', 'db.sqlite'), 'accounts')

        expect(settle()).toEqual({ result: 'moved', linked: true })
        expect(fs.readFileSync(path.join(root(), 'models', 'TabbyML', 'StarCoder-1B', 'ggml', 'model-00001-of-00001.gguf'), 'utf8')).toBe('weights')
        expect(fs.readFileSync(path.join(root(), 'ee', 'db.sqlite'), 'utf8')).toBe('accounts')
        expect(fs.lstatSync(legacy()).isSymbolicLink()).toBe(true)
        // A Tabby started without TABBY_ROOT reads and writes the same files.
        expect(fs.readFileSync(path.join(legacy(), 'config.toml'), 'utf8')).toContain('StarCoder-1B')
        write(path.join(legacy(), 'events', 'new.json'))
        expect(fs.existsSync(path.join(root(), 'events', 'new.json'))).toBe(true)
        expect(tabbyDataFolder(home, fs, path)).toBe(root())
    })

    test('runs once: afterwards it only reports ready', () => {
        write(path.join(legacy(), 'config.toml'))
        expect(settle().result).toBe('moved')
        expect(settle()).toEqual({ result: 'ready' })
        expect(settle()).toEqual({ result: 'ready' })
        expect(fs.readFileSync(path.join(root(), 'config.toml'), 'utf8')).toBe('x')
    })

    test('no ~/.tabby: creates ~/.tlinkAI and the link', () => {
        expect(settle()).toEqual({ result: 'ready' })
        expect(fs.lstatSync(root()).isDirectory()).toBe(true)
        expect(fs.lstatSync(legacy()).isSymbolicLink()).toBe(true)
        expect(tabbyDataFolder(home, fs, path)).toBe(root())
    })

    test('an empty ~/.tlinkAI does not stop the move', () => {
        fs.mkdirSync(root())
        write(path.join(legacy(), 'config.toml'), 'mine')
        expect(settle()).toEqual({ result: 'moved', linked: true })
        expect(fs.readFileSync(path.join(root(), 'config.toml'), 'utf8')).toBe('mine')
    })

    test('two folders with files are never merged: both stay, ~/.tlinkAI is used', () => {
        write(path.join(legacy(), 'config.toml'), 'old')
        write(path.join(root(), 'config.toml'), 'new')
        expect(settle()).toEqual({ result: 'both' })
        expect(fs.readFileSync(path.join(legacy(), 'config.toml'), 'utf8')).toBe('old')
        expect(fs.readFileSync(path.join(root(), 'config.toml'), 'utf8')).toBe('new')
        expect(tabbyDataFolder(home, fs, path)).toBe(root())
    })

    test('a move that fails (Windows, server running) keeps ~/.tabby in use and says why', () => {
        write(path.join(legacy(), 'config.toml'))
        const busy = { ...fs, renameSync: () => { throw new Error('EBUSY: resource busy or locked') } }
        expect(settleTabbyFolder(home, busy as any, path, 'win32')).toEqual({ result: 'failed', error: 'EBUSY: resource busy or locked' })
        expect(fs.existsSync(root())).toBe(false)
        expect(tabbyDataFolder(home, fs, path)).toBe(legacy())
    })

    test('Windows links with a junction (no admin rights needed)', () => {
        write(path.join(legacy(), 'config.toml'))
        const types: (string | undefined)[] = []
        const recording = { ...fs, symlinkSync: (target: string, at: string, type?: any) => { types.push(type); fs.symlinkSync(target, at, process.platform === 'win32' ? type : 'dir') } }
        expect(settleTabbyFolder(home, recording as any, path, 'win32')).toEqual({ result: 'moved', linked: true })
        expect(types).toEqual(['junction'])
    })

    test('the move still counts when the link can\'t be made', () => {
        write(path.join(legacy(), 'config.toml'))
        const noLinks = { ...fs, symlinkSync: () => { throw new Error('EPERM') } }
        expect(settleTabbyFolder(home, noLinks as any, path, 'darwin')).toEqual({ result: 'moved', linked: false })
        expect(fs.existsSync(path.join(root(), 'config.toml'))).toBe(true)
    })
})

describe('tabbyDataFolder before anything moved', () => {
    test('a real ~/.tabby is used until it moves; otherwise ~/.tlinkAI', () => {
        expect(tabbyDataFolder(home, fs, path)).toBe(root())
        fs.mkdirSync(legacy())
        expect(tabbyDataFolder(home, fs, path)).toBe(legacy())
    })

    test('labels', () => {
        expect(tabbyDataFolderLabel('/Users/a/.tlinkAI')).toBe('~/.tlinkAI')
        expect(tabbyDataFolderLabel('/Users/a/.tabby')).toBe('~/.tabby')
        expect(tabbyDataFolderLabel('C:\\Users\\a\\.tabby')).toBe('~/.tabby')
        expect(tabbyDataFolderLabel('C:\\Users\\a\\.tlinkAI')).toBe('~/.tlinkAI')
    })
})
