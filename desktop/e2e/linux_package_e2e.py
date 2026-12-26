"""
Build 4.0 Linux release E2E (AC-LNX-01, AC-LNX-02, AC-LNX-03 "E"): the archive `npm run package:linux` made, extracted
to a folder with a space in its name and run as a user would — nothing from the repository's node_modules.

  archive    the name, the .sha256 file (`sha256sum -c`), one top folder, root-owned entries, file modes, bin/new-muse link
  launcher   plain words instead of a Chromium crash: no screen, root without --no-sandbox; --help and --version
  install    install.sh / uninstall.sh under a scratch HOME: the menu entry and ~/.local/bin/new-muse, both gone after
  real mode  ./new-muse on a virtual screen with a scratch HOME (no test switch): the window, GET /v1/health 200, a
             data folder for this user alone, the vault file 0600 and unencrypted on a machine without a key store,
             Cài đặt › Bảo mật says so, Giới thiệu says "Linux thử nghiệm", start-with-the-session writes and removes
             the XDG autostart entry, `./new-muse --quit` ends the running copy
  staff      the same archive in test mode (`NEW_MUSE_TEST=1`, fake Muse gateway and file system — no network to Meta):
             an employee is created over REST, then the `new-muse` command line — run by the app's own program, with a
             PATH that has no Node.js — backs it up, reads a file byte for byte, gives it a task and waits for the
             answer, moves it to another account, gives it a task there, and exports the ZIP

Run from desktop/:  npm run package:linux && python3 e2e/linux_package_e2e.py
On Ubuntu itself (AC-LNX-01 names Ubuntu): `sh e2e/ubuntu-rootfs.sh` builds an Ubuntu 24.04 root folder holding only
the packages README.txt names, then RUN_IN="sh e2e/in-rootfs.sh" runs the launcher, the scripts, the app and the
`new-muse` command inside it while this script looks at the files and the window from outside. APP_UID=1000 with
UB_USER=1000:1000 runs them as an ordinary user, so Chromium's sandbox stays on (root has to pass --no-sandbox).
Needs xvfb-run (inside the root folder when RUN_IN is set) and Python Playwright. Work files go to $WORK (default /tmp/e2e-linux/run), screenshots and run.json
to $OUT (default $WORK/img). PHASES=archive,launcher,install,real,staff picks parts. Exit code 1 when a check fails.
"""
import asyncio
import hashlib
import json
import os
import re
import shutil
import socket
import stat
import subprocess
import sys
import tarfile
import time
import urllib.error
import urllib.request
from pathlib import Path

from playwright.async_api import async_playwright

ROOT = Path(__file__).resolve().parent.parent
VERSION = json.loads((ROOT / "package.json").read_text())["version"]
NAME = f"New-muse-{VERSION}-linux-x64"
ARCHIVE = Path(os.environ.get("ARCHIVE", str(ROOT / "release" / f"{NAME}.tar.gz")))
WORK = Path(os.environ.get("WORK", "/tmp/e2e-linux/run"))
OUT = Path(os.environ.get("OUT", str(WORK / "img")))
CDP = int(os.environ.get("PORT", "9351"))
PHASES = [p for p in os.environ.get("PHASES", "archive,launcher,install,real,staff").split(",") if p]
# A space in the path: every script, the desktop entries and the autostart entry have to quote it.
APP_SPACED = WORK / "opt dir" / NAME
# No space: where the launcher phase moves the copy on a system whose sandbox needs Chromium's setuid helper,
# because Chromium cannot start that helper from a path with a space in it.
APP_PLAIN = WORK / "opt" / NAME
APP = APP_PLAIN if APP_PLAIN.is_dir() and not APP_SPACED.is_dir() else APP_SPACED
# Where the archive lands first, as a download would: checked and extracted from here.
DL = WORK / "download"
# A command that runs its arguments in another userland (e2e/in-rootfs.sh), and the user the app runs as there.
RUN_IN = os.environ.get("RUN_IN", "").split()
APP_UID = int(os.environ.get("APP_UID", os.getuid()))
results = []


def exec_of(path):
    """One argument of a desktop entry's Exec key, as install.sh and the app write it: quoted unless it is plain."""
    p = str(path)
    return p if re.fullmatch(r"[A-Za-z0-9_+,./:@=-]+", p) else '"' + p + '"'


def wrap(cmd):
    return [*RUN_IN, *[str(c) for c in cmd]]


def own(path):
    """Hands a folder this script made to the user the app runs as."""
    if APP_UID != os.getuid():
        subprocess.run(["chown", "-R", f"{APP_UID}:{APP_UID}", str(path)], check=True)

IDENTITY = "---\nname: Biên kịch\n---\n# Biên kịch\n\nTôi viết **kịch bản ngắn** cho video 30 giây.\n"
FILES = [
    {"path": "IDENTITY.md", "text": IDENTITY},
    {"path": "SOUL.md", "text": "# Soul\n\nThẳng thắn, ấm áp.\n"},
    {"path": "MEMORY.md", "text": "# Memory\n\n- Khách thích mở đầu bằng câu hỏi.\n"},
    {"path": "workspace/custom-skills/viet-kich-ban/SKILL.md", "text": "---\nname: viet-kich-ban\ndescription: Viết kịch bản 30 giây\n---\n# Viết kịch bản\n"},
    {"path": "memory/2026-12-01.md", "text": "Ghi chú ngày 1/12.\n"},
]
REPLY_A = "Ba mở đầu: (1) Bạn có biết… (2) Thử tưởng tượng… (3) Dừng lại 3 giây."
REPLY_B = "Bản tóm tắt 5 gạch đầu dòng, làm trên tài khoản mới."


