/* eslint-disable @typescript-eslint/no-unsafe-enum-comparison */
export enum TelnetCommands {
    SUBOPTION_SEND = 1,
    SUBOPTION_END = 240,
    GA = 249,
    SUBOPTION = 250,
    WILL = 251,
    WONT = 252,
    DO = 253,
    DONT = 254,
    IAC = 255,
}

/** The lowest command there is (end of file); a lower byte after IAC is no command. */
const FIRST_COMMAND = 236

/** Real suboptions are a few bytes long. A longer one is text that only looked like one. */
const MAX_SUBOPTION_LENGTH = 1024

enum State {
    Text = 0,
    /** After an IAC. */
    Command = 1,
    /** After WILL, WONT, DO or DONT. */
    Option = 2,
    Suboption = 3,
    /** After an IAC inside a suboption. */
    SuboptionCommand = 4,
}

export interface TelnetHandlers {
    /** WILL, WONT, DO or DONT. */
    onOption: (command: number, option: number) => void
    onSuboption: (option: number, value: Buffer) => void
}

/**
 * Takes the telnet commands out of what the server sends, wherever they are
 * and also when one is spread over several packets.
 */
export class TelnetParser {
    private state = State.Text
    private verb = 0
    private suboption: number[] = []

    constructor (private handlers: TelnetHandlers) { }

    /** Handles the commands and returns the text around them. */
    parse (data: Buffer): Buffer {
        const text: Buffer[] = []
        let position = 0
        while (position < data.length) {
            if (this.state === State.Text) {
                const next = data.indexOf(TelnetCommands.IAC, position)
                const end = next === -1 ? data.length : next
                text.push(data.subarray(position, end))
                if (next !== -1) {
                    this.state = State.Command
                }
                position = end + 1
                continue
            }
            this.parseByte(data[position], text)
            position++
        }
        return Buffer.concat(text)
    }

    private parseByte (byte: number, text: Buffer[]): void {
        switch (this.state) {
            case State.Text: // parse() takes it in one piece
                break
            case State.Command:
                this.parseCommand(byte, text)
                break
            case State.Option:
                this.state = State.Text
                this.handlers.onOption(this.verb, byte)
                break
            case State.Suboption:
                if (byte === TelnetCommands.IAC) {
                    this.state = State.SuboptionCommand
                } else {
                    this.addToSuboption(byte, text)
                }
                break
            case State.SuboptionCommand:
                if (byte === TelnetCommands.IAC) {
                    this.state = State.Suboption
                    this.addToSuboption(byte, text)
                } else {
                    // The end, or another command because the end is missing
                    this.endSuboption()
                    this.parseCommand(byte, text)
                }
                break
        }
    }

    private parseCommand (byte: number, text: Buffer[]): void {
        this.state = State.Text
        if (byte === TelnetCommands.IAC) {
            // Two of them are one 0xff in the text
            text.push(Buffer.from([byte]))
        } else if (byte >= TelnetCommands.WILL) {
            this.verb = byte
            this.state = State.Option
        } else if (byte === TelnetCommands.SUBOPTION) {
            this.suboption = []
            this.state = State.Suboption
        } else if (byte < FIRST_COMMAND) {
            text.push(Buffer.from([TelnetCommands.IAC, byte]))
        }
        // The others (go ahead, end of record, no operation...) have no option and need no answer
    }

    private addToSuboption (byte: number, text: Buffer[]): void {
        this.suboption.push(byte)
        if (this.suboption.length > MAX_SUBOPTION_LENGTH) {
            text.push(Buffer.from([TelnetCommands.IAC, TelnetCommands.SUBOPTION, ...this.suboption]))
            this.suboption = []
            this.state = State.Text
        }
    }

    private endSuboption (): void {
        const [option, ...value] = this.suboption
        if (this.suboption.length) {
            this.handlers.onSuboption(option, Buffer.from(value))
        }
        this.suboption = []
    }
}

/** Data as it is sent: one 0xff would start a command, two of them are the byte itself. */
export function escapeCommands (data: Buffer): Buffer {
    return data.includes(TelnetCommands.IAC)
        ? Buffer.from(data.toString('latin1').replaceAll('\xff', '\xff\xff'), 'latin1')
        : data
}

/**
 * Where the telnet protocol starts in what a server sends first, or null when
 * it doesn't (a raw socket). `unsure`: it ends with an IAC, which says nothing
 * without the byte after it.
 */
export function findTelnetStart (data: Buffer): { start: number|null, isRaw: boolean, unsure: boolean } {
    let position = data.indexOf(TelnetCommands.IAC)
    while (position !== -1) {
        if (position === data.length - 1) {
            return { start: null, isRaw: false, unsure: true }
        }
        const next = data[position + 1]
        const isOption = next >= TelnetCommands.WILL && next <= TelnetCommands.DONT
        const isCommand = next >= TelnetCommands.SUBOPTION_END && next !== TelnetCommands.IAC
        // In the middle of the text only the commands that start a negotiation count
        if (isOption || position === 0 && isCommand) {
            return { start: position, isRaw: false, unsure: false }
        }
        if (next !== TelnetCommands.IAC) {
            return { start: null, isRaw: true, unsure: false }
        }
        position = data.indexOf(TelnetCommands.IAC, position + 2)
    }
    return { start: null, isRaw: false, unsure: false }
}
