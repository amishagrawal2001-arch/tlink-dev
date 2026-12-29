import { HelpContent } from './helpModal.component'

/**
 * Curated quick-reference content for the SSH tab's help dialog.
 *
 * The full guide is app/assets/help.html (the button at the bottom opens
 * it); this is searchable and organized for "how do I do X". Keep entries
 * short: each answers one question, with the names the app shows.
 */
export const SSH_HELP_CONTENT: HelpContent = {
    title: 'SSH — quick reference',
    tagline: 'Short answers. The user guide has each of them step by step.',
    guide: 'ssh',
    sections: [
        {
            title: 'Connect + reconnect',
            icon: 'plug',
            items: [
                { label: 'Reconnect this session', howto: 'Toolbar ↻ icon', keywords: 'reconnect restart redo' },
                { label: 'Reconnect by itself after a drop', howto: 'Profile → General → When a session ends → Reconnect', detail: 'Tries again after 1 second, then less often, up to every 30 seconds. It waits for a key after 5 sessions in a row that ended within 10 seconds of the login, and stops when the server refuses the login.', keywords: 'auto reconnect retry drop' },
                { label: 'Check the sign-in without opening a tab', howto: 'Profile → General → Test Connection → Test', detail: 'Says what was tried when it fails.', keywords: 'test connection check login' },
                { label: 'Save the password', howto: 'Profile → General → Password → Set password → Save', detail: 'It\'s stored encrypted.', keywords: 'password save login' },
                { label: 'Connect through a jump host', howto: 'Profile → General → Connection → Jump host → pick another SSH profile', keywords: 'jump bastion proxy' },
                { label: 'One login for several tabs', howto: 'Profile → Advanced → Reuse session for multiple tabs', detail: 'New tabs of this profile use the open connection, without signing in again.', keywords: 'multiplex reuse' },
                { label: 'Hide the login banner', howto: 'Profile → Advanced → Skip MoTD/banner', keywords: 'banner motd message of the day' },
            ],
        },
        {
            title: 'Status + health',
            icon: 'heartbeat',
            items: [
                { label: 'What the status dot means', howto: 'Green = connected · Yellow = nothing printed for a while · Red = disconnected', detail: 'Yellow comes after three keep-alive intervals without output, 15 seconds by default, so an idle session turns yellow too.', keywords: 'status dot color health stale' },
                { label: 'Notice a dead connection sooner or later', howto: 'Profile → Advanced → Keep Alive Interval (Milliseconds) and Max Keep Alive Count', detail: 'By default every 5000 ms, and the connection counts as lost after 10 without an answer. 0 turns it off.', keywords: 'keepalive timeout tuning' },
                { label: 'Session time and traffic', howto: 'The clock and the arrows in the toolbar', detail: 'Received / sent.', keywords: 'duration bandwidth bytes' },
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
            title: 'Files (SFTP)',
            icon: 'folder',
            items: [
                { label: 'Open the files of the device', howto: 'Toolbar SFTP icon (folder marked SFTP)', detail: 'Works on switches without a file server too: NexTerm then uses the device\'s shell.', keywords: 'sftp file browser scp' },
                { label: 'Get a file', howto: 'Click the file → choose where to save it', keywords: 'sftp download get' },
                { label: 'Send files', howto: 'Drag files or folders onto the panel, or Upload files / Upload folder', keywords: 'sftp upload drag drop send' },
                { label: 'New folder, delete, download a folder', howto: 'Right-click any entry', detail: 'Also Edit locally and Copy full path.', keywords: 'sftp delete create directory edit' },
                { label: 'Go to a path', howto: 'Path button at the top of the panel → type it → Enter', keywords: 'sftp cd path navigate' },
                { label: 'When the connection drops', howto: 'The copy waits, and goes on where it stopped', detail: 'If it stops for good, it stays in the list with Retry.', keywords: 'sftp resume retry interrupted' },
                { label: 'Close the files, keep the session', howto: '× at the top right of the panel', keywords: 'sftp close' },
            ],
        },
        {
            title: 'Port forwarding',
            icon: 'plug',
            items: [
                { label: 'Reach a port behind the server', howto: 'Toolbar plug icon (Ports) → Local → 127.0.0.1 : port here → target : port → Forward port', detail: 'Then use 127.0.0.1 and that port on this computer.', keywords: 'local port forward tunnel' },
                { label: 'Let the server reach a port here', howto: 'Ports → Remote', keywords: 'remote reverse forward' },
                { label: 'SOCKS proxy through the server', howto: 'Ports → Dynamic', keywords: 'socks dynamic proxy' },
                { label: 'Forward with every connection', howto: 'Profile → Ports', keywords: 'permanent forward profile' },
            ],
        },
        {
            title: 'Session log',
            icon: 'file-alt',
            items: [
                { label: 'Keep a log', howto: 'Toolbar page icon (Session log file) → Enable session logging → OK', detail: 'Or on the profile: General → Session logging.', keywords: 'log session record' },
                { label: 'Open this session\'s log', howto: 'Toolbar page icon again', keywords: 'log file open' },
                { label: 'See all logs', howto: 'Toolbar folder icon (Session log directory)', keywords: 'log directory open' },
            ],
        },
        {
            title: 'AI Chat',
            icon: 'comments',
            items: [
                { label: 'Explain the output', howto: 'Select it → Cmd+Shift+X (Ctrl+Shift+X)', detail: 'Without a selection it explains the last command.', keywords: 'ai assistant analyze ask explain error' },
                { label: 'Suggest a command', howto: 'Cmd+Shift+G (Ctrl+Shift+G)', keywords: 'ai suggest command generate' },
                { label: 'Ask about this device', howto: 'AI Chat in the left dock → type your question', detail: 'Last cmd, Output and Selection under the message box attach what this terminal shows.', keywords: 'ai chat ask question output' },
            ],
        },
        {
            title: 'Keyboard shortcuts',
            icon: 'keyboard',
            items: [
                { label: 'Give an action a key', howto: 'Settings → Hotkeys → search for its name → Add...', detail: 'These have none until you add one: Restart current SSH session, Open network-vendor snippet picker, Open SSH tab help, and on Windows Launch WinSCP for current SSH session.', keywords: 'hotkey rebind change shortcut winscp restart help' },
            ],
        },
    ],
}