def check(name, ok, note=""):
    results.append({"check": name, "ok": bool(ok), "note": str(note)[:600]})
    print(("PASS " if ok else "FAIL ") + name + (f" — {str(note)[:600]}" if note and not ok else ""), flush=True)
    return bool(ok)


def free_port():
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    p = s.getsockname()[1]
    s.close()
    return p


def base_env(home):
    """What a session of this user holds, without the repository's own switches."""
    env = {k: v for k, v in os.environ.items() if not k.startswith(("NEW_MUSE_", "ELECTRON_", "XDG_"))}
    if env.get("NIX_LD_LIBRARY_PATH"):  # nix build machines keep Chromium's shared libraries here
        env["LD_LIBRARY_PATH"] = env["NIX_LD_LIBRARY_PATH"] + ":" + env.get("LD_LIBRARY_PATH", "")
    home.mkdir(parents=True, exist_ok=True)
    own(home)
    env.update(HOME=str(home), XDG_CONFIG_HOME=str(home / ".config"), XDG_DATA_HOME=str(home / ".local" / "share"), ELECTRON_DISABLE_SECURITY_WARNINGS="1")
    return env


def no_node_path():
    """A PATH with the shell's everyday tools and no Node.js: what a machine without Node has."""
    if RUN_IN:  # the other userland has its own PATH; what matters is that no Node.js is installed there
        rc, out, _ = run(["sh", "-c", "command -v node || command -v nodejs"])
        assert rc != 0, f"this userland has Node.js ({out.strip()}): the no-Node check would prove nothing"
        return "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
    d = WORK / "path-without-node"
    d.mkdir(parents=True, exist_ok=True)
    for tool in ["sh", "readlink", "cat", "id", "stat", "sed", "mkdir", "ln", "mv", "rm", "env", "grep", "tr", "head", "sha256sum", "tar", "uname", "sleep"]:
        src = shutil.which(tool)
        if src and not (d / tool).exists():
            os.symlink(src, d / tool)
    assert shutil.which("node", path=str(d)) is None and shutil.which("nodejs", path=str(d)) is None
    return str(d)


def run(cmd, env=None, cwd=None, timeout=120, stdin=None):
    cmd = [str(c) for c in cmd]
    if RUN_IN and cwd:  # the other userland starts at its own root
        cmd, cwd = ["sh", "-c", 'cd "$1" && shift && exec "$@"', "sh", str(cwd), *cmd], None
    r = subprocess.run(wrap(cmd), env=env, cwd=cwd, capture_output=True, timeout=timeout, input=stdin)
    return r.returncode, r.stdout.decode("utf-8", "replace"), r.stderr.decode("utf-8", "replace")


def mode(p):
    return stat.S_IMODE(os.lstat(p).st_mode)


# ------------------------------------------------------------------------------------------------ archive
def phase_archive():
    global APP
    APP = APP_SPACED
    shutil.rmtree(APP_PLAIN.parent, ignore_errors=True)
    sha_file = Path(str(ARCHIVE) + ".sha256")
    if not check("LNX-01 archive: release/" + ARCHIVE.name + " and its .sha256 exist", ARCHIVE.is_file() and sha_file.is_file(), "run npm run package:linux first"):
        return False
    shutil.rmtree(DL, ignore_errors=True)
    DL.mkdir(parents=True)
    shutil.copy2(ARCHIVE, DL / ARCHIVE.name)
    shutil.copy2(sha_file, DL / sha_file.name)
    own(DL)
    digest = hashlib.sha256(ARCHIVE.read_bytes()).hexdigest()
    check("LNX-01 archive: the .sha256 file is `<digest>  <file name>` of this archive", sha_file.read_text() == f"{digest}  {ARCHIVE.name}\n", sha_file.read_text()[:120])
    rc, out, err = run(["sha256sum", "-c", sha_file.name], cwd=str(DL))
    check("LNX-01 archive: sha256sum -c accepts it", rc == 0 and "OK" in out, out + err)
    with tarfile.open(ARCHIVE) as t:
        members = t.getmembers()
    tops = {m.name.split("/")[0] for m in members}
    check("LNX-01 archive: one top folder named like the archive", tops == {NAME}, sorted(tops)[:5])
    check("LNX-01 archive: entries belong to root (not the build machine's user)", all(m.uid == 0 and m.gid == 0 for m in members), [m.name for m in members if m.uid or m.gid][:3])
    link = next((m for m in members if m.name == f"{NAME}/bin/new-muse"), None)
    check("LNX-01 archive: bin/new-muse is a link to ../resources/cli/new-muse", bool(link and link.issym() and link.linkname == "../resources/cli/new-muse"), link and link.linkname)
    check("LNX-01 archive: no path leaves the top folder", all(not m.name.startswith("/") and ".." not in m.name.split("/") for m in members))
    shutil.rmtree(APP.parent, ignore_errors=True)
    APP.parent.mkdir(parents=True)
    own(APP.parent)
    rc, out, err = run(["tar", "-xzf", str(DL / ARCHIVE.name), "-C", str(APP.parent)])
    check("LNX-01 archive: tar -xzf extracts it", rc == 0 and APP.is_dir(), err)
    need_exec = ["new-muse", "new-muse-app", "install.sh", "uninstall.sh", "chrome-sandbox", "resources/cli/new-muse"]
    bad = [f for f in need_exec if not (APP / f).is_file() or not mode(APP / f) & 0o100]
    check("LNX-01 archive: launcher, app, scripts and the command line are executable", not bad, bad)
    docs = [f for f in ["README.txt", "HUONG-DAN.txt", "resources/app.asar", "resources/icon.png", "resources/cli/new-muse.mjs"] if not (APP / f).is_file()]
    check("LNX-01 archive: README.txt, HUONG-DAN.txt, app.asar, icon and new-muse.mjs are inside", not docs, docs)
    readme = ((APP / "README.txt").read_text() + (APP / "HUONG-DAN.txt").read_text()).lower()
    check("LNX-03 archive: both read-me files say the Linux build is experimental, sign-in needs a screen, and what happens without a key store",
          "experimental" in readme and "thử nghiệm" in readme and "vnc" in readme and ("key store" in readme or "keyring" in readme) and "kho khoá" in readme)
    return True


