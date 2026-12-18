#!/bin/sh
# Runs a command inside the root folder ubuntu-rootfs.sh built (UBUNTU_ROOTFS, default /tmp/ub/rootfs): a mount
# namespace of its own, the machine's /proc, /dev and /sys, and the E2E work folder at the same path so both sides
# see the same files. The network and the processes stay the machine's, so a test outside can reach the app's ports
# and signal it. UB_USER=uid:gid runs the command as that user instead of root.
#
#   sh e2e/in-rootfs.sh <command> [arguments]
R=${UBUNTU_ROOTFS:-/tmp/ub/rootfs}
SHARE=${E2E_SHARE:-/tmp/e2e-linux}
[ -d "$R/usr" ] || { echo "in-rootfs: $R is not a root folder - run e2e/ubuntu-rootfs.sh first" >&2; exit 96; }
exec unshare -m sh -c '
  R=$1; SHARE=$2; shift 2
  mount --rbind /proc "$R/proc" && mount --rbind /dev "$R/dev" && mount --rbind /sys "$R/sys" || exit 97
  if [ -d "$SHARE" ]; then mkdir -p "$R$SHARE" && mount --rbind "$SHARE" "$R$SHARE" || exit 97; fi
  exec env -u LD_LIBRARY_PATH -u NIX_LD_LIBRARY_PATH -u NIX_LD -u LD_PRELOAD -u NODE_OPTIONS \
    PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin \
    chroot ${UB_USER:+--userspec=$UB_USER} "$R" "$@"
' sh "$R" "$SHARE" "$@"
