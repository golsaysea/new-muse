import { describe, expect, it } from "vitest";
import {
  clampKeePassAutoLock,
  doesKeePassEntryMatchUrl,
  extractBase32OtpSecret,
  generateTotpCode,
  matchKeePassEntriesForUrl,
  parseKeePassFullXml,
} from "../src/shared/keepass";
import { clampIdleHibernateMinutes, shouldHibernateToolWindow } from "../src/shared/idleHibernation";

const SAMPLE_XML = `<?xml version="1.0" encoding="utf-8"?>
<KeePassFile>
  <Meta>
    <RecycleBinEnabled>True</RecycleBinEnabled>
    <RecycleBinUUID>TRASH-UUID-001</RecycleBinUUID>
  </Meta>
  <Root>
    <Group>
      <UUID>ROOT-001</UUID>
      <Name>Work</Name>
      <Entry>
        <UUID>E-MUSE</UUID>
        <String><Key>Title</Key><Value>Muse Main</Value></String>
        <String><Key>UserName</Key><Value>creator@example.com</Value></String>
        <String><Key>Password</Key><Value>S3cret#Muse!</Value></String>
        <String><Key>URL</Key><Value>https://muse.ai/login</Value></String>
        <String><Key>otp</Key><Value>otpauth://totp/Muse?secret=JBSWY3DPEHPK3PXP</Value></String>
        <History>
          <Entry>
            <String><Key>Title</Key><Value>Old Muse</Value></String>
            <String><Key>UserName</Key><Value>old@example.com</Value></String>
          </Entry>
        </History>
      </Entry>
      <Entry>
        <UUID>E-FLOW</UUID>
        <String><Key>Title</Key><Value>Google Flow Pool</Value></String>
        <String><Key>UserName</Key><Value>flow01@gmail.com</Value></String>
        <String><Key>Password</Key><Value>FlowPass123</Value></String>
        <String><Key>URL</Key><Value>https://labs.google/fx/tools/flow</Value></String>
      </Entry>
      <Group>
        <UUID>TRASH-UUID-001</UUID>
        <Name>Recycle Bin</Name>
        <Entry>
          <UUID>E-TRASH</UUID>
          <String><Key>Title</Key><Value>Deleted Entry</Value></String>
          <String><Key>UserName</Key><Value>deleted@example.com</Value></String>
        </Entry>
      </Group>
    </Group>
  </Root>
</KeePassFile>`;

describe("KeePass pure-memory XML parser & exact-domain matcher", () => {
  it("parses active entries while skipping History and Recycle Bin", () => {
    const entries = parseKeePassFullXml(SAMPLE_XML);
    expect(entries).toHaveLength(2);
    expect(entries.map((e) => e.id)).toEqual(["E-MUSE", "E-FLOW"]);
    expect(entries[0]?.domain).toBe("muse.ai");
    expect(entries[0]?.hasTotp).toBe(true);
    expect(entries[0]?.totpSecret).toBe("JBSWY3DPEHPK3PXP");
    expect(entries[1]?.domain).toBe("labs.google");
  });

  it("enforces strict domain matching and blocks lookalike/unrelated domains", () => {
    expect(doesKeePassEntryMatchUrl("muse.ai", "https://app.muse.ai/chat")).toBe("exact");
    expect(doesKeePassEntryMatchUrl("labs.google", "https://labs.google/fx/tools/flow")).toBe("exact");
    expect(doesKeePassEntryMatchUrl("muse.ai", "https://evil-muse.ai/login")).toBeNull();
    expect(doesKeePassEntryMatchUrl("muse.ai", "https://muse.ai.evil.com/")).toBeNull();
    expect(doesKeePassEntryMatchUrl("labs.google", "https://chatgpt.com/")).toBeNull();

    const entries = parseKeePassFullXml(SAMPLE_XML);
    const matched = matchKeePassEntriesForUrl(entries, "https://muse.ai/dashboard");
    expect(matched).toHaveLength(1);
    expect(matched[0]?.id).toBe("E-MUSE");
  });

  it("extracts Base32 OTP secrets and generates RFC 6238 6-digit TOTP codes", async () => {
    expect(extractBase32OtpSecret("otpauth://totp/Test?secret=jbsw-y3dp-ehpk-3pxp")).toBe("JBSWY3DPEHPK3PXP");
    const res = await generateTotpCode("JBSWY3DPEHPK3PXP", 59_000);
    expect(res.code).toMatch(/^\d{6}$/);
    expect(res.remainingSec).toBeGreaterThanOrEqual(1);
    expect(res.remainingSec).toBeLessThanOrEqual(30);
    expect(clampKeePassAutoLock(0)).toBe(1);
    expect(clampKeePassAutoLock(999)).toBe(120);
  });
});

describe("Idle account window hibernation rules", () => {
  it("never hibernates focused or visible windows automatically, and reclaims hidden idle windows", () => {
    const now = 1_000_000;
    expect(shouldHibernateToolWindow({ visible: true, focused: true, lastUse: 0 }, now, 10)).toBe(false);
    expect(shouldHibernateToolWindow({ visible: true, focused: false, lastUse: 0 }, now, 10)).toBe(false);
    expect(shouldHibernateToolWindow({ visible: false, focused: false, lastUse: now - 5 * 60_000 }, now, 10)).toBe(false);
    expect(shouldHibernateToolWindow({ visible: false, focused: false, lastUse: now - 11 * 60_000 }, now, 10)).toBe(true);
    // Disabled auto-sleep (0) never auto-hibernates, but manual override works on unfocused windows
    expect(shouldHibernateToolWindow({ visible: false, focused: false, lastUse: 0 }, now, 0, false)).toBe(false);
    expect(shouldHibernateToolWindow({ visible: false, focused: false, lastUse: now }, now, 0, true)).toBe(true);
    expect(shouldHibernateToolWindow({ visible: true, focused: true, lastUse: 0 }, now, 10, true)).toBe(false);
    expect(clampIdleHibernateMinutes(0)).toBe(0);
    expect(clampIdleHibernateMinutes(1)).toBe(2);
    expect(clampIdleHibernateMinutes(500)).toBe(120);
  });
});
