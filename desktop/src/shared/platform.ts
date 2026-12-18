// Build 4.0 (AC-LNX-01…03) — what differs between Windows and Linux, as pure rules so plain Node tests cover them.

/** How this machine keeps the app's secrets (proxy passwords, the tunnel token, signing keys). */
export interface SecretStore {
  /**
   * "os": encrypted by the operating system for this user alone (Windows DPAPI, a Linux key store).
   * "plain": this machine has no key store, so they sit unencrypted in a file only this user can read.
   */
  level: "os" | "plain";
  /** For diagnostics: dpapi, keychain, gnome_libsecret, kwallet…, basic_text, unknown. */
  backend: string;
  /** Saved secrets this session could not open (encrypted where a key store was present that this session lacks). */
  unreadable: number;
}

const LINUX_KEY_STORES = new Set(["gnome_libsecret", "kwallet", "kwallet5", "kwallet6"]);

/** The name of the store for diagnostics; `linuxBackend` is what Electron's safeStorage selected. */
export function secretBackend(platform: string, linuxBackend: string | null): string {
  if (platform === "win32") return "dpapi";
  if (platform === "darwin") return "keychain";
  return linuxBackend || "unknown";
}

/**
 * True when what is saved is really encrypted for this user. Linux counts only with a real key store: without one
 * Chromium falls back to "basic_text", a key every copy of Chromium knows, which protects nothing.
 */
export function secretsEncrypted(platform: string, available: boolean, linuxBackend: string | null): boolean {
  if (!available) return false;
  return platform !== "linux" || LINUX_KEY_STORES.has(linuxBackend ?? "");
}

// ---------------------------------------------------------------- Linux: start with the session (XDG autostart)

const CONTROL = /[\u0000-\u001f\u007f]/;

/** One argument of a desktop entry's Exec key (Desktop Entry Specification, “The Exec key”); null when it cannot be written. */
export function desktopExecArg(arg: string): string | null {
  if (arg === "" || CONTROL.test(arg)) return null;
  // Field codes start with %, so a literal one is doubled; safe characters need no quotes.
  if (/^[A-Za-z0-9_+,./:@=-]+$/.test(arg)) return arg;
  const quoted = `"${arg.replace(/(["`$\\])/g, "\\$1")}"`;
  // The value is a desktop-entry string: its own escape rule (\\ for a backslash) applies before the quoting rule.
  return quoted.replace(/\\/g, "\\\\").replace(/%/g, "%%");
}

const entryString = (s: string) => s.replace(/\\/g, "\\\\").replace(/\r?\n/g, "\\n");

export interface DesktopEntry {
  name: string;
  comment: string;
  /** Program and its arguments, unquoted. */
  exec: string[];
  icon?: string;
}

/**
 * The text of `~/.config/autostart/new-muse.desktop`: the desktop starts the app with the session. Null when the
 * program's path cannot be written in a desktop entry (a control character in it).
 */
export function autostartEntry(e: DesktopEntry): string | null {
  const exec = e.exec.map(desktopExecArg);
  if (exec.length === 0 || exec.some((a) => a === null) || CONTROL.test(e.icon ?? "")) return null;
  return [
    "[Desktop Entry]",
    "Type=Application",
    `Name=${entryString(e.name)}`,
    `Comment=${entryString(e.comment)}`,
    `Exec=${exec.join(" ")}`,
    ...(e.icon ? [`Icon=${entryString(e.icon)}`] : []),
    "Terminal=false",
    "X-GNOME-Autostart-enabled=true",
    "",
  ].join("\n");
}

/** File name of the autostart entry and of the app-menu entry the Linux install script writes. */
export const LINUX_DESKTOP_FILE = "new-muse.desktop";

/**
 * What the session should start on Linux: the `new-muse` launcher beside the program when the app came from the
 * release archive (it explains a missing display or sandbox in plain words), else the program itself.
 */
export function linuxLaunchTarget(execPath: string, exists: (p: string) => boolean): string {
  const i = execPath.lastIndexOf("/");
  const launcher = `${i >= 0 ? execPath.slice(0, i) : "."}/new-muse`;
  return launcher !== execPath && exists(launcher) ? launcher : execPath;
}
