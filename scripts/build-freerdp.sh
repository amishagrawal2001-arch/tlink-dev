#!/bin/bash
# Builds the Remote Desktop program that comes with the Mac app: FreeRDP's SDL
# client, from source, for one processor and for every macOS NexTerm runs on.
#
#   scripts/build-freerdp.sh [arm64|x86_64] [output folder]
#
# Default: the processor in $ARCH, into extras/freerdp/mac (not in git; the
# release build runs this, see .github/actions/freerdp). Both processors build
# on an Apple-chip Mac. Needs cmake, ninja, pkg-config and, for x86_64, nasm.
#
# It used to be a copy of Homebrew's: for Apple chips only, for macOS 15 or
# later only, and with x264 and x265, which are under the GPL. This one has
# neither: H.264 is decoded by FFmpeg's own decoder (LGPL, its own library).
#
# To move to other versions: take address and checksum from
# `brew info --json=v2 <name>` and run the "Remote Desktop program" workflow.
set -euo pipefail

ARCH=${1:-${ARCH:-$(uname -m)}}
case $ARCH in x64) ARCH=x86_64;; aarch64) ARCH=arm64;; arm64|x86_64) ;; *) echo "Unknown processor $ARCH" >&2; exit 1;; esac
ROOT=$(cd "$(dirname "$0")/.." && pwd)
OUT=${2:-$ROOT/extras/freerdp/mac}
WORK=${FREERDP_WORK:-$ROOT/build/freerdp-$ARCH}
P=$WORK/prefix
JOBS=$(sysctl -n hw.ncpu)
export MACOSX_DEPLOYMENT_TARGET=13.0
# Only what is built here: nothing of Homebrew's may get in.
export PKG_CONFIG_LIBDIR=$P/lib/pkgconfig PKG_CONFIG_PATH=
FLAGS="-arch $ARCH -mmacosx-version-min=$MACOSX_DEPLOYMENT_TARGET -O2"
mkdir -p "$WORK/src" "$P"

# fetch <name> <checksum> <address>: unpacked into src/<name>
fetch () {
    local file=$WORK/src/$1.archive
    [ -d "$WORK/src/$1" ] && return
    curl -fsSL --retry 5 --retry-all-errors -o "$file" "$3"
    echo "$2  $file" | shasum -a 256 -c - > /dev/null || { echo "$1: the download isn't the file we pinned" >&2; exit 1; }
    mkdir "$WORK/src/$1" && tar xf "$file" -C "$WORK/src/$1" --strip-components 1
}
fetch openssl   809c73022dfbda5dc7c6c6908cb838d59cbbace61c02f4e6b5cbf0b3c456ca03 https://github.com/openssl/openssl/releases/download/openssl-3.5.10/openssl-3.5.10.tar.gz
fetch libusb    fea36f34f9156400209595e300840767ab1a385ede1dc7ee893015aea9c6dbaf https://github.com/libusb/libusb/releases/download/v1.0.30/libusb-1.0.30.tar.bz2
fetch ffmpeg    1a4d394ae63d190a526cd052eb4415c156b5c5e2df37efab41a7de0b8fde2433 https://ffmpeg.org/releases/ffmpeg-9.1.tar.xz
fetch freetype  93cd47eb719c325107f2d3cf087d06299e944c3b48a40b55537302304dea1dd5 https://downloads.sourceforge.net/project/freetype/freetype2/2.15.0/freetype-2.15.0.tar.xz
fetch sdl       60311d7eb782ba4db8dcf29c01c25e04071973a464a31dd96016dcdbe3ec9427 https://github.com/libsdl-org/SDL/releases/download/release-3.4.22/SDL3-3.4.22.tar.gz
fetch sdl_ttf   63547d58d0185c833213885b635a2c0548201cc8f301e6587c0be1a67e1e045d https://github.com/libsdl-org/SDL_ttf/releases/download/release-3.2.2/SDL3_ttf-3.2.2.tar.gz
fetch uriparser 5daa0757f9866af8535398e7a49278faa6af1ff81695c9280c3a5a424bb328c6 https://github.com/uriparser/uriparser/releases/download/uriparser-1.0.3/uriparser-1.0.3.tar.bz2
fetch cjson     7fa616e3046edfa7a28a32d5f9eacfd23f92900fe1f8ccd988c1662f30454562 https://github.com/DaveGamble/cJSON/archive/refs/tags/v1.7.19.tar.gz
fetch freerdp   ac5139949c079ffb1ad8ff3dd25df0746f15bd41efd072dbbd66eb0e229e9e77 https://github.com/FreeRDP/FreeRDP/archive/refs/tags/3.35.1.tar.gz

