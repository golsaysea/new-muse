#!/bin/sh
# New-muse for Linux - registers this copy for the current user. Nothing is copied: the folder you extracted is the
# installation, so keep it where it is (move it and run this again).
#
#   ./install.sh             New-muse in the application menu, and the `new-muse` command in ~/.local/bin
#   ./install.sh --sandbox   also make Chromium's sandbox helper usable (asks for your password through sudo)
#
# Your data lives outside this folder (~/.config/New-muse) and is never touched here.
set -eu

dir_of() {
  case $1 in
    /*/*) printf '%s\n' "${1%/*}" ;;
    /*) printf '/\n' ;;
    */*) printf '%s\n' "${1%/*}" ;;
    *) printf '.\n' ;;
  esac
}
here=$(CDPATH= cd -- "$(dir_of "$0")" && pwd -P)
say() { printf '%s\n' "$@"; }
fail() { first=$1; shift; printf 'install.sh: %s\n' "$first" >&2; [ $# -eq 0 ] || printf '%s\n' "$@" >&2; exit 1; }

# One argument of a desktop entry's Exec key (Desktop Entry Specification): quoted when it has anything but plain
# characters, with " ` $ \ escaped, then the entry's own string rule (a backslash is written twice) and %% for %.
exec_arg() {
  case $1 in
    *[!A-Za-z0-9_+,./:@=-]*)
      printf '"%s"' "$(printf '%s' "$1" | sed -e 's/[\\"`$]/\\&/g' -e 's/\\/\\\\/g' -e 's/%/%%/g')"
      ;;
    *) printf '%s' "$1" ;;
  esac
}
entry_string() { printf '%s' "$1" | sed -e 's/\\/\\\\/g'; }

sandbox=0
for a in "$@"; do
  case $a in
    --sandbox) sandbox=1 ;;
    --help | -h)
      sed -n '2,8p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *) fail "unknown option: $a (try --help)" ;;
  esac
done

[ -x "$here/new-muse" ] && [ -x "$here/new-muse-app" ] || fail "this is not a complete New-muse folder: $here"
case $here in
  *"
"*) fail "the folder's path has a line break in it; move New-muse to a plainer path" ;;
esac
[ -n "${HOME-}" ] || fail "HOME is not set"
if [ "$sandbox" = 1 ]; then
  # Chromium starts the helper by its path, split at every space: it would run "/home/me/My" for "/home/me/My Apps/…".
  case $here in
    *" "*) fail "Chromium cannot start its sandbox helper from a folder whose path has a space in it:" \
      "  $here" \
      "  Move the New-muse folder to a path without spaces (for example ~/New-muse), then run its ./install.sh --sandbox" ;;
  esac
fi

# ---- application menu
apps=${XDG_DATA_HOME:-$HOME/.local/share}/applications
mkdir -p "$apps"
entry=$apps/new-muse.desktop
tmp=$entry.tmp.$$
{
  say "[Desktop Entry]" "Type=Application" "Name=New-muse" "GenericName=AI agent bridge"
  say "Comment=Holiday Edition - AI agent bridge for Muse"
  say "Exec=$(exec_arg "$here/new-muse")"
  say "Icon=$(entry_string "$here/resources/icon.png")"
  say "Terminal=false" "Categories=Graphics;Utility;" "StartupWMClass=new-muse" "StartupNotify=true"
} >"$tmp"
mv -f "$tmp" "$entry"
if command -v update-desktop-database >/dev/null 2>&1; then update-desktop-database "$apps" >/dev/null 2>&1 || true; fi
say "Application menu: $entry"

# ---- the command line on PATH
bin=$HOME/.local/bin
link=$bin/new-muse
mkdir -p "$bin"
if [ -e "$link" ] && [ ! -L "$link" ]; then
  say "Command line: $link is a file of yours, left as it is. The command of this copy is $here/bin/new-muse"
else
  ln -sfn "$here/bin/new-muse" "$link"
  say "Command line: $link -> $here/bin/new-muse"
  case ":${PATH-}:" in
    *":$bin:"*) ;;
    *) say "  $bin is not on your PATH yet: add  export PATH=\"\$HOME/.local/bin:\$PATH\"  to your shell profile." ;;
  esac
fi

# ---- Chromium's sandbox helper (only when asked: it needs root once)
if [ "$sandbox" = 1 ]; then
  helper=$here/chrome-sandbox
  [ -f "$helper" ] || fail "$helper is missing - extract the whole archive again"
  if [ -u "$helper" ] && [ "$(stat -c %u "$helper")" = 0 ]; then
    say "Sandbox helper: already set up."
  else
    if [ "$(id -u)" = 0 ]; then
      chown root:root "$helper" && chmod 4755 "$helper"
    else
      command -v sudo >/dev/null 2>&1 || fail "sudo is not installed; as root run: chown root:root \"$helper\" && chmod 4755 \"$helper\""
      say "Sandbox helper: asking for your password to run chown root:root and chmod 4755 on $helper"
      sudo chown root:root "$helper" && sudo chmod 4755 "$helper"
    fi
    say "Sandbox helper: set up."
  fi
fi

say "" "Start New-muse from the application menu, or run: $here/new-muse"
