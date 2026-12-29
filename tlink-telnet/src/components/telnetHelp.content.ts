import { HelpContent } from 'tlink-ssh'

/** In-app quick-reference for the Telnet tab. The full guide is app/assets/help.html. */
export const TELNET_HELP_CONTENT: HelpContent = {
    title: 'Telnet — quick reference',
    tagline: 'Short answers. The user guide has each of them step by step.',
    guide: 'telnet',
    sections: [
        {
            title: 'Connect + reconnect',
            icon: 'plug',
            items: [
                { label: 'Reconnect this session', howto: 'Toolbar → Reconnect', keywords: 'reconnect restart redo' },
                { label: 'Reconnect by itself after a drop', howto: 'Profile → General → When a session ends → Reconnect', detail: 'Tries again after 1 second, then less often, up to every 30 seconds.', keywords: 'auto reconnect retry drop' },
                { label: 'Sign in by itself', howto: 'Profile → Login scripts → New item → Expect (the prompt) and Send (what to type)', detail: 'One line for the user name, one for the password.', keywords: 'login script auto send password' },
                { label: 'Every character appears twice', howto: 'Profile → General → Input mode → Normal', detail: 'Local echo, the default, shows what you type; the device does so too.', keywords: 'echo double characters' },
                { label: 'Line endings', howto: 'Profile → General → Input newlines and Output newlines', detail: 'For example Force CRLF.', keywords: 'crlf line ending input output' },
            ],
        },
        {
            title: 'Network-vendor snippets',
            icon: 'bolt',
            items: [
                { label: 'Look up a show command', howto: 'Toolbar ⚡ icon → type a word, such as bgp → click a command', detail: 'With the keys: ↑ ↓ to move, Enter to pick, Esc to close.', keywords: 'snippet picker bolt search filter find' },
                { label: 'Which system it shows', howto: 'The one NexTerm detected, marked "(detected)"', detail: 'It knows JUNOS, IOS, IOS-XE, IOS-XR, NX-OS, EOS, SR OS, FortiOS, PAN-OS, RouterOS, macOS, FreeBSD, OpenBSD and Linux. Pick another one in the list next to the search box.', keywords: 'detect vendor platform override' },
                { label: 'The command isn\'t run', howto: 'It\'s typed at the prompt: check it, then press Enter', keywords: 'safety newline auto-run' },
            ],
        },
        {
            title: 'Telnet protocol details',
            icon: 'cog',
            items: [
                { label: 'Terminal type', howto: 'XTERM-256COLOR, when the server asks', keywords: 'terminal type xterm' },
                { label: 'Window size', howto: 'Sent on connect and whenever you resize the tab', keywords: 'resize window size' },
                { label: 'A device that isn\'t a Telnet server', howto: 'New profile → Raw socket connection', detail: 'A Telnet profile works with it too: the protocol starts only when the server uses it.', keywords: 'iac protocol raw tcp' },
            ],
        },
        {
            title: 'Keyboard shortcuts',
            icon: 'keyboard',
            items: [
                { label: 'Give an action a key', howto: 'Settings → Hotkeys → search for its name → Add...', detail: 'These have none until you add one: Restart current Telnet session, Open network-vendor snippet picker (Telnet), Open Telnet tab help.', keywords: 'hotkey rebind change shortcut restart help' },
            ],
        },
        {
            title: 'Limitations',
            icon: 'exclamation-triangle',
            items: [
                { label: 'No keep-alive', howto: 'A firewall may end a session that is idle for long', detail: 'Use SSH where the device has it.', keywords: 'keepalive idle disconnect' },
                { label: 'No encryption', howto: 'Anyone on the way sees passwords and commands', detail: 'Use it only on networks you trust.', keywords: 'encryption plaintext security' },
            ],
        },
    ],
}
