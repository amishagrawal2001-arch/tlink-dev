# How NexTerm Bundles Ollama and How to Update It

The "-ollama" installers carry an Ollama server so AI Chat works on a computer
with nothing else installed. The lean installers leave Ollama to the user.

## What goes in

`scripts/fetch-ollama.mjs` downloads one pinned Ollama release
(`DEFAULT_VERSION` in that script) and keeps, in the archive's own layout:

| System  | Folder in `extras-ollama/`                                  |
|---------|-------------------------------------------------------------|
| macOS   | `mac/ollama`, `mac/llama-server` and its libraries (universal) |
| Linux   | `linux/bin/ollama`, `linux/lib/ollama/llama-server` and libraries |
| Windows | `windows/ollama.exe`, `windows/lib/ollama/llama-server.exe` and libraries |

Ollama runs models with `llama-server`, a separate program it looks for next to
itself; without it every chat fails with HTTP 500 "error starting
llama-server". The GPU backends (CUDA, ROCm, Vulkan, MLX) are left out: they
are most of the download. The bundled server runs models on the CPU (and Metal
on a Mac).

`extras-ollama/` is gitignored. `scripts/bundle-ollama.mjs` adds it to the
package as `resources/ollama` when `TLINK_BUNDLE_OLLAMA=1` and a binary is
there; electron-builder joins that one entry onto `electron-builder.yml`'s
`extraResources`.

## Builds

CI (`.github/workflows/build.yml`) runs `node scripts/fetch-ollama.mjs` on each
build machine, builds once with `TLINK_BUNDLE_OLLAMA=1` (the "-ollama"
installers), then once without (the lean ones).

Locally, `build.sh` does the same through `ensure_ollama_binary`: it calls
`fetch-ollama.mjs` when the files above are missing. That script downloads for
the computer it runs on only: any Mac build on a Mac (one universal download),
otherwise this system and architecture. Other builds are made without Ollama.

```bash
# macOS installer with Ollama
TLINK_BUILD_TARGETS=mac TLINK_BUILD_MAC_DMG_ONLY=1 ./build.sh

# Or by hand
node scripts/fetch-ollama.mjs
TLINK_BUNDLE_OLLAMA=1 node scripts/build-macos.mjs
```

| Variable | Default | Meaning |
|----------|---------|---------|
| `TLINK_BUNDLE_OLLAMA` | unset | `1`: bundle Ollama (build scripts) |
| `TLINK_OLLAMA_DIR` | `extras-ollama` | Where the bundle is taken from (same layout) |
| `TLINK_OLLAMA_AUTO_DOWNLOAD` | `1` | `build.sh`: fetch with `fetch-ollama.mjs` when missing |
| `OLLAMA_VERSION` | `DEFAULT_VERSION` | `fetch-ollama.mjs`: another release (or `--version v0.x.y`) |

## Updating the bundled version

1. Change `DEFAULT_VERSION` in `scripts/fetch-ollama.mjs` (check the release
   notes: the archive layout and model support can change).
2. `node scripts/fetch-ollama.mjs` and build; check a chat works with the
   bundled server (quit any other Ollama first, so the bundled one starts).
3. Open a pull request; CI fetches the new version on every build machine.

To try a version without changing the script:
`node scripts/fetch-ollama.mjs --version v0.x.y`.

## At run time (app/lib/ollama.ts)

- When an "-ollama" build starts, if nothing answers on 127.0.0.1:11434, it
  starts an installed Ollama (Ollama app, Homebrew, the Linux install script) in
  preference, else the bundled one.
- Models are kept where the user's own Ollama keeps them (`OLLAMA_MODELS`,
  else `~/.ollama/models`; `TLINK_OLLAMA_MODEL_DIR` overrides), so both use
  the same downloads.
- The default model (`qwen2.5-coder:3b`, `TLINK_OLLAMA_MODEL`) is pulled if
  missing (`TLINK_OLLAMA_AUTO_PULL=0` turns that off).
- The Ollama the app started stops when the app quits.

## Related files

- `scripts/fetch-ollama.mjs`: download and layout
- `scripts/bundle-ollama.mjs`: adds the bundle to the package
- `scripts/build-{macos,windows,linux}.mjs`, `build.sh`: builds
- `app/lib/ollama.ts`: starts and stops the server
