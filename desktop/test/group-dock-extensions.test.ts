import { describe, expect, it } from "vitest";
import {
  extensionAppliesToTarget,
  sanitizeManifestRelativePath,
  validateExtensionManifest,
} from "../src/shared/browserExtensions";
import { EXTERNAL_PLATFORMS, EXTERNAL_PLATFORM_META, platformToToolProvider } from "../src/shared/externalAccounts";
import { PLATFORM_COOKIE_DOMAINS } from "../src/shared/cookieSync";
import {
  groupTrayRect,
  hiddenByCollapse,
  isInsideGroupDockZone,
  layoutDockedGroupMembers,
  type WorkflowNode,
} from "../src/shared/workflow";

describe("v1.0.22: Group Expand/Drag-In/Drag-Out, Canva Platform & Browser Extensions", () => {
  it("hides only docked employee cards when a group is collapsed, keeping floated group members visible", () => {
    const groupNode: WorkflowNode = {
      id: "wn_g1",
      graphId: "wg_1",
      kind: "group",
      title: "Reels Team",
      refId: "grp_1",
      parentNodeId: null,
      x: 100,
      y: 80,
      w: 300,
      h: 210,
      config: { collapsed: true },
      createdAt: 1,
      updatedAt: 1,
      rev: 1,
    };
    const dockedEmp: WorkflowNode = {
      id: "wn_e1",
      graphId: "wg_1",
      kind: "employee",
      title: "Alice",
      refId: "emp_1",
      parentNodeId: "wn_g1",
      x: 100,
      y: 340,
      w: 232,
      h: 108,
      config: {},
      createdAt: 1,
      updatedAt: 1,
      rev: 1,
    };
    const floatedEmp: WorkflowNode = {
      id: "wn_e2",
      graphId: "wg_1",
      kind: "employee",
      title: "Bob",
      refId: "emp_2",
      parentNodeId: null, // dragged out freely while staying a group member!
      x: 680,
      y: 120,
      w: 232,
      h: 108,
      config: {},
      createdAt: 1,
      updatedAt: 1,
      rev: 1,
    };

    const res = hiddenByCollapse({ nodes: [groupNode, dockedEmp, floatedEmp], edges: [] });
    expect(res.hiddenNodeIds.has("wn_e1")).toBe(true);
    expect(res.hiddenNodeIds.has("wn_e2")).toBe(false);
    expect(res.collapsedCounts.get("wn_g1")).toBe(1);

    // Expanding places full-size employee cards neatly below the group card and builds a tray zone
    const slots = layoutDockedGroupMembers(groupNode, 3);
    expect(slots).toHaveLength(3);
    expect(slots[0]!.y).toBeGreaterThan(groupNode.y + groupNode.h);
    expect(slots[2]!.y).toBeGreaterThan(slots[0]!.y);

    const tray = groupTrayRect(groupNode, [dockedEmp]);
    expect(tray).not.toBeNull();
    expect(isInsideGroupDockZone({ x: 110, y: 340, w: 232, h: 108 }, groupNode, [dockedEmp])).toBe(true);
    expect(isInsideGroupDockZone({ x: 900, y: 120, w: 232, h: 108 }, groupNode, [dockedEmp])).toBe(false);
  });

  it("registers Canva as a first-class external browser platform & Cookie domain preset", () => {
    expect(EXTERNAL_PLATFORMS).toContain("canva");
    expect(EXTERNAL_PLATFORM_META.canva.defaultWebUrl).toBe("https://www.canva.com");
    expect(platformToToolProvider("canva", "browser")).toBe("canva");
    expect(PLATFORM_COOKIE_DOMAINS.canva).toContain("canva.com");
  });

  it("validates Chrome MV3 manifests, rejects path traversal, auto-scopes Canva plugins, and matches sessions", () => {
    expect(sanitizeManifestRelativePath("../evil.html")).toBeNull();
    expect(sanitizeManifestRelativePath("https://evil.test/p.html")).toBeNull();
    expect(sanitizeManifestRelativePath("src/scopes/popup/index.html")).toBe("src/scopes/popup/index.html");

    const parsed = validateExtensionManifest(
      JSON.stringify({
        manifest_version: 3,
        name: "Canva Subtitle Helper",
        version: "2.6.11",
        description: "Precise line-break captions for Canva",
        action: { default_popup: "src/scopes/popup/index.html" },
        options_page: "src/scopes/options/index.html",
        host_permissions: ["https://www.canva.com/*", "https://*.canva.cn/*"],
      }),
    );
    expect(parsed.name).toBe("Canva Subtitle Helper");
    expect(parsed.popupPath).toBe("src/scopes/popup/index.html");
    expect(parsed.optionsPath).toBe("src/scopes/options/index.html");
    expect(parsed.suggestedScope).toBe("canva");

    // Scope matching ensures Canva-only plugins load on Canva windows and do not clutter Muse sessions
    expect(extensionAppliesToTarget({ enabled: true, scope: "canva" }, { kind: "external", platform: "canva", url: "https://www.canva.com/design" })).toBe(true);
    expect(extensionAppliesToTarget({ enabled: true, scope: "canva" }, { kind: "muse", slotId: "acc_1" })).toBe(false);
    expect(extensionAppliesToTarget({ enabled: true, scope: "muse" }, { kind: "muse", slotId: "acc_1" })).toBe(true);
    expect(extensionAppliesToTarget({ enabled: false, scope: "all" }, { kind: "muse", slotId: "acc_1" })).toBe(false);
  });
});
