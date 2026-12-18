New-muse for Linux (x64) - EXPERIMENTAL (Holiday Edition)
=========================================================
AI agent bridge - works with Muse. Open source (MIT). Research, non-commercial. Not affiliated with Meta.

This build runs the same app as Windows. What was tested on Linux: starting on a virtual screen, the agent API
(REST + MCP), the `new-muse` command line, Muse employees (profiles, backups, tasks, change of account) against a
stand-in for Muse. Signing in to the real Muse on Linux has not been tested by us yet.

START
  ./new-muse                 open the app
  ./install.sh               put New-muse in the application menu and `new-muse` (the command line) in ~/.local/bin
  ./new-muse --help          every option of the launcher

ON A SERVER (no screen)
  xvfb-run -a ./new-muse     start on a virtual screen (package: xvfb)
  Signing in to Muse needs a real screen: a desktop session, or VNC to the virtual screen
  (for example x11vnc). After that the app can keep running without anyone watching.
  Stop it with:  ./new-muse --quit   (from a terminal on the same screen)  or  kill <pid>  - it closes its store first.

WHAT IT NEEDS
  A 64-bit Linux with glibc (Ubuntu 22.04+, Debian 12+, Fedora 39+ and the like) and the libraries any Chromium
  app needs: GTK 3, NSS, ALSA, libgbm, libxss. If it does not start, the missing library is named on the terminal.

THE SANDBOX
  Chromium's sandbox needs either user namespaces for ordinary programs or its setuid helper. Ubuntu 24.04+
  and most containers restrict the first. If ./new-muse says so, run once:  ./install.sh --sandbox   (asks for
  your password). The helper only starts from a folder whose path has no space in it: keep New-muse in a plain
  path such as ~/New-muse.
  Running as root is refused by Chromium; use a normal user. `--no-sandbox` works but web pages then run unconfined.

SECRETS (proxy passwords, tunnel token, signing keys)
  With a desktop key store (GNOME Keyring, KWallet) they are encrypted for your account. Without one - a bare
  server, a virtual screen - they are kept NOT encrypted in ~/.config/New-muse/vault.json, readable only by
  your account. The app says which of the two applies in Settings > Security.
  Secrets saved with a key store cannot be opened in a session without it. If you run the same data both ways,
  start with  --password-store=basic  everywhere, so nothing depends on the key store.

THE COMMAND LINE
  bin/new-muse --help        status, employees, assign, wait, task, files, swap, ... (the app runs it itself:
                             Node.js is not needed). Its key: bin/new-muse login

START WITH THE SESSION
  Settings > General > "Open New-muse when I sign in" writes ~/.config/autostart/new-muse.desktop.
  Closing the window keeps the app running in the tray. Desktops without a tray (plain GNOME) show no icon:
  start ./new-muse again to bring the window back.

UPDATE
  Download the new archive, extract it next to this one, run its ./install.sh, delete the old folder.
  Your data is outside the folder and stays. The app tells you when a newer version is out; it does not install
  it by itself on Linux.

REMOVE
  ./uninstall.sh             removes the menu entry, the command and the autostart entry of this copy; data is kept.

DATA
  ~/.config/New-muse         store, vault, logs, employees, browser profiles of your Muse accounts
  ~/Pictures/New-muse        the media library (you can change it in Settings)

CHECK THE DOWNLOAD
  sha256sum -c New-muse-<version>-linux-x64.tar.gz.sha256

https://golsaysea.github.io/new-muse