# step <name> <command…>: once, with its output only when it fails
step () {
    local name=$1; shift
    [ -f "$WORK/$name.done" ] && return
    echo "$(date +%T) $name"
    # In a shell of its own: tested with "if", its commands would go on after a failed one.
    set +e
    ( set -e; "$@" ) > "$WORK/$name.log" 2>&1
    local result=$?
    set -e
    if [ $result != 0 ]; then
        tail -40 "$WORK/$name.log" >&2
        echo "--- $name failed; its errors:" >&2
        grep -E -A3 'error:|Error |FAILED|Undefined symbols' "$WORK/$name.log" | head -40 >&2 || true
        exit 1
    fi
    touch "$WORK/$name.done"
}

with_cmake () {
    local name=$1; shift
    cmake -S "$WORK/src/$name" -B "$WORK/$name" -G Ninja \
        -DCMAKE_BUILD_TYPE=Release -DCMAKE_OSX_ARCHITECTURES="$ARCH" -DCMAKE_OSX_DEPLOYMENT_TARGET="$MACOSX_DEPLOYMENT_TARGET" \
        -DCMAKE_SYSTEM_NAME=Darwin -DCMAKE_SYSTEM_PROCESSOR="$ARCH" \
        -DCMAKE_INSTALL_PREFIX="$P" -DCMAKE_INSTALL_LIBDIR=lib -DCMAKE_PREFIX_PATH="$P" \
        -DCMAKE_IGNORE_PREFIX_PATH="/opt/homebrew;/usr/local" -DCMAKE_FIND_FRAMEWORK=LAST \
        -DCMAKE_POLICY_VERSION_MINIMUM=3.5 -DBUILD_SHARED_LIBS=OFF "$@"
    cmake --build "$WORK/$name" -j "$JOBS" -- -k 0 # all errors at once
    cmake --install "$WORK/$name"
}

build_openssl () { # with the "legacy" part inside: signing in to Windows (NLA) needs its MD4
    cd "$WORK/src/openssl"
    ./Configure "darwin64-$ARCH-cc" no-shared no-module no-tests no-apps no-docs --prefix="$P" --libdir=lib --openssldir=/private/etc/ssl "-mmacosx-version-min=$MACOSX_DEPLOYMENT_TARGET"
    make -j "$JOBS" && make install_dev
}

build_libusb () { # LGPL: a library of its own
    cd "$WORK/src/libusb"
    ./configure --host="${ARCH/arm64/aarch64}-apple-darwin" --prefix="$P" --disable-static CFLAGS="$FLAGS" LDFLAGS="$FLAGS"
    make -j "$JOBS" && make install
}

build_ffmpeg () { # LGPL: libraries of their own, without anything under the GPL
    cd "$WORK/src/ffmpeg"
    ./configure --prefix="$P" --arch="$ARCH" --target-os=darwin --enable-cross-compile --cc=clang \
        --extra-cflags="$FLAGS" --extra-ldflags="$FLAGS" --install-name-dir=@executable_path/lib \
        --enable-shared --disable-static --disable-programs --disable-doc --disable-network --disable-autodetect \
        --disable-avdevice --disable-avfilter --disable-avformat --enable-videotoolbox --enable-audiotoolbox \
        --disable-encoders --enable-encoder=aac,pcm_s16le,pcm_alaw,pcm_mulaw,adpcm_ms,adpcm_ima_wav
    make -j "$JOBS" && make install
}

build_freerdp () {
    # NexTerm waits for a line of its log to know that the desktop is there.
    # Into a pipe, the lines would only come once a few thousand characters are together.
    local log=$WORK/src/freerdp/winpr/libwinpr/utils/wlog/ConsoleAppender.c
    grep -q fflush "$log" || perl -0pi -e 's/(\(void\)fprintf\(fp, "%s%s\\n", prefix, cmessage->TextString\);)/{\n\t\t$1\n\t\t(void)fflush(fp);\n\t}/ or die "log line not found"' "$log"
    with_cmake freerdp \
        -DWITH_CLIENT_SDL=ON -DWITH_CLIENT_SDL3=ON -DWITH_CLIENT_SDL2=OFF -DWITH_CLIENT_SDL_VERSIONED=OFF -DWITH_SDL_LINK_SHARED=OFF \
        -DWITH_CLIENT_MAC=OFF -DWITH_X11=OFF -DWITH_SERVER="${FREERDP_TEST_SERVER:-OFF}" -DWITH_SAMPLE="${FREERDP_TEST_SERVER:-OFF}" -DWITH_SHADOW=OFF -DWITH_PROXY=OFF \
        -DWITH_FFMPEG=ON -DWITH_VIDEO_FFMPEG=ON -DWITH_DSP_FFMPEG=ON -DWITH_SWSCALE=ON -DWITH_GFX_H264=ON \
        -DWITH_AAD=ON -DWITH_WEBVIEW=OFF -DWITH_CJSON_REQUIRED=ON -DWITH_URIPARSER=ON -DWITH_CUPS=ON -DWITH_PCSC=ON \
        -DWITH_KRB5=OFF -DWITH_FUSE=OFF -DWITH_OPUS=OFF -DCHANNEL_RDPECAM=OFF \
        -DWITH_MANPAGES=OFF -DWITH_CCACHE=OFF -DWITH_CLANG_FORMAT=OFF -DWITH_VERBOSE_WINPR_ASSERT=OFF -DBUILD_TESTING=OFF -DWITH_WINPR_TOOLS=ON
}

