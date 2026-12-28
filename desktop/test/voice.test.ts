import { describe, expect, it } from "vitest";
import type { ExternalAccount } from "../src/shared/externalAccounts";
import {
  chunkSpokenText,
  detectSpeechLang,
  fileExtForVoiceMime,
  isAllowedVoiceMime,
  listWhisperCapableAccounts,
  mergeDictatedText,
  normalizeSpokenText,
  resolveWhisperEndpoint,
} from "../src/shared/voice";

describe("Build 6.11 — In-app voice input & TTS helpers", () => {
  it("strips Markdown syntax, fenced code blocks, and bare URLs for clean speech playback", () => {
    const md = [
      "### 1. 排版骨架",
      "看这里：**文字居中**，参考 [官网](https://example.com/a) 和 https://www.facebook.com/reel/12345",
      "```ts",
      "const x = 1;",
      "```",
      "- 要点一",
      "- 要点二",
    ].join("\n");
    const clean = normalizeSpokenText(md);
    expect(clean).toContain("排版骨架");
    expect(clean).toContain("文字居中");
    expect(clean).toContain("官网");
    expect(clean).not.toContain("https://");
    expect(clean).not.toContain("const x = 1");
    expect(clean).not.toContain("###");
    expect(clean).not.toContain("**");
  });

  it("chunks long replies safely at punctuation boundaries under maxChars", () => {
    const long = Array.from({ length: 12 }, (_, i) => `这是第${i + 1}段很长的回复内容，需要清晰自然地朗读出来。`).join("");
    const chunks = chunkSpokenText(long, 80);
    expect(chunks.length).toBeGreaterThan(2);
    for (const c of chunks) {
      expect(c.length).toBeLessThanOrEqual(80);
    }
    expect(chunks.join("").replace(/\s+/g, "")).toBe(long);
  });

  it("detects Chinese vs English speech language accurately", () => {
    expect(detectSpeechLang("主管，这套模板的构图我已经锁定好了。")).toBe("zh-CN");
    expect(detectSpeechLang("这个 Facebook reel 参考你能给我做个视频吗")).toBe("zh-CN");
    expect(detectSpeechLang("Good morning! Let us pray together for peace and hope today.")).toBe("en-US");
  });

  it("merges dictated text naturally for Chinese, English, and multiline drafts", () => {
    expect(mergeDictatedText("", "你好世界")).toBe("你好世界");
    expect(mergeDictatedText("这个视频", "帮我加字幕")).toBe("这个视频帮我加字幕");
    expect(mergeDictatedText("Make a short", "video for Reels")).toBe("Make a short video for Reels");
    expect(mergeDictatedText("第一行\n", "第二行")).toBe("第一行\n第二行");
  });

  it("resolves Whisper transcription endpoints safely and rejects SSRF/plain remote HTTP", () => {
    expect(resolveWhisperEndpoint("")).toBe("https://api.openai.com/v1/audio/transcriptions");
    expect(resolveWhisperEndpoint("https://api.openai.com/v1/")).toBe("https://api.openai.com/v1/audio/transcriptions");
    expect(resolveWhisperEndpoint("https://relay.example.com")).toBe("https://relay.example.com/v1/audio/transcriptions");
    expect(resolveWhisperEndpoint("https://relay.example.com/v1/audio/transcriptions")).toBe(
      "https://relay.example.com/v1/audio/transcriptions",
    );
    expect(resolveWhisperEndpoint("http://127.0.0.1:8000/v1")).toBe("http://127.0.0.1:8000/v1/audio/transcriptions");

    expect(() => resolveWhisperEndpoint("http://evil.example.com/v1")).toThrow();
    expect(() => resolveWhisperEndpoint("https://169.254.169.254/latest")).toThrow();
    expect(() => resolveWhisperEndpoint("https://metadata.google.internal")).toThrow();
    expect(() => resolveWhisperEndpoint("not a url")).toThrow();
  });

  it("validates audio MIME types and filters only ready Whisper-capable API accounts", () => {
    expect(isAllowedVoiceMime("audio/webm;codecs=opus")).toBe(true);
    expect(isAllowedVoiceMime("audio/wav")).toBe(true);
    expect(isAllowedVoiceMime("video/mp4")).toBe(false);
    expect(fileExtForVoiceMime("audio/webm;codecs=opus")).toBe("webm");
    expect(fileExtForVoiceMime("audio/mp4")).toBe("m4a");

    const base: ExternalAccount = {
      id: "1",
      platform: "chatgpt",
      alias: "OpenAI Main",
      avatar: 0,
      transport: "api",
      webUrl: "https://chatgpt.com",
      apiBaseUrl: "https://api.openai.com/v1",
      model: "gpt-4o",
      proxyId: null,
      cdpPort: 9222,
      sessionSlot: "ext_1",
      watchDir: "",
      note: "",
      state: "ready",
      hasSecret: true,
      lastUsedAt: null,
      todayCount: 0,
      createdAt: 0,
      updatedAt: 0,
      rev: 1,
    };
    const accounts: ExternalAccount[] = [
      base,
      { ...base, id: "2", alias: "No Key", hasSecret: false },
      { ...base, id: "3", alias: "Browser Only", transport: "browser" },
      { ...base, id: "4", alias: "Paused", state: "paused" },
      { ...base, id: "5", alias: "Flow", platform: "google_flow" },
    ];
    const capable = listWhisperCapableAccounts(accounts);
    expect(capable.map((a) => a.id)).toEqual(["1"]);
  });
});