# ------------------------------------------------------------------------------------------------ launcher
def phase_launcher():
    global APP
    env = base_env(WORK / "home-launcher")
    env["PATH"] = no_node_path()
    bare = {k: v for k, v in env.items() if k not in ("DISPLAY", "WAYLAND_DISPLAY")}
    rc, out, err = run([str(APP / "new-muse")], env=bare)
    check("LNX-01 launcher: without a screen it ends with exit 1 and names xvfb-run and VNC", rc == 1 and "xvfb-run" in err and "VNC" in err, f"rc={rc} {err[:300]}")
    if APP_UID == 0:
        rc, out, err = run([str(APP / "new-muse")], env=dict(bare, DISPLAY=":987"))
        check("LNX-01 launcher: as root without --no-sandbox it ends with exit 1 and says why", rc == 1 and "root" in err and "--no-sandbox" in err, f"rc={rc} {err[:300]}")
    else:
        # An ordinary user. Where the system refuses user namespaces (Ubuntu 24.04+, most containers) and the helper
        # is not set up, Chromium would abort with a trap: the launcher has to say what to do instead.
        helper = APP / "chrome-sandbox"
        st = os.lstat(helper)
        setuid = st.st_uid == 0 and bool(st.st_mode & 0o4000)
        userns = run(["unshare", "-Ur", "true"], env=bare)[0] == 0
        screen = dict(bare, DISPLAY=":987")
        if userns:
            check("LNX-01 launcher: this system lets an ordinary user use the sandbox through user namespaces", True)
        elif APP == APP_SPACED and not setuid:
            # The copy sits in a folder with a space: Chromium splits the helper's path there, so fixing the helper
            # in place would not help. Every message has to say “move it first”.
            rc, out, err = run([str(APP / "new-muse")], env=screen)
            check("LNX-01 launcher: user namespaces refused, helper not set up, path with a space → exit 1, plain words: move to a path without spaces, then install.sh --sandbox, or --no-sandbox (no Chromium crash)",
                  rc == 1 and "without spaces" in err and "install.sh --sandbox" in err and "--no-sandbox" in err and "Trace" not in err, f"rc={rc} {err[:500]}")
            rc, out, err = run([str(APP / "install.sh"), "--sandbox"], env=env)
            check("LNX-01 install.sh --sandbox: from a path with a space it ends with exit 1, says to move the folder, and registers nothing",
                  rc == 1 and "without spaces" in err and not (Path(env["HOME"]) / ".local").exists(), f"rc={rc} {err[:400]}")
            os.chown(helper, 0, 0)
            os.chmod(helper, 0o4755)
            rc, out, err = run([str(APP / "new-muse")], env=screen)
            check("LNX-01 launcher: helper set up but path with a space → exit 1 and “move the folder”, not a Chromium crash",
                  rc == 1 and "helper is set up" in err and "without spaces" in err and "Trace" not in err, f"rc={rc} {err[:500]}")
            os.chown(helper, APP_UID, APP_UID)
            os.chmod(helper, 0o755)
            # What the message says to do: move the folder to a path without spaces.
            APP_PLAIN.parent.mkdir(parents=True, exist_ok=True)
            own(APP_PLAIN.parent)
            rc, out, err = run(["mv", str(APP_SPACED), str(APP_PLAIN)], env=bare)
            APP = APP_PLAIN
            check("LNX-01 launcher: the folder moves to a path without spaces as the user", rc == 0 and APP.is_dir() and not APP_SPACED.exists(), err[:300])
            helper = APP / "chrome-sandbox"
        if not userns and not setuid:
            rc, out, err = run([str(APP / "new-muse")], env=screen)
            check("LNX-01 launcher: user namespaces refused and helper not set up → exit 1, plain words naming install.sh --sandbox, the two commands it runs and --no-sandbox (no Chromium crash)",
                  rc == 1 and 'install.sh" --sandbox' in err and "chown root:root" in err and "chmod 4755" in err and "--no-sandbox" in err and "Trace" not in err, f"rc={rc} {err[:500]}")
            has_sudo = run(["sh", "-c", "command -v sudo"], env=bare)[0] == 0
            if not has_sudo:
                rc, out, err = run([str(APP / "install.sh"), "--sandbox"], env=env)
                check("LNX-01 install.sh --sandbox: without sudo it ends with exit 1 and names the two commands root has to run", rc == 1 and "sudo is not installed" in err and "chown root:root" in err and "chmod 4755" in err, f"rc={rc} {err[:300]}")
            # What `./install.sh --sandbox` does through sudo: the helper belongs to root and is setuid.
            os.chown(helper, 0, 0)
            os.chmod(helper, 0o4755)
            rc, out, err = run([str(APP / "install.sh"), "--sandbox"], env=env)
            check("LNX-01 install.sh --sandbox: once the helper is root's and setuid it says “already set up”", rc == 0 and "already set up" in out, f"rc={rc} {out[-200:]} {err[:200]}")
        elif not userns:
            check("LNX-01 launcher: user namespaces refused; this copy's sandbox helper is already set up", True)
    rc, out, err = run([str(APP / "new-muse"), "--help"], env=bare)
    check("LNX-03 launcher: --help says experimental and that signing in to Muse needs a real screen", rc == 0 and "experimental" in out and "real screen" in out, out[:200] + err[:200])
    for label, exe in (("./new-muse --version", APP / "new-muse"), ("bin/new-muse --version", APP / "bin" / "new-muse")):
        rc, out, err = run([str(exe), "--version"], env=bare)
        check(f"LNX-02 launcher: {label} prints {VERSION} with no Node.js on the PATH", rc == 0 and VERSION in out, f"rc={rc} {out[:200]} {err[:300]}")
    rc, out, err = run([str(APP / "bin" / "new-muse"), "--help"], env=bare)
    check("LNX-02 launcher: bin/new-muse --help lists the commands (assign, swap, sync)", rc == 0 and all(w in out for w in ("assign", "swap", "sync")), err[:300])