step openssl   build_openssl
step libusb    build_libusb
step ffmpeg    build_ffmpeg
# HVF: a part of macOS that 13 doesn't have.
step freetype  with_cmake freetype -DFT_DISABLE_HVF=ON -DFT_DISABLE_HARFBUZZ=ON -DFT_DISABLE_BROTLI=ON -DFT_DISABLE_BZIP2=ON -DFT_DISABLE_PNG=ON
step sdl       with_cmake sdl -DSDL_SHARED=OFF -DSDL_STATIC=ON -DSDL_TESTS=OFF -DSDL_EXAMPLES=OFF
step sdl_ttf   with_cmake sdl_ttf -DSDLTTF_VENDORED=OFF -DSDLTTF_HARFBUZZ=OFF -DSDLTTF_PLUTOSVG=OFF -DSDLTTF_SAMPLES=OFF
step uriparser with_cmake uriparser -DURIPARSER_BUILD_TESTS=OFF -DURIPARSER_BUILD_DOCS=OFF -DURIPARSER_BUILD_TOOLS=OFF
step cjson     with_cmake cjson -DENABLE_CJSON_TEST=OFF -DENABLE_CJSON_UTILS=OFF
step freerdp   build_freerdp

# Put together: the program, the libraries it doesn't have inside, the license texts.
rm -rf "$OUT" && mkdir -p "$OUT/lib" "$OUT/licenses"
cp "$P/bin/sdl-freerdp" "$OUT/"
copy_libraries () { # of this file, and of those libraries again
    local lib name
    otool -L "$1" | awk 'NR > 1 { print $1 }' | { grep -v -E '^(/usr/lib/|/System/)' || true; } | while read -r lib; do
        name=$(basename "$lib")
        if [ ! -f "$OUT/lib/$name" ]; then
            cp -L "$P/lib/$name" "$OUT/lib/$name" && chmod u+w "$OUT/lib/$name"
            install_name_tool -id "@executable_path/lib/$name" "$OUT/lib/$name" 2> /dev/null
            copy_libraries "$OUT/lib/$name"
        fi
        [ "$lib" = "@executable_path/lib/$name" ] || install_name_tool -change "$lib" "@executable_path/lib/$name" "$1" 2> /dev/null
    done
}
copy_libraries "$OUT/sdl-freerdp"
strip -x "$OUT/sdl-freerdp" "$OUT"/lib/*.dylib 2> /dev/null
for f in "$OUT"/lib/*.dylib "$OUT/sdl-freerdp"; do codesign --force --sign - "$f" 2> /dev/null; done
license () { cp "$WORK/src/$1/$2" "$OUT/licenses/$1.txt"; }
license freerdp LICENSE; license openssl LICENSE.txt; license ffmpeg COPYING.LGPLv2.1; license libusb COPYING
license freetype docs/FTL.TXT; license sdl LICENSE.txt; license sdl_ttf LICENSE.txt; license uriparser COPYING.BSD-3-Clause; license cjson LICENSE

# What went wrong with the old one must not come back.
problems=0; problem () { echo "$1" >&2; problems=1; }
for f in "$OUT/sdl-freerdp" "$OUT"/lib/*.dylib; do
    name=$(basename "$f")
    [ "$(lipo -archs "$f")" = "$ARCH" ] || problem "$name is for $(lipo -archs "$f")"
    needs=$(otool -l "$f" | awk '/minos/ && !found { print $2; found = 1 }')
    [ "$(printf '%s\n' "$needs" "$MACOSX_DEPLOYMENT_TARGET" | sort -V | tail -1)" = "$MACOSX_DEPLOYMENT_TARGET" ] || problem "$name needs macOS $needs"
    outside=$(otool -L "$f" | awk 'NR > 1 && $1 !~ /^(\/usr\/lib\/|\/System\/|@executable_path\/lib\/)/ { print $1 }')
    [ -z "$outside" ] || problem "$name loads $outside from outside the app"
    gpl=$(strings -a "$f" | LC_ALL=C awk '/--enable-(gpl|nonfree)/ { n++ } END { print n + 0 }')
    [ "$gpl" = 0 ] || problem "$name has parts under the GPL"
done
[ $problems = 0 ] || exit 1
echo "$ARCH: $(du -sh "$OUT" | cut -f1) in $OUT"; ls "$OUT/lib"
