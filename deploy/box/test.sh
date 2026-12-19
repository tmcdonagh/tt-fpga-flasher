#!/usr/bin/env bash
# Tries the connection from a Pi and the video with stand-ins. Needs Docker.
set -euo pipefail
cd "$(dirname "$0")"
work=$(mktemp -d); export SECRETS=$work COMPOSE_PROJECT_NAME=box-test VIDEO_HOST=127.0.0.1 LINK_PORT=22622 VIDEO_PORT=18189
files=(-f compose.yaml)
dc() { docker compose "${files[@]}" "$@"; }
pi() { docker exec box-test-pi "$@"; }
finish() { docker rm -f box-test-pi >/dev/null 2>&1 || true; dc down -v >/dev/null 2>&1 || true; rm -rf "$work"; }
trap finish EXIT
ok() { echo "ok   $1"; }
bad() { echo "FAIL $1"; exit 1; }
inside() { docker run --rm --network box-test_box curlimages/curl:8.11.1 -s -m 5 "$@"; }

ssh-keygen -q -t ed25519 -N '' -f "$work/pi"; mv "$work/pi.pub" "$work/pi_keys"; chmod 644 "$work/pi_keys"
dc up -d --build --wait link video >/dev/null 2>&1 || { dc logs; bad 'start'; }

# A stand-in Pi: something on port 8765, and the same ssh command the real one uses.
docker run -d --name box-test-pi --network box-test_default alpine:3.22 sleep 3600 >/dev/null
pi apk add -q openssh-client busybox-extras ffmpeg
docker cp -q "$work/pi" box-test-pi:/key; pi sh -c 'chown root /key; chmod 600 /key; mkdir /www; echo hello-from-pi > /www/health; httpd -p 127.0.0.1:8765 -h /www'
ssh_opts=(-i /key -p 2222 -o StrictHostKeyChecking=accept-new -o BatchMode=yes -o ConnectTimeout=5 -o ServerAliveInterval=5 -o ServerAliveCountMax=2)
cat > "$work/loop" <<X
while :; do ssh -N ${ssh_opts[*]} -o ExitOnForwardFailure=yes -R 8765:127.0.0.1:8765 -L 127.0.0.1:1935:video:1935 box@link; sleep 3; done
X
docker cp -q "$work/loop" box-test-pi:/loop; docker exec -d box-test-pi sh /loop
commands_pass() { [ "$(inside http://link:8765/health)" = hello-from-pi ]; }
within() { local end=$((SECONDS + $1)); shift; until "$@" 2>/dev/null; do [ $SECONDS -lt $end ] || return 1; sleep 1; done; }

within 15 commands_pass && ok 'commands reach the Pi' || bad 'commands reach the Pi'

docker exec -d box-test-pi ffmpeg -re -f lavfi -i testsrc=s=320x180:r=10 -c:v libx264 -pix_fmt yuv420p -g 10 -f flv rtmp://127.0.0.1/pib/test
video_passes() { dc logs video 2>/dev/null | grep -q "is publishing to path 'pib/test'"; }
within 20 video_passes && ok 'video reaches the server' || { dc logs video; bad 'video reaches the server'; }

watch() { timeout 15 "$@" -v error -i "$url" -frames:v 1 -f null - >/dev/null 2>&1; }
url=rtmp://127.0.0.1/pib/test; watch docker exec box-test-pi ffmpeg && bad "a Pi's key can't watch" || ok "a Pi's key can't watch"
url=rtmp://video/pib/test; watch docker run --rm --network box-test_box --ip 10.213.87.10 --entrypoint ffmpeg linuxserver/ffmpeg:version-7.1-cli && ok 'the flasher can watch' || bad 'the flasher can watch'

out=$(pi ssh "${ssh_opts[@]}" box@link 'echo got-a-shell; id' 2>&1 || true); grep -q 'got-a-shell\|uid=' <<<"$out" && bad 'no shell' || ok 'no shell'
out=$(pi timeout 5 ssh -N -v "${ssh_opts[@]}" -o ExitOnForwardFailure=yes -R 9999:127.0.0.1:8765 box@link 2>&1 || true)
grep -q 'forwarding failed' <<<"$out" && ok 'no other port on the server' || bad 'no other port on the server'
pi sh -c "ssh -f -N ${ssh_opts[*]} -L 127.0.0.1:7000:video:8889 -L 127.0.0.1:7001:127.0.0.1:2222 box@link"
for p in 7000 7001; do out=$(pi sh -c "echo | timeout 4 nc 127.0.0.1 $p" 2>/dev/null || true); [ -z "$out" ] || bad 'no other address behind the server'; done; ok 'no other address behind the server'
ssh-keygen -q -t ed25519 -N '' -f "$work/stranger"; docker cp -q "$work/stranger" box-test-pi:/stranger; pi sh -c 'chown root /stranger; chmod 600 /stranger'
out=$(pi ssh -N -i /stranger -p 2222 -o IdentitiesOnly=yes -o BatchMode=yes -o StrictHostKeyChecking=accept-new box@link 2>&1 || true); grep -q 'Permission denied' <<<"$out" && ok 'a strange key is refused' || bad 'a strange key is refused'
docker run --rm --network box-test_default curlimages/curl:8.11.1 -s -m 4 http://video:8889/ >/dev/null 2>&1 && bad 'video setup is not public' || ok 'video setup is not public'

docker network disconnect box-test_default box-test-pi; sleep 14; commands_pass 2>/dev/null && bad 'notices a lost Pi'
docker network connect box-test_default box-test-pi; start=$SECONDS
within 15 commands_pass && ok "back $((SECONDS - start)) s after the network returns" || bad 'recovers within 15 s'