# ------------------------------------------------------------------------------------------------ install / uninstall
def phase_install():
    home = WORK / "home-install"
    shutil.rmtree(home, ignore_errors=True)
    env = base_env(home)
    env["PATH"] = no_node_path()
    rc, out, err = run([str(APP / "install.sh")], env=env)
    entry = home / ".local" / "share" / "applications" / "new-muse.desktop"
    link = home / ".local" / "bin" / "new-muse"
    check("LNX-01 install.sh: exit 0", rc == 0, out[-300:] + err[-300:])
    text = entry.read_text() if entry.is_file() else ""
    check("LNX-01 install.sh: the menu entry starts this copy's launcher" + (" (path with a space quoted)" if " " in str(APP) else ""), f'Exec={exec_of(APP / "new-muse")}\n' in text and f"Icon={APP}/resources/icon.png" in text and "Type=Application" in text, text[:400])
    check("LNX-01 install.sh: ~/.local/bin/new-muse points at this copy's command line", link.is_symlink() and os.readlink(link) == str(APP / "bin" / "new-muse"), os.readlink(link) if link.is_symlink() else "no link")
    rc, out, err = run([str(link), "--version"], env=env)
    check("LNX-02 install.sh: the installed `new-muse` command runs (no Node.js on the PATH)", rc == 0 and VERSION in out, f"rc={rc} {err[:300]}")
    rc, out, err = run([str(APP / "install.sh")], env=env)
    check("LNX-01 install.sh: running it again changes nothing and still succeeds", rc == 0 and entry.read_text() == text and link.is_symlink(), err[-300:])
    # Another copy's entries and the user's own file are not this copy's to remove.
    (home / ".config" / "autostart").mkdir(parents=True, exist_ok=True)
    auto = home / ".config" / "autostart" / "new-muse.desktop"
    auto.write_text(f'[Desktop Entry]\nType=Application\nName=New-muse\nExec={exec_of(APP / "new-muse")} --hidden\n')
    own(home)
    rc, out, err = run([str(APP / "uninstall.sh")], env=env)
    check("LNX-01 uninstall.sh: exit 0; the menu entry, the command and the autostart entry of this copy are gone", rc == 0 and not entry.exists() and not link.is_symlink() and not auto.exists(), out[-300:] + err[-300:])
    check("LNX-01 uninstall.sh: the app folder itself is left for the user to delete", (APP / "new-muse-app").is_file())
    other = "[Desktop Entry]\nType=Application\nName=New-muse\nExec=/opt/another/new-muse\n"
    entry.parent.mkdir(parents=True, exist_ok=True)
    entry.write_text(other)
    link.parent.mkdir(parents=True, exist_ok=True)
    link.write_text("#!/bin/sh\necho mine\n")
    own(home)
    rc, out, err = run([str(APP / "uninstall.sh")], env=env)
    check("LNX-01 uninstall.sh: another copy's menu entry and a file of the user's are left alone", rc == 0 and entry.read_text() == other and link.read_text().endswith("echo mine\n"), out[-300:] + err[-300:])


# ------------------------------------------------------------------------------------------------ the running app
def cdp_open():
    try:
        urllib.request.urlopen(f"http://127.0.0.1:{CDP}/json/version", timeout=1)
        return True
    except Exception:
        return False


