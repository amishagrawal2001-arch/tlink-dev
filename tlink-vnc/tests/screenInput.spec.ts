import { characterOf, Robot, ScreenInput } from '../src/server/screenInput'

const SHIFT = 0xffe1
const RIGHT_SHIFT = 0xffe2
const CONTROL = 0xffe3
const COMMAND = 0xffe9 // what viewers send for ⌘, and for Alt next to the space bar
const ENTER = 0xff0d
const char = (text: string) => text.charCodeAt(0)
const SCREEN = { width: 1000, height: 500 }
const AREA = { x: -100, y: 50, width: 2000, height: 1000 }

const US = new Set('abcdefghijklmnopqrstuvwxyz0123456789-=[]\\;\',./`')
const FRENCH = new Set('abcdefghijklmnopqrstuvwxyz&é"\'(-è_çà)=^$ù*,;:!<')

function setup (os: string, unshifted: Set<string> | null = null) {
    const log: string[] = []
    const note = (name: string) => (...args: unknown[]) => { log.push([name, ...args.flat()].join(' ')) }
    const robot: Robot = {
        moveMouse: note('move'), dragMouse: note('drag'), mouseToggle: note('mouse'), scrollMouse: note('wheel'),
        keyToggle: note('key'), unicodeTap: note('type'), setMouseDelay: () => undefined, setKeyboardDelay: () => undefined,
    }
    const input = new ScreenInput(robot, os, unshifted)
    const type = (...keys: number[]) => {
        keys.forEach(x => input.key(x, true))
        keys.reverse().forEach(x => input.key(x, false))
        return log.splice(0)
    }
    return { input, log, type }
}

describe('keys of a viewer', () => {
    it('types letters, with Shift only once', () => {
        expect(setup('win32').type(char('a'))).toEqual(['key a down', 'key a up'])
        expect(setup('win32').type(SHIFT, char('A'))).toEqual(['key shift down', 'key a down', 'key a up', 'key shift up'])
        expect(setup('linux').type(SHIFT, char('A'))).toEqual(['key shift down', 'key a down', 'key a up', 'key shift up'])
    })

    it('adds Shift for viewers that only send the capital', () => {
        for (const os of ['win32', 'linux', 'darwin']) {
            for (const keys of [null, US]) {
                expect(setup(os, keys).type(char('H'))).toEqual(['key h down shift', 'key shift up', 'key h up'])
            }
        }
        // "He", typed so fast that "e" goes down before "H" is up
        const { input, log } = setup('win32')
        input.key(char('H'), true)
        input.key(char('e'), true)
        expect(log).toEqual(['key h down shift', 'key shift up', 'key e down'])
    })

    it('types signs with the keyboard this computer has', () => {
        // X11: with the key, and with Shift where it needs one
        expect(setup('linux', US).type(char('_'))[0]).toBe('key _ down shift')
        expect(setup('linux').type(char('_'))[0]).toBe('key _ down shift')
        expect(setup('linux', US).type(char('-'))[0]).toBe('key - down')
        expect(setup('linux', US).type(SHIFT, char('_'))[1]).toBe('key _ down')
        expect(setup('linux', FRENCH).type(char('_'))[0]).toBe('key _ down')
        expect(setup('linux', FRENCH).type(char('1'))[0]).toBe('key 1 down shift')
        // Windows and macOS: as a character, unless a key makes it without Shift
        for (const os of ['win32', 'darwin']) {
            expect(setup(os, US).type(char('/'))[0]).toBe('key / down')
            expect(setup(os, US).type(char('?'))).toEqual([`type ${char('?')}`])
            expect(setup(os, US).type(SHIFT, char('?'))).toEqual(['key shift down', `type ${char('?')}`, 'key shift up'])
            expect(setup(os, US).type(char('1'))[0]).toBe('key 1 down')
            expect(setup(os, FRENCH).type(char('1'))).toEqual([`type ${char('1')}`])
            expect(setup(os).type(char('1'))[0]).toBe('key 1 down')
        }
        // no Latin letters on it
        expect(setup('win32', new Set('абв')).type(char('a'))).toEqual([`type ${char('a')}`])
    })

    it('tells macOS what is held with each key, and presses it again afterwards', () => {
        const { input, log } = setup('darwin')
        input.key(COMMAND, true)
        input.key(char('c'), true)
        input.key(char('c'), false)
        input.key(COMMAND, false)
        expect(log).toEqual(['key command down', 'key c down command', 'key c up command', 'key command down', 'key command up'])
    })

    it('types signs on macOS as characters, except in shortcuts', () => {
        expect(setup('darwin').type(SHIFT, char('?'))).toEqual(['key shift down', `type ${char('?')}`, 'key shift up'])
        expect(setup('darwin').type(COMMAND, char('+'))[1]).toBe('key = down command')
    })

    it('types characters that aren\'t on the keyboard, where the system can', () => {
        expect(setup('darwin').type(0xe9)).toEqual(['type 233'])
        expect(setup('win32').type(0x010020ac)).toEqual(['type 8364'])
        expect(setup('linux').type(0xe9)).toEqual([])
        expect(characterOf(0xff0d)).toBeNull()
    })

    it('knows named keys and the number block, and ignores what nobody knows', () => {
        const { type } = setup('linux')
        expect(type(ENTER)[0]).toBe('key enter down')
        expect(type(0xffc9)[0]).toBe('key f12 down')
        expect(type(0xffb7)[0]).toBe('key 7 down')
        expect(type(0xff97)[0]).toBe('key up down')
        expect(type(0x1008ff13)).toEqual([])
        expect(type(0xfe03)).toEqual([])
    })

    it('lets go of Shift when both are up', () => {
        const { input, log } = setup('win32')
        input.key(SHIFT, true)
        input.key(RIGHT_SHIFT, true)
        input.key(SHIFT, false)
        expect(log).toEqual(['key shift down', 'key shift down'])
        input.key(RIGHT_SHIFT, false)
        expect(log.at(-1)).toBe('key shift up')
    })

    it('lets go of everything when the viewer is gone', () => {
        const { input, log } = setup('win32')
        input.key(CONTROL, true)
        input.key(char('x'), true)
        input.pointer({ x: 0, y: 0, buttons: 1 }, SCREEN, AREA)
        log.splice(0)
        input.releaseAll()
        expect(log).toEqual(['key x up', 'key control up', 'mouse up left'])
        log.splice(0)
        input.releaseAll()
        expect(log).toEqual([])
    })
})

