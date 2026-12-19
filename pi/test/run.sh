#!/usr/bin/env bash
# Builds the package and tries it in Raspberry Pi OS's parent, Debian bookworm. Needs Docker.
set -euo pipefail
cd "$(dirname "$0")/.."
./build.sh >/dev/null
docker run --rm -v "$PWD":/pi:ro debian:bookworm bash -euc '
apt-get -qq update >/dev/null; apt-get -qq install -y --no-install-recommends python3-aiohttp openssh-client shellcheck >/dev/null 2>&1
ok() { echo "ok   $1"; }; bad() { echo "FAIL $1"; exit 1; }
shellcheck -s sh /pi/files/tt-box-link /pi/files/tt-box-camera /pi/files/p{ostinst,rerm,ostrm} -e SC1090,SC1091 && ok "scripts are clean" || bad scripts

find / -xdev \( -path /proc -o -path /tmp -o -path /var \) -prune -o -print | sort > /tmp/before
dpkg --force-depends -i /pi/dist/tt-box.deb > /tmp/install 2>&1 || { cat /tmp/install; bad install; }
grep -q "ssh-ed25519 " /tmp/install && [ "$(stat -c %a /etc/tt-box/key)" = 600 ] && ok "installs and shows its key"
/usr/lib/tt-box/tt-box-link >/dev/null && bad "needs a server" || [ $? = 78 ] && ok "asks for a server first"

report() { python3 /pi/test/fake_pi.py "$1" "$2" & sleep 1; DAEMON=http://127.0.0.1:$1 REPORT=$3 /usr/lib/tt-box/tt-box-report >/dev/null; kill %%; wait %% 2>/dev/null || true; }
chip() { python3 -c "import json,sys; b=json.load(open(sys.argv[1]))[\"boards\"][0]; print(b[\"board\"], b[\"identity\"][\"usb_serial\"], b[\"identity\"][\"chip\"])" "$1"; }
report 9001 FPGAMux /tmp/a/verify.json; [ "$(chip /tmp/a/verify.json)" = "tt abc123 fpga" ] && ok "FPGA board is reported" || bad fpga
report 9002 ProjectMux /tmp/b/verify.json; [ "$(chip /tmp/b/verify.json)" = "tt abc123 chip" ] && ok "chip board is reported" || bad chip
report 9003 late /tmp/c/verify.json; [ "$(chip /tmp/c/verify.json)" = "tt abc123 fpga" ] && ok "starts a board that was interrupted" || bad late
mkdir /tmp/d; echo "{\"boards\":[{\"board\":\"tt\",\"identity\":{\"usb_serial\":\"abc123\",\"chip\":\"theirs\"}}]}" > /tmp/d/verify.json
report 9004 FPGAMux /tmp/d/verify.json; [ "$(chip /tmp/d/verify.json)" = "tt abc123 theirs" ] && ok "the report of another checker stays" || bad theirs

printf "#!/bin/sh\necho \"[1]: MJPG\"\n" > /usr/local/bin/v4l2-ctl; chmod +x /usr/local/bin/v4l2-ctl
mkdir -p /tmp/sys/v4l-subdev0 /tmp/none /tmp/id; echo "ov5647 10-0036" > /tmp/sys/v4l-subdev0/name; touch /tmp/id/usb-cam-video-index0
cam() { printf "NAME=me\nCAMERA=%s\n" "$1" > /tmp/conf; CONF=/tmp/conf OUT=/tmp/env V4L_SYSFS=$2 V4L_BYID=/tmp/id /usr/lib/tt-box/tt-box-camera && cat /tmp/env; }
cam auto /tmp/sys | grep -q "CAM_SRC=.libcamerasrc.$" && ok "auto takes the ribbon camera" || bad auto
cam auto /tmp/none | grep -q "usb-cam-video-index0 ! image/jpeg" && ok "auto falls back to USB" || bad fallback
cam usb /tmp/sys | grep -q "usb-cam-video-index0" && ok "USB can be forced" || bad usb
mkdir -p /tmp/dev /tmp/sys2/usb/if /tmp/sys2/hubport /tmp/sys2/video1; ln -s /tmp/sys2/usb/if /tmp/sys2/video1/device; ln -s ../hubport /tmp/sys2/usb/port; echo 0 > /tmp/sys2/hubport/disable
touch /tmp/dev/video1; ln -sf /tmp/dev/video1 /tmp/id/usb-cam-video-index0
# A webcam that answers only once its port has been off and on again.
printf "#!/bin/sh\n[ -e /tmp/revived ] || exit 1\necho MJPG\n" > /usr/local/bin/v4l2-ctl
(while :; do case $(cat /tmp/sys2/hubport/disable) in 1) touch /tmp/off;; 0) [ ! -e /tmp/off ] || { touch /tmp/revived; ln -sf /tmp/dev/video1 /tmp/id/usb-cam-video-index0; };; esac; sleep 0.3; done) &
cam usb /tmp/sys2 2>/tmp/said | grep -q jpegdec && grep -q "off and on" /tmp/said && ok "a stuck webcam is replugged" || bad replug
rm /tmp/off /tmp/revived /tmp/id/usb-cam-video-index0
cam usb /tmp/sys2 2>/dev/null | grep -q jpegdec && ok "a vanished webcam is replugged" || bad vanished
kill %%
printf "#!/bin/sh\necho x >> /tmp/busy; [ \$(wc -l < /tmp/busy) -gt 3 ] || { echo busy >&2; exit 1; }; echo MJPG\n" > /usr/local/bin/v4l2-ctl
cam usb /tmp/sys | grep -q "usb-cam-video-index0" && ok "waits for a busy webcam" || bad busy
echo UPSIDE_DOWN=yes > /tmp/turn; cam() { printf "NAME=me\nCAMERA=%s\n%s\n" "$1" "$(cat /tmp/turn)" > /tmp/conf; CONF=/tmp/conf OUT=/tmp/env V4L_SYSFS=$2 V4L_BYID=/tmp/id /usr/lib/tt-box/tt-box-camera && cat /tmp/env; }
[ "$(for c in usb ribbon; do cam $c /tmp/sys; done | grep -c video-direction=180)" = 2 ] && ok "either picture can be turned" || bad turn
: > /tmp/turn
rm /tmp/env; mv /tmp/id /tmp/id2; cam usb /tmp/sys >/dev/null 2>&1 || true; [ ! -e /tmp/env ] && ok "never switches camera by itself" || bad switch
mv /tmp/id2 /tmp/id; cam usb /tmp/sys >/dev/null
grep -q "RTMP_DEST=rtmp://127.0.0.1/pib/me" /tmp/env && ok "video goes through the connection" || bad dest

dpkg --force-depends -P tt-box >/dev/null 2>&1; rm -f /usr/local/bin/v4l2-ctl
find / -xdev \( -path /proc -o -path /tmp -o -path /var \) -prune -o -print | sort | diff /tmp/before - && ok "removing it leaves nothing" || bad leftovers
'