def launch(env, log):
    args = ["xvfb-run", "-a", "-s", "-screen 0 1440x900x24", str(APP / "new-muse"), f"--remote-debugging-port={CDP}"]
    if APP_UID == 0:
        args.append("--no-sandbox")  # what the launcher tells a root user to do; a normal user runs with the sandbox
    proc = subprocess.Popen(wrap(args), cwd=str(WORK), env=env, stdout=open(log, "a"), stderr=subprocess.STDOUT, start_new_session=True)
    for _ in range(160):
        if cdp_open():
            return proc
        if proc.poll() is not None:
            raise AssertionError(f"the app ended while starting (exit {proc.returncode}); see {log}")
        time.sleep(0.5)
    raise AssertionError(f"the app did not open its window in 80 s; see {log}")


def app_pids(pgid):
    out = subprocess.run(["pgrep", "-g", str(pgid), "-f", f"remote-debugging-port={CDP}"], capture_output=True, text=True).stdout.split()
    return [int(p) for p in out]


def main_pid(pgid):
    """The app's main process: the one of the group that is no child of another app process."""
    pids = app_pids(pgid)
    for pid in pids:
        try:
            cmd = Path(f"/proc/{pid}/cmdline").read_bytes().split(b"\0")
            if cmd and cmd[0].endswith(b"new-muse-app") and not any(a.startswith(b"--type=") for a in cmd):
                return pid
        except Exception:
            pass
    return None


def renderer_seccomp():
    """Seccomp mode of one of this copy's renderer processes: 2 = Chromium's sandbox filter is on, 0 = no sandbox."""
    for d in Path("/proc").iterdir():
        if not d.name.isdigit():
            continue
        try:
            cmd = (d / "cmdline").read_bytes()
            if str(APP).encode() in cmd and b"--type=renderer" in cmd:
                for line in (d / "status").read_text().splitlines():
                    if line.startswith("Seccomp:"):
                        return int(line.split()[1])
        except Exception:  # noqa: BLE001
            pass
    return None


def group_alive(pgid):
    try:
        os.killpg(pgid, 0)
        return True
    except ProcessLookupError:
        return False
    except Exception:
        return True


def stop(proc):
    pgid = proc.pid
    pid = main_pid(pgid)
    if pid:
        try:
            os.kill(pid, 15)
        except Exception:
            pass
    end = time.time() + 30
    while time.time() < end and (proc.poll() is None or cdp_open()):
        time.sleep(0.25)
    clean = proc.poll() is not None
    for sig in (15, 9):
        if not group_alive(pgid):
            break
        try:
            os.killpg(pgid, sig)
        except Exception:
            pass
        end = time.time() + 10
        while time.time() < end and group_alive(pgid):
            time.sleep(0.25)
    try:
        proc.wait(timeout=5)
    except Exception:
        pass
    return clean


async def connect(p):
    browser = await p.chromium.connect_over_cdp(f"http://127.0.0.1:{CDP}")
    for _ in range(80):
        for ctx in browser.contexts:
            for pg in ctx.pages:
                try:
                    if await pg.evaluate("() => !!window.muse"):
                        return browser, pg
                except Exception:
                    pass
        await asyncio.sleep(0.5)
    raise AssertionError("the app's window was not found")


async def invoke(page, cmd, data=None):
    r = await page.evaluate("([c, d]) => window.muse.invoke(c, d)", [cmd, data or {}])
    if isinstance(r, dict) and "ok" in r:
        if not r["ok"]:
            raise RuntimeError(f"{cmd}: {r.get('error')}")
        return r.get("data")
    return r


async def wait_until(fn, timeout=30, every=0.3):
    end = time.time() + timeout
    last = None
    while time.time() < end:
        last = await fn() if asyncio.iscoroutinefunction(fn) else fn()
        if last:
            return last
        await asyncio.sleep(every)
    return last


def http(method, url, key=None, body=None, timeout=20):
    req = urllib.request.Request(url, method=method, data=None if body is None else json.dumps(body).encode())
    if key:
        req.add_header("Authorization", f"Bearer {key}")
    if body is not None:
        req.add_header("Content-Type", "application/json")
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            raw = r.read()
            return r.status, (json.loads(raw) if raw else None)
    except urllib.error.HTTPError as e:
        raw = e.read()
        try:
            return e.code, json.loads(raw)
        except Exception:
            return e.code, raw.decode("utf-8", "replace")
    except Exception as e:  # noqa: BLE001
        return 0, repr(e)


async def open_route(page, route):
    """Production has no test command to move the window: the app reopens where the user left, so remember and reload."""
    await invoke(page, "app.setRoute", {"route": route})
    await page.reload()
    await page.wait_for_function("() => !!window.muse")


async def start_api(page):
    port = free_port()
    await invoke(page, "api.setPort", {"port": port})
    await invoke(page, "api.setEnabled", {"enabled": True})
    url = f"http://127.0.0.1:{port}"
    ok = await wait_until(lambda: http("GET", url + "/v1/health")[0] == 200, 20)
    return url, ok