describe('the pointer of a viewer', () => {
    it('is put where the shared screen is', () => {
        const { input, log } = setup('win32')
        input.pointer({ x: 500, y: 250, buttons: 0 }, SCREEN, AREA)
        expect(log).toEqual(['move 900 550'])
    })

    it('presses, drags and lets go', () => {
        const { input, log } = setup('darwin')
        input.pointer({ x: 0, y: 0, buttons: 1 }, SCREEN, AREA)
        input.pointer({ x: 10, y: 10, buttons: 1 }, SCREEN, AREA)
        input.pointer({ x: 10, y: 10, buttons: 0 }, SCREEN, AREA)
        input.pointer({ x: 10, y: 10, buttons: 4 }, SCREEN, AREA)
        expect(log).toEqual(['move -100 50', 'mouse down left', 'drag -80 70', 'drag -80 70', 'mouse up left', 'move -80 70', 'mouse down right'])
    })

    it.each([['win32', 'wheel 0 120', 'wheel 0 -120', 'wheel 120 0'], ['darwin', 'wheel 0 40', 'wheel 0 -40', 'wheel -40 0'], ['linux', 'wheel 0 1', 'wheel 0 -1', 'wheel -1 0']])('turns the wheel up, down and to the right (%s)', (os, up, down, right) => {
        const { input, log } = setup(os)
        for (const button of [8, 16, 64]) {
            input.pointer({ x: 0, y: 0, buttons: button }, SCREEN, AREA)
            input.pointer({ x: 0, y: 0, buttons: 0 }, SCREEN, AREA)
        }
        expect(log.filter(x => x.startsWith('wheel')).map(x => x.replace('-0', '0'))).toEqual([up, down, right])
    })
})
