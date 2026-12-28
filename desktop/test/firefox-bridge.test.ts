import { describe, expect, it } from "vitest";
import {
  buildFirefoxBatchPayload,
  extractFirefoxProposalsFromReply,
  formatProPromptPrefix,
  normalizeLoopbackBridgeUrl,
} from "../src/shared/firefoxBridge";

describe("Build 6.13 — Firefox Multi-Account local bridge & Pro Creation params", () => {
  it("restricts bridge URL strictly to loopback (127.0.0.1 / localhost) and rejects remote hosts", () => {
    expect(normalizeLoopbackBridgeUrl("")).toBe("http://127.0.0.1:19774");
    expect(normalizeLoopbackBridgeUrl("http://127.0.0.1:19774/")).toBe("http://127.0.0.1:19774");
    expect(normalizeLoopbackBridgeUrl("http://localhost:19784/api")).toBe("http://localhost:19784");

    expect(() => normalizeLoopbackBridgeUrl("https://evil.example.com")).toThrow();
    expect(() => normalizeLoopbackBridgeUrl("http://192.168.1.50:19774")).toThrow();
    expect(() => normalizeLoopbackBridgeUrl("file:///etc/passwd")).toThrow();
  });

  it("builds exact Google Flow first/last frame vs multi-ref payloads for Firefox /api/v1/batches", () => {
    const framePayload = buildFirefoxBatchPayload({
      platform: "flow",
      batchName: "MorningPrayer",
      params: { model: "Omni 1.2 Flash", aspect: "9:16", footage: "帧", duration: "8秒", resolution: "720p", copies: 2 },
      segments: [{ prompt: "Golden sunrise over calm hills", images: ["data:image/png;base64,AAA", "data:image/png;base64,BBB"] }],
    });
    expect(framePayload.platform).toBe("flow");
    expect(framePayload.footage).toBe("帧");
    expect(framePayload.copies).toBe(2);
    const seg0 = (framePayload.segments as Record<string, unknown>[])[0]!;
    expect(seg0.firstFrame).toBe("data:image/png;base64,AAA");
    expect(seg0.lastFrame).toBe("data:image/png;base64,BBB");
    expect(seg0.images).toBeUndefined();

    const refPayload = buildFirefoxBatchPayload({
      platform: "flow",
      batchName: "MultiRef",
      params: { model: "Veo 3.1 - Lite", aspect: "16:9", footage: "素材", duration: "5秒", resolution: "720p" },
      segments: [{ prompt: "Meadow flowers", images: ["img1", "img2", "img3"] }],
    });
    const segRef = (refPayload.segments as Record<string, unknown>[])[0]!;
    expect(segRef.images).toEqual(["img1", "img2", "img3"]);
    expect(segRef.firstFrame).toBeUndefined();
  });

  it("builds Colab H3 multi and mv payloads cleanly", () => {
    const colabMv = buildFirefoxBatchPayload({
      platform: "colab",
      batchName: "H3Talk",
      params: { model: "H3 MV", aspect: "9:16" },
      segments: [{ prompt: "Pastor speaking calmly", images: ["ref1"] }],
    });
    expect(colabMv.mode).toBe("mv");
    const seg = (colabMv.segments as Record<string, unknown>[])[0]!;
    expect(seg.mode).toBe("mv");
    expect(seg.images).toEqual(["ref1"]);
  });

  it("extracts [[FIREFOX_TASK: ...]] proposals from free Muse AI replies and formats pro prefixes", () => {
    const reply = [
      "Here are two shots ready for Firefox:",
      "[[FIREFOX_TASK: platform=flow model=Omni 1.2 Flash footage=帧 aspect=9:16 | prompt=Soft dawn light on a wooden cross]]",
      "[[FIREFOX_TASK: platform=nanobanana aspect=1:1 | prompt=Warm parchment rose border background]]",
    ].join("\n");
    const proposals = extractFirefoxProposalsFromReply(reply);
    expect(proposals).toHaveLength(2);
    expect(proposals[0]).toEqual({
      platform: "flow",
      model: "Omni 1.2 Flash",
      aspect: "9:16",
      footage: "帧",
      prompt: "Soft dawn light on a wooden cross",
    });
    expect(proposals[1]!.platform).toBe("nanobanana");
    expect(proposals[1]!.aspect).toBe("1:1");

    expect(formatProPromptPrefix("Flow", { model: "Omni 1.2 Flash", footage: "帧", aspect: "9:16" }, 2)).toBe(
      "[Flow · Omni 1.2 Flash / 首尾帧 / 9:16 / 2 ref]",
    );
  });
});
