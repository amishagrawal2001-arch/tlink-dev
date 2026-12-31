/** The part of robotjs that is used here. */
export interface Robot {
    moveMouse: (x: number, y: number) => void
    dragMouse: (x: number, y: number) => void
    mouseToggle: (state: 'down' | 'up', button: 'left' | 'middle' | 'right') => void
    scrollMouse: (x: number, y: number) => void
    keyToggle: (key: string, state: 'down' | 'up', modifiers?: string[]) => void
    unicodeTap: (code: number) => void
    setMouseDelay: (ms: number) => void
    setKeyboardDelay: (ms: number) => void
}

/** Where the shared screen is, in the coordinates the system's pointer has. */
export interface ScreenArea { x: number, y: number, width: number, height: number }

type Modifier = 'shift' | 'control' | 'alt' | 'command'

/** Keysyms (X11's numbers for keys, which VNC uses) in a row from `first`; '' for those left out. */
const row = (first: number, ...names: string[]): [number, string][] => names.map((name, i): [number, string] => [first + i, name]).filter(x => x[1])

const NAMED = new Map<number, string>([
    ...row(0x20, 'space'),
    ...row(0xfe20, 'tab'), // with Shift
    ...row(0xff08, 'backspace', 'tab'),
    ...row(0xff0d, 'enter'),
    ...row(0xff1b, 'escape'),
    ...row(0xff50, 'home', 'left', 'up', 'right', 'down', 'pageup', 'pagedown', 'end'),
    ...row(0xff61, 'printscreen', '', 'insert', '', '', '', 'menu'),
    // The number block, without and with Num Lock
    ...row(0xff8d, 'enter'),
    ...row(0xff95, 'home', 'left', 'up', 'right', 'down', 'pageup', 'pagedown', 'end', '', 'insert', 'delete'),
    ...row(0xffaa, '*', '+', '', '-', '.', '/', '0', '1', '2', '3', '4', '5', '6', '7', '8', '9'),
    ...row(0xffbe, ...Array.from({ length: 24 }, (_, i) => `f${i + 1}`)),
    ...row(0xffe5, 'capslock'),
    ...row(0xffff, 'delete'),
])

const modifiers = (alt: Modifier, command: Modifier) => new Map<number, Modifier>([
    [0xffe1, 'shift'], [0xffe2, 'shift'], [0xffe3, 'control'], [0xffe4, 'control'],
    [0xffe9, alt], [0xffea, alt], [0xffe7, command], [0xffe8, command], [0xffeb, command], [0xffec, command],
])
const MODIFIERS = modifiers('alt', 'command')
/** VNC has no ⌘: viewers send Alt for the key next to the space bar and Super for the one after, and Macs take them so. */
const MAC_MODIFIERS = modifiers('command', 'alt')
/** The third level of a keyboard ("AltGr"): the character it makes comes by itself. */
const LEVEL_THREE = new Set([0xfe03, 0xff7e])

/** The key under a sign on a US keyboard, for shortcuts such as ⌘? */
const UNSHIFTED: Record<string, string> = {
    '!': '1', '@': '2', '#': '3', $: '4', '%': '5', '^': '6', '&': '7', '*': '8', '(': '9', ')': '0',
    _: '-', '+': '=', '{': '[', '}': ']', '|': '\\', ':': ';', '"': '\'', '<': ',', '>': '.', '?': '/', '~': '`',
}

/** The character a keysym stands for, or null. */
export function characterOf (keysym: number): number | null {
    if (keysym >= 0x20 && keysym <= 0x7e || keysym >= 0xa0 && keysym <= 0xff) {
        return keysym
    }
    if (keysym >= 0x01000100 && keysym <= 0x0110ffff) {
        return keysym - 0x01000000
    }
    return keysym === 0x20ac ? 0x20ac : null
}

/** Turns what viewers type and point at into this computer's own keys and pointer. */
export class ScreenInput {
    private held = new Map<number, Modifier>()
    private pressed = new Map<number, { key: string, modifiers: string[] }>()
    private buttons = 0

    constructor (private robot: Robot, private os: string = process.platform) {
        // Its pauses are for scripts; here they would block the window.
        robot.setMouseDelay(0)
        robot.setKeyboardDelay(0)
    }

