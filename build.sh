#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT_DIR"

# ---------------------------------------------------------------------------
# Trap: ALWAYS restore native modules when this script exits, even on failure.
# Installer builds recompile native modules for the target arch (e.g. x86_64)
# which breaks the local dev environment on ARM Macs.
# ---------------------------------------------------------------------------
_restore_native_on_exit() {
    local exit_code=$?
    if [[ "${TLINK_SKIP_REBUILD_NATIVE:-0}" != "1" ]]; then
        echo ""
        if [[ $exit_code -ne 0 ]]; then
            echo "==> Build failed (exit $exit_code). Restoring native modules for local dev ..."
        else
            echo "==> Restoring native modules for local dev environment ..."
        fi
        bash "$ROOT_DIR/scripts/rebuild-native.sh" || echo "WARNING: Native module restore failed. Run: ./scripts/rebuild-native.sh"
    fi
}
trap _restore_native_on_exit EXIT

show_help() {
    cat <<'EOF'
Usage: ./build.sh [--help]

Environment options:
  TLINK_BUILD_TARGETS=mac,windows,linux   Comma-separated targets to build.
  TLINK_BUILD_MAC_ARCHES="arm64 x64"      macOS architectures to build.
  TLINK_BUILD_WINDOWS_ARCHES="x64 arm64"  Windows architectures to build.
  TLINK_BUILD_LINUX_ARCHES="x64 arm64"    Linux architectures to build.

  TLINK_BUILD_MAC_DMG_ONLY=1              Build only macOS DMG.
  TLINK_MAC_ARTIFACTS=dmg,zip             macOS artifacts list (overrides DMG-only).
  TLINK_BUILD_WINDOWS_INSTALLER_ONLY=1    Build only Windows installer (NSIS).
  TLINK_WINDOWS_ARTIFACTS=nsis,zip        Windows artifacts list.
  TLINK_BUILD_LINUX_INSTALLER_ONLY=1      Build only Linux installers (no tar.gz).
  TLINK_LINUX_ARTIFACTS=deb,rpm,pacman,appimage  Linux artifacts list.
  TLINK_CLEAN_DIST=1                      Clean per-platform dist folders before builds.

  TLINK_SKIP_INSTALL_DEPS=1              Skip scripts/install-deps.mjs (not recommended).
  TLINK_SKIP_REBUILD_NATIVE=1            Skip restoring native modules for local dev after build.
  TLINK_BUNDLE_OLLAMA=1                   Bundle Ollama into artifacts.
  TLINK_OLLAMA_DIR=/path/to/extras-ollama Directory with Ollama, laid out as scripts/fetch-ollama.mjs does.
  TLINK_OLLAMA_AUTO_DOWNLOAD=1            Fetch Ollama with scripts/fetch-ollama.mjs when missing (this computer's system only).

Examples:
  TLINK_BUILD_TARGETS=mac TLINK_BUILD_MAC_DMG_ONLY=1 ./build.sh
  TLINK_BUILD_TARGETS=windows TLINK_BUILD_WINDOWS_INSTALLER_ONLY=1 ./build.sh
  TLINK_BUILD_TARGETS=linux TLINK_BUILD_LINUX_INSTALLER_ONLY=1 ./build.sh
EOF
}

if [[ "${1:-}" == "--help" || "${1:-}" == "-h" ]]; then
    show_help
    exit 0
fi

OLLAMA_DIR="${TLINK_OLLAMA_DIR:-$ROOT_DIR/extras-ollama}"
OLLAMA_AUTO_DOWNLOAD="${TLINK_OLLAMA_AUTO_DOWNLOAD:-1}"
MAC_ARCHES="${TLINK_BUILD_MAC_ARCHES:-arm64 x64}"
WIN_ARCHES="${TLINK_BUILD_WINDOWS_ARCHES:-x64 arm64}"
LINUX_ARCHES="${TLINK_BUILD_LINUX_ARCHES:-x64 arm64}"
TLINK_BUILD_TARGETS="${TLINK_BUILD_TARGETS:-mac,windows,linux}"
TLINK_BUILD_MAC_DMG_ONLY="${TLINK_BUILD_MAC_DMG_ONLY:-0}"
TLINK_BUILD_WINDOWS_INSTALLER_ONLY="${TLINK_BUILD_WINDOWS_INSTALLER_ONLY:-0}"
TLINK_BUILD_LINUX_INSTALLER_ONLY="${TLINK_BUILD_LINUX_INSTALLER_ONLY:-0}"
TLINK_SKIP_INSTALL_DEPS="${TLINK_SKIP_INSTALL_DEPS:-0}"
TLINK_CLEAN_DIST="${TLINK_CLEAN_DIST:-1}"

normalize_arch() {
    local arch="$1"
    case "$arch" in
        arm64|aarch64) echo "arm64" ;;
        x64|x86_64|amd64) echo "x64" ;;
        *) echo "$arch" ;;
    esac
}

