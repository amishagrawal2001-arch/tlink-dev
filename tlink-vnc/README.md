# tlink-vnc

VNC in NexTerm, both ways:

- **Viewer**: another computer's screen in a tab, directly or through a saved SSH profile. The picture is drawn by [noVNC](https://github.com/novnc/noVNC) (MPL-2.0, unchanged).
- **Server**: shares this computer's screen from Settings → Screen sharing.

How people use it is in the user guide (`app/assets/help.html`, "VNC and Screen Sharing").

## Folders

| Folder | What it does |
|---|---|
| `src/client` | The connection as bytes (`byteLink`), as the WebSocket noVNC expects (`linkChannel`), and noVNC itself (`vncClient`) |
| `src/server` | The RFB protocol for one viewer (`viewer`), its picture formats (`encoders`, `pixels`), login (`vncAuth`), screen capture, keyboard and pointer, and the server that ties them together (`screenServer`) |
| `src/services` | Direct or SSH connections, saved passwords, and sharing as the settings page uses it |
| `src/components` | The tab, the profile form, the settings page, the question before someone may watch |

## The server's rules

- It never starts by itself, and it stops with the window.
- It listens on `127.0.0.1` unless "Let other computers connect directly" is on.
- A password is always needed. VNC uses only its first 8 characters, so they are limited to 6 to 8, and an address waits longer after each wrong one from the fourth on.
- By default the user is asked about each viewer, and viewers can only look.
- The screen is captured only while someone watches. A red sign with **Stop** shows as long as it's shared.
- Only VNC password login is offered: no TLS. For encryption, connect through SSH.

## Keyboard and pointer

[robotjs](https://github.com/octalmage/robotjs) (MIT) presses the keys. It comes with ready-made parts for every system, so `scripts/build-native.mjs` doesn't build it. macOS needs the Screen Recording and Accessibility permissions; on Linux it works with X11, not with Wayland.

## Tests

```bash
yarn --cwd tlink-vnc run test
```

They talk to the server with a small viewer of their own (`tests/testViewer.ts`), without a screen, keyboard or pointer.
