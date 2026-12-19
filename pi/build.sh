#!/usr/bin/env bash
# Makes pi/dist/tt-box.deb. Needs dpkg-deb. Example: pi/build.sh 1.0
set -euo pipefail
cd "$(dirname "$0")"
root=$(mktemp -d); trap 'rm -rf "$root"' EXIT; chmod 755 "$root"
put() { install -D -m "$1" "files/$2" "$root/$3"; }
put 755 tt-box-link usr/lib/tt-box/tt-box-link
put 755 tt-box-camera usr/lib/tt-box/tt-box-camera
put 755 tt-box-report usr/lib/tt-box/tt-box-report
put 644 tt-box-link.service usr/lib/systemd/system/tt-box-link.service
put 644 tt-box-report.service usr/lib/systemd/system/tt-box-report.service
put 644 fpgas-cam.conf usr/lib/systemd/system/fpgas-cam.service.d/tt-box.conf
put 644 fpgas-tt.conf usr/lib/systemd/system/fpgas-tt.service.d/tt-box.conf
put 644 61-tt-box.rules usr/lib/udev/rules.d/61-tt-box.rules
put 644 tt-box.conf etc/tt-box.conf
for s in postinst prerm postrm; do put 755 $s DEBIAN/$s; done
echo /etc/tt-box.conf > "$root/DEBIAN/conffiles"
cat > "$root/DEBIAN/control" <<X
Package: tt-box
Version: ${1:-0.1}
Architecture: all
Maintainer: tt-fpga-flasher
Section: misc
Priority: optional
Depends: fpgas-online-tt, fpgas-online-cam, openssh-client, python3-aiohttp, v4l-utils, jq, gstreamer1.0-plugins-bad, gstreamer1.0-plugins-ugly, gstreamer1.0-libcamera, gstreamer1.0-x
Description: Connects a Tiny Tapeout FPGA board on a Pi to a box server
X
mkdir -p dist; dpkg-deb --root-owner-group -b "$root" dist/tt-box.deb >/dev/null; echo pi/dist/tt-box.deb
