// Build 6.10 (v1.0.15) — Least-privilege Electron browser permission policy for interactive voice chat.
// Pure TypeScript: zero Electron/Node imports so main process and plain Vitest suites verify the exact same rules.

export type BrowserPermissionScope = "muse_account" | "tool_browser";
export type BrowserPermissionDecision = "allow" | "prompt" | "deny";

export interface BrowserPermissionInput {
  scope: BrowserPermissionScope;
  permission: string;
  requestingOrigin: string;
  /** True ONLY when the owning BrowserWindow is currently visible in the foreground (never background/hidden pages). */
  windowVisible: boolean;
  /** From Electron `setPermissionRequestHandler` `details.mediaTypes` (`"audio" | "video"`). */
  mediaTypes?: readonly string[];
  /** From Electron `setPermissionCheckHandler` `details.mediaType` (`"audio" | "video" | "unknown"`). */
  mediaType?: "audio" | "video" | "unknown";
}

export interface BrowserPermissionRequestInput extends BrowserPermissionInput {
  /**
   * True ONLY after the user has explicitly confirmed microphone access for THIS visible window session.
   * Never persisted across window closes/hides or app restarts — always resets to false on hide/close/reopen.
   */
  sessionMicGranted: boolean;
}

/**
 * Strictly matches official Muse HTTPS origins (`https://muse.ai` and `https://*.muse.ai`).
 * Rejects lookalike hosts (`muse.ai.evil.com`), plain HTTP, file://, and empty URLs.
 */
export function isTrustedMuseVoiceOrigin(rawUrl: string): boolean {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) return false;
  try {
    const u = new URL(rawUrl.trim());
    if (u.protocol !== "https:") return false;
    const host = u.hostname.toLowerCase();
    return host === "muse.ai" || host.endsWith(".muse.ai");
  } catch {
    return false;
  }
}

/**
 * Matches valid HTTPS origins for user-opened external tool windows (e.g. ChatGPT, Google Flow).
 * Rejects plain HTTP, file://, javascript:, and link-local metadata endpoints.
 */
export function isTrustedHttpsOrigin(rawUrl: string): boolean {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) return false;
  try {
    const u = new URL(rawUrl.trim());
    if (u.protocol !== "https:") return false;
    const host = u.hostname.toLowerCase();
    if (!host || host === "169.254.169.254" || host === "metadata.google.internal") return false;
    return true;
  } catch {
    return false;
  }
}

const VOICE_AUDIO_PERMISSIONS: ReadonlySet<string> = new Set([
  "media",
  "audioCapture",
  "microphone",
]);

const SAFE_UTILITY_PERMISSIONS: ReadonlySet<string> = new Set([
  "speaker-selection",
  "clipboard-sanitized-write",
]);

export function isTrustedOriginForScope(scope: BrowserPermissionScope, requestingOrigin: string): boolean {
  return scope === "muse_account"
    ? isTrustedMuseVoiceOrigin(requestingOrigin)
    : isTrustedHttpsOrigin(requestingOrigin);
}

/**
 * True ONLY for audio-only microphone permissions. Explicitly rejects camera (`"video"`),
 * combined audio+video requests, and empty mediaTypes arrays.
 */
export function isAudioOnlyMicPermission(
  input: Pick<BrowserPermissionInput, "permission" | "mediaTypes" | "mediaType">,
): boolean {
  if (!VOICE_AUDIO_PERMISSIONS.has(input.permission)) return false;
  if (input.mediaType === "video") return false;
  if (Array.isArray(input.mediaTypes)) {
    if (input.mediaTypes.length === 0) return false;
    return input.mediaTypes.every((t) => t === "audio");
  }
  return true;
}

/**
 * Explicit-confirmation permission decision for Electron `setPermissionRequestHandler`:
 * 1. Hidden / background automation windows are ALWAYS denied (`"deny"`), even if `sessionMicGranted` is true.
 * 2. Muse account windows allow ONLY `https://muse.ai` / `https://*.muse.ai`; tool windows require `https://`.
 * 3. Safe non-recording utilities (`speaker-selection`, `clipboard-sanitized-write`) return `"allow"`.
 * 4. Audio-only microphone requests NEVER silently auto-allow:
 *    - returns `"prompt"` when `sessionMicGranted` is false (forces explicit per-session user confirmation);
 *    - returns `"allow"` ONLY after the user has confirmed for THIS currently visible window session.
 * 5. Camera (`"video"`), geolocation, screen capture, notifications, USB/HID/serial/MIDI, clipboard-read, etc.
 *    ALWAYS return `"deny"`.
 */
export function decidePermissionRequest(input: BrowserPermissionRequestInput): BrowserPermissionDecision {
  if (!input.windowVisible) return "deny";
  if (!isTrustedOriginForScope(input.scope, input.requestingOrigin)) return "deny";

  if (SAFE_UTILITY_PERMISSIONS.has(input.permission)) {
    return "allow";
  }

  if (isAudioOnlyMicPermission(input)) {
    return input.sessionMicGranted ? "allow" : "prompt";
  }

  return "deny";
}

/**
 * Synchronous capability check for Electron `setPermissionCheckHandler`:
 * - Returns `false` for all hidden windows, untrusted origins, camera (`video`), and non-voice permissions.
 * - Returns `true` for visible trusted windows checking microphone / speaker-selection so the web app
 *   enables its Voice button instead of showing a permanent hard-block; actual microphone hardware capture
 *   still goes through `setPermissionRequestHandler` -> `decidePermissionRequest` -> explicit user dialog.
 */
export function allowPermissionCheck(input: BrowserPermissionInput): boolean {
  if (!input.windowVisible) return false;
  if (!isTrustedOriginForScope(input.scope, input.requestingOrigin)) return false;
  if (SAFE_UTILITY_PERMISSIONS.has(input.permission)) return true;
  return isAudioOnlyMicPermission(input);
}

/**
 * WebRTC IP policy:
 * - Any account/tool bound to a dedicated proxy ALWAYS keeps `disable_non_proxied_udp` to prevent IP leaks.
 * - System Network / VPN windows in visible foreground takeover use `default_public_interface_only` so
 *   real-time voice chat works smoothly without exposing private LAN interfaces.
 */
export function webrtcPolicyForWindow(opts: {
  hasDedicatedProxy: boolean;
  windowVisible: boolean;
}): "disable_non_proxied_udp" | "default_public_interface_only" {
  if (opts.hasDedicatedProxy || !opts.windowVisible) return "disable_non_proxied_udp";
  return "default_public_interface_only";
}
