import { describe, expect, it } from "vitest";
import {
  allowPermissionCheck,
  decidePermissionRequest,
  isAudioOnlyMicPermission,
  isTrustedHttpsOrigin,
  isTrustedMuseVoiceOrigin,
  webrtcPolicyForWindow,
} from "../src/shared/browserPermissions";

describe("Build 6.10 — Browser voice permission policy (opt-in every open)", () => {
  it("validates official Muse HTTPS origins strictly and rejects lookalikes", () => {
    expect(isTrustedMuseVoiceOrigin("https://muse.ai")).toBe(true);
    expect(isTrustedMuseVoiceOrigin("https://muse.ai/chat/123")).toBe(true);
    expect(isTrustedMuseVoiceOrigin("https://app.muse.ai/voice")).toBe(true);

    expect(isTrustedMuseVoiceOrigin("http://muse.ai")).toBe(false);
    expect(isTrustedMuseVoiceOrigin("https://muse.ai.evil.com")).toBe(false);
    expect(isTrustedMuseVoiceOrigin("https://notmuse.ai")).toBe(false);
    expect(isTrustedMuseVoiceOrigin("file:///C:/test.html")).toBe(false);
    expect(isTrustedMuseVoiceOrigin("")).toBe(false);
  });

  it("validates external tool HTTPS origins and rejects plain HTTP or metadata endpoints", () => {
    expect(isTrustedHttpsOrigin("https://chatgpt.com")).toBe(true);
    expect(isTrustedHttpsOrigin("https://labs.google/fx/tools/flow")).toBe(true);

    expect(isTrustedHttpsOrigin("http://chatgpt.com")).toBe(false);
    expect(isTrustedHttpsOrigin("https://169.254.169.254/latest/meta-data")).toBe(false);
    expect(isTrustedHttpsOrigin("https://metadata.google.internal")).toBe(false);
    expect(isTrustedHttpsOrigin("javascript:alert(1)")).toBe(false);
  });

  it("ALWAYS denies hidden / background automation windows even when mic was previously granted", () => {
    for (const granted of [false, true]) {
      expect(
        decidePermissionRequest({
          scope: "muse_account",
          permission: "media",
          requestingOrigin: "https://muse.ai",
          windowVisible: false,
          mediaTypes: ["audio"],
          sessionMicGranted: granted,
        }),
      ).toBe("deny");

      expect(
        allowPermissionCheck({
          scope: "muse_account",
          permission: "media",
          requestingOrigin: "https://muse.ai",
          windowVisible: false,
          mediaType: "audio",
        }),
      ).toBe(false);
    }
  });

  it("NEVER silently auto-allows microphone on open: returns 'prompt' until sessionMicGranted is true", () => {
    expect(
      decidePermissionRequest({
        scope: "muse_account",
        permission: "media",
        requestingOrigin: "https://muse.ai",
        windowVisible: true,
        mediaTypes: ["audio"],
        sessionMicGranted: false,
      }),
    ).toBe("prompt");

    expect(
      decidePermissionRequest({
        scope: "muse_account",
        permission: "media",
        requestingOrigin: "https://muse.ai",
        windowVisible: true,
        mediaTypes: ["audio"],
        sessionMicGranted: true,
      }),
    ).toBe("allow");

    // External tool browser (e.g. ChatGPT Voice) also prompts first before allowing
    expect(
      decidePermissionRequest({
        scope: "tool_browser",
        permission: "media",
        requestingOrigin: "https://chatgpt.com",
        windowVisible: true,
        mediaTypes: ["audio"],
        sessionMicGranted: false,
      }),
    ).toBe("prompt");

    expect(
      decidePermissionRequest({
        scope: "tool_browser",
        permission: "media",
        requestingOrigin: "https://chatgpt.com",
        windowVisible: true,
        mediaTypes: ["audio"],
        sessionMicGranted: true,
      }),
    ).toBe("allow");
  });

  it("ALWAYS denies camera, audio+video, empty mediaTypes, and every high-risk permission", () => {
    const blockedRequests = [
      { permission: "media", mediaTypes: ["video"] },
      { permission: "media", mediaTypes: ["audio", "video"] },
      { permission: "media", mediaTypes: [] },
      { permission: "display-capture", mediaTypes: ["video", "audio"] },
      { permission: "geolocation" },
      { permission: "notifications" },
      { permission: "clipboard-read" },
      { permission: "usb" },
      { permission: "hid" },
      { permission: "serial" },
      { permission: "midi" },
      { permission: "midiSysex" },
      { permission: "openExternal" },
    ];

    for (const req of blockedRequests) {
      expect(
        decidePermissionRequest({
          scope: "muse_account",
          requestingOrigin: "https://muse.ai",
          windowVisible: true,
          sessionMicGranted: true,
          ...req,
        }),
      ).toBe("deny");
    }

    expect(
      allowPermissionCheck({
        scope: "muse_account",
        permission: "media",
        requestingOrigin: "https://muse.ai",
        windowVisible: true,
        mediaType: "video",
      }),
    ).toBe(false);

    expect(isAudioOnlyMicPermission({ permission: "media", mediaTypes: ["audio"] })).toBe(true);
    expect(isAudioOnlyMicPermission({ permission: "media", mediaTypes: ["video"] })).toBe(false);
  });

  it("allows safe non-recording utilities on visible trusted windows and denies untrusted origins", () => {
    expect(
      decidePermissionRequest({
        scope: "muse_account",
        permission: "speaker-selection",
        requestingOrigin: "https://muse.ai",
        windowVisible: true,
        sessionMicGranted: false,
      }),
    ).toBe("allow");

    expect(
      decidePermissionRequest({
        scope: "muse_account",
        permission: "clipboard-sanitized-write",
        requestingOrigin: "https://muse.ai",
        windowVisible: true,
        sessionMicGranted: false,
      }),
    ).toBe("allow");

    expect(
      decidePermissionRequest({
        scope: "muse_account",
        permission: "media",
        requestingOrigin: "https://evil.example.com",
        windowVisible: true,
        mediaTypes: ["audio"],
        sessionMicGranted: true,
      }),
    ).toBe("deny");
  });

  it("keeps disable_non_proxied_udp for dedicated proxies and hidden windows", () => {
    expect(webrtcPolicyForWindow({ hasDedicatedProxy: true, windowVisible: true })).toBe("disable_non_proxied_udp");
    expect(webrtcPolicyForWindow({ hasDedicatedProxy: true, windowVisible: false })).toBe("disable_non_proxied_udp");
    expect(webrtcPolicyForWindow({ hasDedicatedProxy: false, windowVisible: false })).toBe("disable_non_proxied_udp");
    expect(webrtcPolicyForWindow({ hasDedicatedProxy: false, windowVisible: true })).toBe("default_public_interface_only");
  });
});
