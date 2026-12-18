#!/bin/sh
# Builds an Ubuntu 24.04 root folder for linux_package_e2e.py: the official ubuntu-base archive (checksum verified)
# plus exactly the packages README.txt names — nothing else, so a library the app needs and the read-me forgot shows
# up as a failure. No Node.js and no Python inside: the `new-muse` command has to run on the app's own program.
#
#   sh e2e/ubuntu-rootfs.sh [folder]        default /tmp/ub/rootfs; needs root (mount namespace + chroot) and network
#   RUN_IN="sh e2e/in-rootfs.sh" python3 e2e/linux_package_e2e.py
set -eu
ROOTFS=${1:-/tmp/ub/rootfs}
RELEASE=24.04
FILE=ubuntu-base-24.04.5-base-amd64.tar.gz
BASE=https://cdimage.ubuntu.com/ubuntu-base/releases/$RELEASE/release
# What README.txt / HUONG-DAN.txt tell a person to install (Ubuntu 24.04 names). xauth comes with xvfb on a normal
# install (a recommended package); --no-install-recommends below leaves it out, so it is named here.
PACKAGES="xvfb xauth libgtk-3-0t64 libnss3 libasound2t64 libgbm1 libxss1"
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P)
work=$(dirname -- "$ROOTFS")
mkdir -p "$work"
curl -fsSL -o "$work/$FILE" "$BASE/$FILE"
( cd "$work" && curl -fsSL "$BASE/SHA256SUMS" | grep " \*\{0,1\}$FILE\$" | sha256sum -c - )
rm -rf "$ROOTFS" && mkdir -p "$ROOTFS" && tar -xzf "$work/$FILE" -C "$ROOTFS"
cp -L /etc/resolv.conf "$ROOTFS/etc/resolv.conf"
export UBUNTU_ROOTFS="$ROOTFS" DEBIAN_FRONTEND=noninteractive
sh "$here/in-rootfs.sh" apt-get update -q
# shellcheck disable=SC2086
sh "$here/in-rootfs.sh" apt-get install -y -q --no-install-recommends $PACKAGES
# An ordinary user, for the run that keeps Chromium's sandbox on (APP_UID=1000 UB_USER=1000:1000).
sh "$here/in-rootfs.sh" useradd -m -u 1000 -s /bin/bash tester
sh "$here/in-rootfs.sh" sh -c '. /etc/os-release; echo "ready: $PRETTY_NAME"; dpkg-query -W -f="\${Package} \${Version}\n" xvfb libgtk-3-0t64 libnss3 libasound2t64 libgbm1 libxss1'