# ---------------------------------------------- real mode: no test switch, a scratch HOME
async def phase_real():
    home = WORK / "home-real"
    shutil.rmtree(home, ignore_errors=True)
    env = base_env(home)
    log = WORK / "app-real.log"
    proc = launch(env, log)
    try:
        async with async_playwright() as p:
            browser, page = await connect(p)
            check("LNX-01 real: ./new-muse on a virtual screen opens the app's window", True)
            check("LNX-01 real: the window knows it runs on Linux", await page.evaluate("() => window.muse.platform") == "linux")
            mode_ = renderer_seccomp()
            if APP_UID == 0:
                check("LNX-01 real: as root with --no-sandbox the pages run without Chromium's sandbox (what the launcher warned about)", mode_ == 0, mode_)
            else:
                check("LNX-01 real: as an ordinary user the pages run inside Chromium's sandbox (seccomp filter on, no --no-sandbox)", mode_ == 2, mode_)
            for k, v in (("riskAccepted", True), ("onboardingStep", 4), ("language", "en")):
                await invoke(page, "settings.set", {"key": k, "value": v})
            snap = await invoke(page, "app.snapshot")
            check(f"LNX-01 real: the app reports version {VERSION}", snap["engine"].get("version") == VERSION, snap["engine"].get("version"))
            url, ok = await start_api(page)
            code, body = http("GET", url + "/v1/health")
            check("LNX-01 real: GET /v1/health answers 200", ok and code == 200 and isinstance(body, dict) and body.get("ok") is True, f"{code} {body}")
            code, body = http("GET", url + "/v1/status")
            check("LNX-01 real: a call without a key is refused (401)", code == 401, f"{code} {body}")

            data = home / ".config" / "New-muse"
            check("LNX-01 real: data lives in ~/.config/New-muse, outside the app folder", data.is_dir() and not any(APP.rglob("*.sqlite*")), str(data))
            check("LNX-03 real: the data folder is for this user alone (0700)", data.is_dir() and mode(data) == 0o700, oct(mode(data)) if data.is_dir() else "missing")
            store = snap["engine"].get("secretStore") or {}
            check("LNX-03 real: on a machine without a key store the app says its secrets are not encrypted", store.get("level") == "plain" and store.get("backend") in ("basic_text", "unknown"), store)
            vaults = [f for f in data.rglob("*") if f.is_file() and "vault" in f.name.lower()]
            vault_ok = bool(vaults) and all(mode(f) == 0o600 for f in vaults)
            check("LNX-03 real: the vault file is readable by this user alone (0600)", vault_ok, [(str(f), oct(mode(f))) for f in vaults])
            entries = json.loads(vaults[0].read_text()) if vaults else {}
            check("LNX-03 real: what it holds is marked unencrypted (plain:), never dressed up as encrypted", bool(entries) and all(str(v).startswith("plain:") for v in entries.values()), list(entries)[:5])

            await open_route(page, "/settings/security")
            notice = page.get_by_test_id("secret-store-notice")
            try:
                await notice.wait_for(state="visible", timeout=15000)
                text = await notice.inner_text()
            except Exception as e:  # noqa: BLE001
                text = repr(e)
            check("LNX-03 real: Settings › Security shows the notice “no key store … stored unencrypted”", "no key store" in text.lower() and "unencrypted" in text.lower(), text[:300])
            body_text = await page.locator("body").inner_text()
            check("LNX-03 real: the same screen no longer claims Windows (DPAPI) protection", "DPAPI" not in body_text, "")
            await page.screenshot(path=str(OUT / "l01_security_no_key_store.png"))

            await open_route(page, "/settings/about")
            about = page.get_by_text("experimental Linux build")
            try:
                await about.first.wait_for(state="visible", timeout=15000)
                seen = True
            except Exception:  # noqa: BLE001
                seen = False
            body_text = await page.locator("body").inner_text()
            check("LNX-03 real: About says “experimental Linux build” and how to update by hand", seen and "Updating the Linux build" in body_text, body_text[:300])
            await page.screenshot(path=str(OUT / "l02_about_linux.png"), full_page=True)

            await open_route(page, "/settings/general")
            label = page.get_by_text("Open New-muse when signing in to this computer")
            try:
                await label.first.wait_for(state="visible", timeout=15000)
                seen = True
            except Exception:  # noqa: BLE001
                seen = False
            check("LNX-03 real: General names the computer, not Windows, for start-with-the-session", seen and "signing in to Windows" not in await page.locator("body").inner_text())
            auto = home / ".config" / "autostart" / "new-muse.desktop"
            await invoke(page, "settings.set", {"key": "launchAtLogin", "value": True})
            await wait_until(lambda: auto.is_file(), 10)
            text = auto.read_text() if auto.is_file() else ""
            check("LNX-01 real: start-with-the-session writes ~/.config/autostart/new-muse.desktop for this copy's launcher, hidden", f'Exec={exec_of(APP / "new-muse")} --hidden' in text and "Type=Application" in text, text[:400])
            await invoke(page, "settings.set", {"key": "launchAtLogin", "value": False})
            await wait_until(lambda: not auto.exists(), 10)
            check("LNX-01 real: turning it off removes the entry", not auto.exists())
            await page.screenshot(path=str(OUT / "l03_general_linux.png"))
            await browser.close()

        # `./new-muse --quit` in the same session asks the running copy to quit.
        pid = main_pid(proc.pid)
        sess = {}
        if pid:
            for kv in Path(f"/proc/{pid}/environ").read_bytes().split(b"\0"):
                k, _, v = kv.partition(b"=")
                if k in (b"DISPLAY", b"XAUTHORITY"):
                    sess[k.decode()] = v.decode()
        rc, out, err = run([str(APP / "new-muse"), "--quit"] + (["--no-sandbox"] if APP_UID == 0 else []), env=dict(env, **sess), timeout=60)
        gone = await wait_until(lambda: proc.poll() is not None or main_pid(proc.pid) is None, 30)
        check("LNX-01 real: ./new-muse --quit ends the running copy", rc == 0 and bool(gone), f"rc={rc} {err[-300:]}")
        logs = "\n".join(f.read_text(errors="replace") for f in (data / "logs").rglob("*") if f.is_file()) if (data / "logs").is_dir() else ""
        check("LNX-01 real: the app's own log has the start line and no error-level line", '"start"' in logs and '"level":"error"' not in logs, logs[-400:])
    finally:
        stop(proc)


