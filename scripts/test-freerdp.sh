#!/bin/bash
# Tries a Remote Desktop program made by build-freerdp.sh on this Mac.
#   scripts/test-freerdp.sh <folder>
# The folder also has FreeRDP's sample server and winpr-hash next to it
# (a build with FREERDP_TEST_SERVER=ON).
set -uo pipefail
D=$1; W=$(mktemp -d); failed=0
check () { if [ "$2" = yes ]; then echo "ok    $1"; else echo "FAIL  $1"; failed=1; fi; }
has () { case $1 in *"$2"*) echo yes;; *) echo no;; esac; }

about=$("$D/sdl-freerdp" /buildconfig 2>&1); help=$("$D/sdl-freerdp" /help 2>&1)
echo "$(uname -m), macOS $(sw_vers -productVersion): $(echo "$about" | head -1)"
check "starts" "$(has "$about" 'This is FreeRDP version')"
check "H.264 is built in" "$(has "$about" 'WITH_GFX_H264=ON')"
check "reads its arguments, and so the password, from its input" "$(has "$help" /args-from)"
# Signing in to Windows (NLA) needs MD4, which OpenSSL only has in its "legacy" part.
check "MD4 for signing in to Windows" "$(has "$("$D/winpr-hash" -u user -p password 2>&1)" 8846f7eaee8fb117ad06bdd830b7586c)"

openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj /CN=localhost -keyout "$W/key.pem" -out "$W/cert.pem" 2> /dev/null
# The picture the server draws: without one it hangs up.
python3 -c 'import struct, sys
n = 64
sys.stdout.buffer.write(struct.pack("<2sIHHI", b"BM", 54 + 4 * n * n, 0, 0, 54) + struct.pack("<IiiHHIIiiII", 40, n, n, 1, 32, 0, 4 * n * n, 2835, 2835, 0, 0) + bytes([200, 120, 40, 255]) * (n * n))' > "$W/test_icon.bmp"
(cd "$W" && exec "$D/sfreerdp-server" --port=13389 --cert="$W/cert.pem" --key="$W/key.pem") > "$W/server.log" 2>&1 & server=$!
sleep 3
printf '%s\n' /v:127.0.0.1:13389 /u:user /p:password /cert:ignore /sec:tls /size:1024x768 /log-filters:com.freerdp.core.rdp:DEBUG | "$D/sdl-freerdp" /args-from:stdin > "$W/client.log" 2>&1 & client=$!
connected=no
for _ in $(seq 1 40); do
    grep -c -e '--> CONNECTION_STATE_ACTIVE' "$W/client.log" > /dev/null && { connected=yes; break; }
    sleep .5
done
check "connects and shows a desktop" "$connected"
sleep 3; kill -0 $client 2> /dev/null && still=yes || still=no
check "is still connected three seconds later" "$still"
if [ $failed = 1 ]; then echo "--- client"; tail -40 "$W/client.log"; echo "--- server"; tail -20 "$W/server.log"; fi
kill $client $server 2> /dev/null; rm -r "$W"
exit $failed