    /** `at` is a point in a picture of the size `screen`, which shows the part `area` of the system's coordinates. */
    pointer (at: { x: number, y: number, buttons: number }, screen: { width: number, height: number }, area: ScreenArea): void {
        const { x, y, buttons } = at
        const toX = Math.round(area.x + x * area.width / screen.width)
        const toY = Math.round(area.y + y * area.height / screen.height)
        // macOS tells moving from dragging
        if (this.os === 'darwin' && this.buttons & 0b111) {
            this.robot.dragMouse(toX, toY)
        } else {
            this.robot.moveMouse(toX, toY)
        }
        for (const [bit, button] of [[1, 'left'], [2, 'middle'], [4, 'right']] as const) {
            if ((buttons ^ this.buttons) & bit) {
                this.robot.mouseToggle(buttons & bit ? 'down' : 'up', button)
            }
        }
        // The wheel is four more "buttons", one press for each notch.
        const notch = this.os === 'win32' ? 120 : this.os === 'darwin' ? 40 : 1
        for (const [bit, right, up] of [[8, 0, 1], [16, 0, -1], [32, -1, 0], [64, 1, 0]]) {
            if (buttons & bit && !(this.buttons & bit)) {
                // Windows counts to the right, macOS and X11 to the left
                this.robot.scrollMouse((this.os === 'win32' ? right : -right) * notch, up * notch)
            }
        }
        this.buttons = buttons
    }

    key (keysym: number, down: boolean): void {
        const name = (this.os === 'darwin' ? MAC_MODIFIERS : MODIFIERS).get(keysym)
        if (name) {
            if (down) {
                this.held.set(keysym, name)
            } else {
                this.held.delete(keysym)
            }
            // Both Shift keys held, one let go: Shift is still held.
            if (down || ![...this.held.values()].includes(name)) {
                this.robot.keyToggle(name, down ? 'down' : 'up')
            }
            return
        }
        if (!down) {
            this.release(keysym)
            return
        }
        if (LEVEL_THREE.has(keysym)) {
            return
        }
        const character = characterOf(keysym)
        const key = NAMED.get(keysym) ?? (character === null ? null : this.keyFor(character))
        if (key) {
            // macOS takes held keys from the event itself, not from what is held.
            const held = this.os === 'darwin' ? [...new Set(this.held.values())] : []
            this.pressed.set(keysym, { key, modifiers: held })
            this.robot.keyToggle(key, 'down', held)
        } else if (character !== null && this.os !== 'linux') { // X11 types only what is on the keyboard
            this.robot.unicodeTap(character)
        }
    }

    /** The key for a character, or null when it has to be typed as a character. */
    private keyFor (code: number): string | null {
        if (code > 0x7e) {
            return null
        }
        const held = [...this.held.values()]
        const character = String.fromCharCode(code)
        // "A" with Shift held is the key "a": asking for "A" would press Shift a second time.
        const key = held.includes('shift') ? character.toLowerCase() : character
        if (this.os !== 'darwin' || /[a-zA-Z0-9]/.test(key)) {
            return key
        }
        // macOS finds only what a key makes without Shift, which differs from keyboard to keyboard:
        // a sign is typed as such, unless it is part of a shortcut.
        return held.some(name => name !== 'shift') ? UNSHIFTED[key] ?? key : null
    }

    private release (keysym: number): void {
        const pressed = this.pressed.get(keysym)
        if (!pressed) {
            return
        }
        this.pressed.delete(keysym)
        this.robot.keyToggle(pressed.key, 'up', pressed.modifiers)
        // Letting go of the key also let go of the modifiers that came with it: "!" brings its Shift along.
        const lost = this.os === 'darwin' ? pressed.modifiers : /^[^a-z0-9]$/.test(pressed.key) ? ['shift'] : []
        for (const name of new Set(this.held.values())) {
            if (lost.includes(name)) {
                this.robot.keyToggle(name, 'down')
            }
        }
    }

    /** A viewer that is gone can't let go of what it held. */
    releaseAll (): void {
        for (const keysym of [...this.pressed.keys()]) {
            this.release(keysym)
        }
        for (const name of new Set(this.held.values())) {
            this.robot.keyToggle(name, 'up')
        }
        this.held.clear()
        for (const [bit, button] of [[1, 'left'], [2, 'middle'], [4, 'right']] as const) {
            if (this.buttons & bit) {
                this.robot.mouseToggle('up', button)
            }
        }
        this.buttons = 0
    }
}