# ---------------------------------------------- staff: test mode with the fake Muse, driven by the command line
async def phase_staff():
    home = WORK / "home-staff"
    shutil.rmtree(home, ignore_errors=True)
    for d in (WORK / "data", WORK / "save"):
        shutil.rmtree(d, ignore_errors=True)
        d.mkdir(parents=True)
        own(d)
    env = dict(base_env(home), NEW_MUSE_TEST="1", NEW_MUSE_DATA=str(WORK / "data"), NEW_MUSE_TEST_SAVE_DIR=str(WORK / "save"))
    log = WORK / "app-staff.log"
    proc = launch(env, log)
    try:
        async with async_playwright() as p:
            browser, page = await connect(p)
            for k, v in (("riskAccepted", True), ("onboardingStep", 4), ("language", "en")):
                await invoke(page, "settings.set", {"key": k, "value": v})
            await invoke(page, "proxy.import", {"text": "198.51.100.61:8080:u1:p1\n198.51.100.62:8080:u2:p2"})
            await invoke(page, "proxy.testAll")
            await asyncio.sleep(1.5)
            proxies = [x["id"] for x in (await invoke(page, "app.snapshot"))["proxies"]]
            ids = {}
            for i, alias in enumerate(["An", "Bình"]):
                a = await invoke(page, "account.add", {"alias": alias, "avatar": i, "proxyId": proxies[i]})
                ids[alias] = a["id"]
                await invoke(page, "account.checkSession", {"id": a["id"]})

            async def ready():
                s = await invoke(page, "app.snapshot")
                return len(s["accounts"]) == 2 and all(a["state"] == "ready" for a in s["accounts"])
            check("LNX-02 staff: two accounts of the fake Muse are ready on Linux", bool(await wait_until(ready, 40)))
            await invoke(page, "__test.museFs", {"accountId": ids["An"], "files": FILES})
            url, ok = await start_api(page)
            check("LNX-02 staff: the agent API listens", ok, url)
            made = await invoke(page, "api.createKey", {"name": "linux-e2e", "scope": "staff"})
            key = made["token"]

            code, body = http("POST", url + "/v1/employees", key, {"name": "Biên kịch", "description": "Viết kịch bản video ngắn", "account": "An"}, timeout=90)
            emp = (body or {}).get("employee", {}) if isinstance(body, dict) else {}
            check("LNX-02 staff: an employee is created over REST from account An (201)", code == 201 and emp.get("handle") == "bien-kich", f"{code} {str(body)[:300]}")

            cli_env = dict(base_env(home), PATH=no_node_path(), NEW_MUSE_KEY=key, NEW_MUSE_URL=url, NEW_MUSE_CONFIG=str(WORK / "save" / "cli-config.json"))
            cli = str(APP / "bin" / "new-muse")

            def m(*args, timeout=120):
                return run([cli, *args], env=cli_env, timeout=timeout)

            def j(out):
                try:
                    return json.loads(out)
                except Exception:
                    return None

            rc, out, err = await asyncio.to_thread(m, "status", "--json")
            check("LNX-02 cli: `new-muse status` reaches the app — run by the app's own program, no Node.js on the PATH", rc == 0 and j(out) is not None, f"rc={rc} {out[:200]} {err[:300]}")
            check("LNX-02 cli: the key never appears in what the command prints", key not in out and key not in err)
            rc, out, err = await asyncio.to_thread(m, "employees", "--json")
            check("LNX-02 cli: `employees` lists Biên kịch", rc == 0 and "bien-kich" in out, f"rc={rc} {out[:300]} {err[:300]}")
            rc, out, err = await asyncio.to_thread(m, "sync", "bien-kich", "--json")
            check("LNX-02 cli: `sync bien-kich` backs the profile up (exit 0)", rc == 0, f"rc={rc} {out[:300]} {err[:300]}")
            rc, out, err = await asyncio.to_thread(m, "files", "bien-kich", "--json")
            check("LNX-02 cli: `files` shows the five profile files", rc == 0 and all(f["path"] in out for f in FILES), f"rc={rc} {out[:400]} {err[:300]}")
            r = subprocess.run(wrap([cli, "cat", "bien-kich", "IDENTITY.md"]), env=cli_env, capture_output=True, timeout=60)
            check("LNX-02 cli: `cat bien-kich IDENTITY.md` prints the file byte for byte", r.returncode == 0 and r.stdout == IDENTITY.encode(), f"rc={r.returncode} {r.stdout[:120]!r} {r.stderr[:200]!r}")

            await invoke(page, "__test.gw", {"accountId": ids["An"], "completeMs": 900, "replyText": REPLY_A})
            rc, out, err = await asyncio.to_thread(m, "assign", "bien-kich", "Viết 3 mở đầu cho video giới thiệu quán cà phê", "--title", "Ba mở đầu", "--wait", "--timeout", "90", "--json", "--request-id", "linux-e2e-1")
            t1 = j(out) or {}
            check("LNX-02 cli: `assign … --wait` gives the task and returns its answer (exit 0)", rc == 0 and REPLY_A in out, f"rc={rc} {out[:400]} {err[:300]}")
            rc2, out2, err2 = await asyncio.to_thread(m, "assign", "bien-kich", "Viết 3 mở đầu cho video giới thiệu quán cà phê", "--title", "Ba mở đầu", "--wait", "--timeout", "90", "--json", "--request-id", "linux-e2e-1")
            t2 = j(out2) or {}
            code1 = (t1.get("task") or t1).get("id") if isinstance(t1, dict) else None
            code2 = (t2.get("task") or t2).get("id") if isinstance(t2, dict) else None
            check("LNX-02 cli: the same --request-id gives the same task, not a second one", rc2 == 0 and code1 and code1 == code2, f"{code1} / {code2}")

            rc, out, err = await asyncio.to_thread(m, "swap", "bien-kich", "--to", "Bình", "--clean", "--json", timeout=180)
            check("LNX-02 cli: `swap bien-kich --to Bình --clean` moves the employee (exit 0)", rc == 0, f"rc={rc} {out[:400]} {err[:400]}")
            rc, out, err = await asyncio.to_thread(m, "employee", "bien-kich", "--json")
            now = ((j(out) or {}).get("employee") or {}).get("account")
            check("LNX-02 cli: the employee now works on Bình (the API names the account by its alias, never its id)", rc == 0 and now == "Bình" and ids["Bình"] not in out, f"rc={rc} account={now!r}")
            on_b = (await invoke(page, "__test.museFs", {"accountId": ids["Bình"]}))["paths"]
            check("LNX-02 staff: the profile files are in Bình's Muse home", all(f["path"] in on_b for f in FILES), on_b[:12])
            await invoke(page, "__test.gw", {"accountId": ids["Bình"], "completeMs": 900, "replyText": REPLY_B})
            rc, out, err = await asyncio.to_thread(m, "assign", "bien-kich", "Tóm tắt báo cáo quý 3 thành 5 gạch đầu dòng", "--wait", "--timeout", "90", "--json")
            check("LNX-02 cli: a task after the change is done on the new account", rc == 0 and REPLY_B in out, f"rc={rc} {out[:400]} {err[:300]}")
            zip_path = WORK / "save" / "bien-kich.zip"
            zip_path.unlink(missing_ok=True)
            rc, out, err = await asyncio.to_thread(m, "export", "bien-kich", "-o", str(zip_path))
            check("LNX-02 cli: `export -o` writes the employee's ZIP", rc == 0 and zip_path.is_file() and zip_path.read_bytes()[:2] == b"PK", f"rc={rc} {err[:300]}")
            rc, out, err = await asyncio.to_thread(m, "employee", "khong-co-ai", "--json")
            check("LNX-02 cli: an unknown employee is exit 1, not a crash", rc == 1, f"rc={rc} {err[:200]}")

            await invoke(page, "__test.navigate", {"route": f"/employees/{emp.get('id', '')}"})
            await asyncio.sleep(1.2)
            await page.screenshot(path=str(OUT / "l04_employee_after_swap.png"))
            body_text = await page.locator("body").inner_text()
            check("LNX-02 staff: the employee's page on Linux shows the new account and the change in its history", "Biên kịch" in body_text and "Bình" in body_text, body_text[:300])
            await browser.close()
    finally:
        clean = stop(proc)
        check("LNX-02 staff: the app ends cleanly on SIGTERM", clean)


