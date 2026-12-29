import { HelpContent } from 'tlink-ssh'

/** In-app quick-reference for the Serial tab. The full guide is app/assets/help.html. */
export const SERIAL_HELP_CONTENT: HelpContent = {
    title: 'Serial — quick reference',
    tagline: 'Short answers. The user guide has each of them step by step.',
    guide: 'serial',
    sections: [
        {
            title: 'Connect + baud rate',
            icon: 'plug',
            items: [
                { label: 'Reconnect (open the port again)', howto: 'Toolbar → Reconnect', detail: 'Shown while disconnected.', keywords: 'reconnect restart redo' },
                { label: 'Change the baud rate now', howto: 'Toolbar → Change baud rate → pick from the list', detail: 'The session stays open.', keywords: 'baud rate change live' },
                { label: 'Usual console rates', howto: 'Cisco, Juniper, Arista, HPE Aruba: 9600 · MikroTik: 115200', keywords: 'baud cisco juniper console' },
                { label: 'Unreadable characters', howto: 'Wrong baud rate', detail: 'Try 9600, then 115200, then 19200, 38400 and 57600.', keywords: 'garbled baud rate wrong' },
                { label: 'Nothing appears', howto: 'Press Enter: the device prints its prompt', detail: 'Still nothing: check the cable, and turn flow control off (below).', keywords: 'empty blank no output' },
            ],
        },
        {
            title: 'Network-vendor snippets',
            icon: 'bolt',
            items: [
                { label: 'Look up a show command', howto: 'Toolbar ⚡ icon → type a word, such as bgp → click a command', detail: 'With the keys: ↑ ↓ to move, Enter to pick, Esc to close.', keywords: 'snippet picker bolt search filter find' },
                { label: 'Which system it shows', howto: 'The one NexTerm detected, marked "(detected)"', detail: 'It knows JUNOS, IOS, IOS-XE, IOS-XR, NX-OS, EOS, SR OS, FortiOS, PAN-OS, RouterOS, macOS, FreeBSD, OpenBSD and Linux. Pick another one if it saw only the boot loader.', keywords: 'detect vendor platform override' },
                { label: 'The command isn\'t run', howto: 'It\'s typed at the prompt: check it, then press Enter', keywords: 'safety newline auto-run' },
            ],
        },
        {
            title: 'Finding the port',
            icon: 'search',
            items: [
                { label: 'Which ports there are', howto: 'Profile → General → Device: the suggestions are the ports found', detail: 'They\'re also listed under Built-in Connections on the right.', keywords: 'port discover list usb' },
                { label: 'Linux: permission denied', howto: 'sudo usermod -aG dialout $USER', detail: 'Then log out and in again.', keywords: 'linux dialout permission' },
                { label: 'The adapter isn\'t listed', howto: 'Install its driver if your system needs one, plug it in again, and open the profile again', keywords: 'macos windows driver chipset' },
                { label: 'Windows: the port\'s number', howto: 'Device Manager → Ports (COM & LPT): COM3, COM7…', keywords: 'windows com port' },
            ],
        },
        {
            title: 'Tuning',
            icon: 'sliders-h',
            items: [
                { label: 'Pasted commands lose characters', howto: 'Profile → Advanced → Slow feed', detail: 'Sends one byte at a time.', keywords: 'slow send feed paste drop' },
                { label: 'Hardware flow control', howto: 'Profile → Advanced → RTS / CTS', detail: 'Off unless the device needs it.', keywords: 'rts cts hardware flow' },
                { label: 'Software flow control', howto: 'Profile → Advanced → XON and XOFF', keywords: 'xon xoff software flow' },
                { label: 'Sign in by itself', howto: 'Profile → Login scripts → New item → Expect and Send', keywords: 'login script auto send password' },
            ],
        },
        {
            title: 'Keyboard shortcuts',
            icon: 'keyboard',
            items: [
                { label: 'Give an action a key', howto: 'Settings → Hotkeys → search for its name → Add...', detail: 'These have none until you add one: Restart current serial session, Open network-vendor snippet picker (Serial), Open Serial tab help.', keywords: 'hotkey rebind change shortcut restart help' },
            ],
        },
    ],
}