normalize_mac_arch() {
    local arch
    arch="$(normalize_arch "$1")"
    if [[ "$arch" == "x64" ]]; then
        echo "x86_64"
        return 0
    fi
    echo "$arch"
}

detect_arch() {
    local arch
    arch="$(node -p "process.env.ARCH || process.arch")"
    normalize_arch "$arch"
}

# The files scripts/fetch-ollama.mjs puts in place for one system: the server
# and llama-server, which it runs models with (without it every chat fails
# with HTTP 500 "error starting llama-server").
ollama_files_present() {
    case "$1" in
        mac) [[ -f "$OLLAMA_DIR/mac/ollama" && -f "$OLLAMA_DIR/mac/llama-server" ]] ;;
        windows) [[ -f "$OLLAMA_DIR/windows/ollama.exe" && -f "$OLLAMA_DIR/windows/lib/ollama/llama-server.exe" ]] ;;
        linux) [[ -f "$OLLAMA_DIR/linux/bin/ollama" && -f "$OLLAMA_DIR/linux/lib/ollama/llama-server" ]] ;;
        *) return 1 ;;
    esac
}

# Make sure the Ollama for <platform> <arch> is in $OLLAMA_DIR, fetching it
# with scripts/fetch-ollama.mjs (the pinned version CI bundles) when missing.
# fetch-ollama.mjs downloads for this computer only: any Mac on a Mac (one
# universal download), otherwise this system and architecture. Other builds
# go without Ollama rather than with another computer's.
ensure_ollama_binary() {
    local platform="$1"
    local arch host_platform host_arch wanted
    arch="$(normalize_arch "${2:-$(detect_arch)}")"
    host_platform="$(node -p 'process.platform')"
    host_arch="$(normalize_arch "$(node -p 'process.arch')")"
    case "$platform" in
        mac) wanted="darwin" ;;
        windows) wanted="win32" ;;
        linux) wanted="linux" ;;
        *) return 1 ;;
    esac
    if [[ "$wanted" != "$host_platform" || ( "$platform" != "mac" && "$arch" != "$host_arch" ) ]]; then
        echo "Ollama for $platform $arch is only fetched on such a computer (this one is $host_platform $host_arch)." >&2
        return 1
    fi
    if ollama_files_present "$platform"; then
        return 0
    fi
    if [[ "$OLLAMA_AUTO_DOWNLOAD" != "1" ]]; then
        echo "Ollama with llama-server isn't in $OLLAMA_DIR: run node scripts/fetch-ollama.mjs first." >&2
        return 1
    fi
    if [[ "$OLLAMA_DIR" != "$ROOT_DIR/extras-ollama" ]]; then
        echo "scripts/fetch-ollama.mjs fills extras-ollama/, not $OLLAMA_DIR: put Ollama there yourself or unset TLINK_OLLAMA_DIR." >&2
        return 1
    fi
    echo "Fetching Ollama for $platform $arch (scripts/fetch-ollama.mjs)..."
    ARCH="$arch" node "$ROOT_DIR/scripts/fetch-ollama.mjs" && ollama_files_present "$platform"
}

build_mac() {
    local bundle="$1"
    local arch
    arch="$(normalize_mac_arch "$2")"
    if [[ "$bundle" == "1" ]]; then
        if ensure_ollama_binary "mac" "$arch"; then
            echo "==> macOS build ($arch, with Ollama bundle)"
            if [[ "$TLINK_BUILD_MAC_DMG_ONLY" == "1" ]]; then
                TLINK_MAC_ARTIFACTS="dmg" ARCH="$arch" TLINK_BUNDLE_OLLAMA=1 node scripts/build-macos.mjs
            else
                ARCH="$arch" TLINK_BUNDLE_OLLAMA=1 node scripts/build-macos.mjs
            fi
        else
            echo "==> macOS build ($arch, with Ollama bundle) skipped - missing Ollama binary"
        fi
    else
        echo "==> macOS build ($arch, no Ollama bundle)"
        if [[ "$TLINK_BUILD_MAC_DMG_ONLY" == "1" ]]; then
            TLINK_MAC_ARTIFACTS="dmg" ARCH="$arch" TLINK_BUNDLE_OLLAMA=0 node scripts/build-macos.mjs
        else
            ARCH="$arch" TLINK_BUNDLE_OLLAMA=0 node scripts/build-macos.mjs
        fi
    fi
}