def userland():
    """The system the app ran on (the other userland's when RUN_IN is set)."""
    try:
        rc, out, _ = run(["sh", "-c", '. /etc/os-release; echo "$PRETTY_NAME"'])
        return out.strip() if rc == 0 else None
    except Exception:  # noqa: BLE001
        return None


async def main():
    shutil.rmtree(WORK, ignore_errors=True) if "archive" in PHASES else None
    OUT.mkdir(parents=True, exist_ok=True)
    t0 = time.time()
    try:
        if "archive" in PHASES and not phase_archive():
            PHASES.clear()
        if not APP.is_dir() and PHASES:
            check("the archive is extracted (run the archive phase first)", False, str(APP))
            PHASES.clear()
        if "launcher" in PHASES:
            phase_launcher()
        if "install" in PHASES:
            phase_install()
        for name, fn in (("real", phase_real), ("staff", phase_staff)):
            if name not in PHASES:
                continue
            try:
                await fn()
            except Exception as e:  # noqa: BLE001
                check(f"{name}: finished without an exception", False, repr(e))
    finally:
        failed = [r for r in results if not r["ok"]]
        summary = {"version": VERSION, "archive": ARCHIVE.name, "sha256": hashlib.sha256(ARCHIVE.read_bytes()).hexdigest() if ARCHIVE.is_file() else None,
                   "uname": " ".join(os.uname()), "userland": userland(), "run_in": " ".join(RUN_IN) or None, "app_uid": APP_UID, "phases": os.environ.get("PHASES", "all"), "seconds": round(time.time() - t0, 1),
                   "passed": len(results) - len(failed), "failed": len(failed), "results": results}
        (OUT / "run.json").write_text(json.dumps(summary, ensure_ascii=False, indent=2))
        print(f"\n{summary['passed']}/{len(results)} passed in {summary['seconds']} s — {OUT / 'run.json'}", flush=True)
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    asyncio.run(main())
