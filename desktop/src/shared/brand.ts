/**
 * Single source of truth for the product's own name (SSOT).
 *
 * Every surface that shows or states the brand reads it from here, so a rename
 * is one edit: window title, tray/dialog titles, About screen, API `service`
 * value, MCP server name, auth realm, installer text.
 *
 * `dataDir` is deliberately NOT the pretty name: it is the folder under
 * %APPDATA% / %LOCALAPPDATA% that already holds a live store, backups, logs and
 * saved logins. Renaming it would make an installed app look empty, so the
 * value stays "New-muse".
 */
export const BRAND = {
  /** Wire identifier, lower case: API `service`, MCP server name, Bearer realm. */
  id: "new-muse",
  /** Product name as people and agents read it. */
  name: "New-muse",
  /** Sub-title: says what it is and that Muse is the service it drives. */
  tagline: "Holiday Edition — AI agent bridge for Muse",
  /** Vietnamese form of the tagline, for the About screen. */
  taglineVi: "Phiên bản Giáng Sinh — cầu nối AI agent dùng được với Muse",
  /** Folder name holding the store/backups/logs. */
  dataDir: "New-muse",
} as const;