build_windows() {
    local bundle="$1"
    local arch
    arch="$(normalize_arch "$2")"
    if [[ "$bundle" == "1" ]]; then
        if ensure_ollama_binary "windows" "$arch"; then
            echo "==> Windows build ($arch, with Ollama bundle)"
            if [[ "$TLINK_BUILD_WINDOWS_INSTALLER_ONLY" == "1" ]]; then
                TLINK_WINDOWS_ARTIFACTS="nsis" ARCH="$arch" TLINK_BUNDLE_OLLAMA=1 node scripts/build-windows.mjs
            else
                ARCH="$arch" TLINK_BUNDLE_OLLAMA=1 node scripts/build-windows.mjs
            fi
        else
            echo "==> Windows build ($arch, with Ollama bundle) skipped - missing Ollama binary"
        fi
    else
        echo "==> Windows build ($arch, no Ollama bundle)"
        if [[ "$TLINK_BUILD_WINDOWS_INSTALLER_ONLY" == "1" ]]; then
            TLINK_WINDOWS_ARTIFACTS="nsis" ARCH="$arch" TLINK_BUNDLE_OLLAMA=0 node scripts/build-windows.mjs
        else
            ARCH="$arch" TLINK_BUNDLE_OLLAMA=0 node scripts/build-windows.mjs
        fi
    fi
}

build_linux() {
    local bundle="$1"
    local arch
    arch="$(normalize_arch "$2")"
    if [[ "$bundle" == "1" ]]; then
        if ensure_ollama_binary "linux" "$arch"; then
            echo "==> Linux build ($arch, with Ollama bundle)"
            if [[ "$TLINK_BUILD_LINUX_INSTALLER_ONLY" == "1" ]]; then
                TLINK_LINUX_ARTIFACTS="deb,rpm,pacman,appimage" ARCH="$arch" npm_config_arch="$arch" npm_config_target_arch="$arch" TLINK_BUNDLE_OLLAMA=1 node scripts/build-linux.mjs
            else
                ARCH="$arch" npm_config_arch="$arch" npm_config_target_arch="$arch" TLINK_BUNDLE_OLLAMA=1 node scripts/build-linux.mjs
            fi
        else
            echo "==> Linux build ($arch, with Ollama bundle) skipped - missing Ollama binary"
        fi
    else
        echo "==> Linux build ($arch, no Ollama bundle)"
        if [[ "$TLINK_BUILD_LINUX_INSTALLER_ONLY" == "1" ]]; then
            TLINK_LINUX_ARTIFACTS="deb,rpm,pacman,appimage" ARCH="$arch" npm_config_arch="$arch" npm_config_target_arch="$arch" TLINK_BUNDLE_OLLAMA=0 node scripts/build-linux.mjs
        else
            ARCH="$arch" npm_config_arch="$arch" npm_config_target_arch="$arch" TLINK_BUNDLE_OLLAMA=0 node scripts/build-linux.mjs
        fi
    fi
}

run_arches() {
    local label="$1"
    local arches="$2"
    local bundle="$3"
    local build_fn="$4"
    local arch
    for arch in $arches; do
        "$build_fn" "$bundle" "$arch"
    done
}

echo "==> Building app bundles"
if [[ "$TLINK_SKIP_INSTALL_DEPS" != "1" ]]; then
    echo "==> Installing dependencies"
    node scripts/install-deps.mjs
fi
npm run build

echo "==> Preparing builtin plugins"
node --input-type=module -e "import { ensureBuiltinPlugins } from './scripts/ensure-builtin-plugins.mjs'; ensureBuiltinPlugins();"

if [[ ",$TLINK_BUILD_TARGETS," == *",mac,"* ]]; then
    if [[ "$TLINK_CLEAN_DIST" == "1" ]]; then
        rm -rf "$ROOT_DIR/dist/mac"* "$ROOT_DIR/dist/mac-"* 2>/dev/null || true
    fi
    for arch in $MAC_ARCHES; do
        build_mac 0 "$arch"
        # Clean intermediate app bundle between passes to avoid symlink collisions
        rm -rf "$ROOT_DIR/dist/mac" "$ROOT_DIR/dist/mac-arm64" "$ROOT_DIR/dist/mac-universal" 2>/dev/null || true
        build_mac 1 "$arch"
    done
fi

if [[ ",$TLINK_BUILD_TARGETS," == *",windows,"* ]]; then
    if [[ "$TLINK_CLEAN_DIST" == "1" ]]; then
        rm -rf "$ROOT_DIR/dist/win"* "$ROOT_DIR/dist/win-"* 2>/dev/null || true
    fi
    for arch in $WIN_ARCHES; do
        build_windows 0 "$arch"
        # Clean intermediate app dir between passes to avoid symlink collisions
        rm -rf "$ROOT_DIR/dist/win-unpacked" "$ROOT_DIR/dist/win-arm64-unpacked" 2>/dev/null || true
        build_windows 1 "$arch"
    done
fi

if [[ ",$TLINK_BUILD_TARGETS," == *",linux,"* ]]; then
    for arch in $LINUX_ARCHES; do
        build_linux 0 "$arch"
        # Clean intermediate app dir between passes to avoid symlink collisions
        rm -rf "$ROOT_DIR/dist/linux-unpacked" "$ROOT_DIR/dist/linux-arm64-unpacked" 2>/dev/null || true
        build_linux 1 "$arch"
    done
fi

echo "Done."
