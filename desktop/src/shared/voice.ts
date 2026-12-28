// Build 6.11 (v1.0.16) — Pure shared voice helpers (TTS text cleanup, language detection, dictation merge, Whisper URL validation).
// Zero Electron/Node/DOM imports so main process, renderer, and Vitest share the exact same logic.

import type { ExternalAccount } from "./externalAccounts";

export type VoiceInputMode = "os_dictation" | "whisper_api";

export const MAX_VOICE_AUDIO_BYTES = 12 * 1024 * 1024; // 12 MB cap for Whisper audio upload

export const ALLOWED_VOICE_MIMES: ReadonlySet<string> = new Set([
  "audio/webm",
  "audio/webm;codecs=opus",
  "audio/ogg",
  "audio/ogg;codecs=opus",
  "audio/mp4",
  "audio/mpeg",
  "audio/wav",
  "audio/x-wav",
]);

export function normalizeVoiceMime(raw: string): string {
  return raw.trim().toLowerCase().replace(/\s+/g, "");
}

export function isAllowedVoiceMime(raw: string): boolean {
  const norm = normalizeVoiceMime(raw);
  if (ALLOWED_VOICE_MIMES.has(norm)) return true;
  const base = norm.split(";")[0] ?? "";
  return ALLOWED_VOICE_MIMES.has(base);
}

export function fileExtForVoiceMime(raw: string): string {
  const base = normalizeVoiceMime(raw).split(";")[0] ?? "";
  if (base === "audio/ogg") return "ogg";
  if (base === "audio/mp4") return "m4a";
  if (base === "audio/mpeg") return "mp3";
  if (base === "audio/wav" || base === "audio/x-wav") return "wav";
  return "webm";
}

/**
 * Strips Markdown formatting, fenced code blocks, and bare URLs so AI replies sound natural when read aloud via TTS.
 */
export function normalizeSpokenText(raw: string): string {
  if (!raw) return "";
  let s = raw.replace(/\r\n/g, "\n");
  // Replace fenced code blocks with a brief pause instead of reading raw syntax aloud.
  s = s.replace(/```[\s\S]*?```/g, "。");
  // Convert markdown links [label](url) -> label.
  s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, "$1");
  // Drop standalone URLs so TTS does not spell out https://...
  s = s.replace(/https?:\/\/[^\s)<>]+/gi, "");
  // Strip inline code backticks, headings, bold/italic, blockquote markers, list bullets, horizontal rules.
  s = s.replace(/`([^`]+)`/g, "$1");
  s = s.replace(/^\s{0,3}#{1,6}\s+/gm, "");
  s = s.replace(/^\s*[-*_]{3,}\s*$/gm, "。");
  s = s.replace(/^\s*>\s?/gm, "");
  s = s.replace(/^\s*[-*•]\s+/gm, "");
  s = s.replace(/\*\*([^*]+)\*\*/g, "$1");
  s = s.replace(/__([^_]+)__/g, "$1");
  s = s.replace(/\*([^*\n]+)\*/g, "$1");
  s = s.replace(/~~([^~]+)~~/g, "$1");
  // Collapse pipe-heavy markdown tables into readable pauses.
  s = s.replace(/\|/g, "，");
  s = s.replace(/\n{2,}/g, "。");
  s = s.replace(/\n/g, "，");
  s = s.replace(/[，,]{2,}/g, "，");
  s = s.replace(/[。.]{2,}/g, "。");
  s = s.replace(/\s+/g, " ").trim();
  return s;
}

/**
 * Splits long text into natural sentence chunks so browser speechSynthesis never hits Chromium's ~15s utterance cutoff.
 */
export function chunkSpokenText(cleanText: string, maxChars = 180): string[] {
  const s = cleanText.trim();
  if (!s) return [];
  if (s.length <= maxChars) return [s];

  const parts = s.split(/(?<=[。！？!?;；.\n])\s*/u).filter((p) => p.trim().length > 0);
  const chunks: string[] = [];
  let buf = "";

  const pushLong = (piece: string) => {
    let rest = piece.trim();
    while (rest.length > maxChars) {
      let cut = rest.lastIndexOf("，", maxChars);
      if (cut < maxChars * 0.4) cut = rest.lastIndexOf(",", maxChars);
      if (cut < maxChars * 0.4) cut = rest.lastIndexOf(" ", maxChars);
      if (cut < maxChars * 0.4) cut = maxChars;
      chunks.push(rest.slice(0, cut + 1).trim());
      rest = rest.slice(cut + 1).trim();
    }
    if (rest) chunks.push(rest);
  };

  for (const part of parts) {
    if (part.length > maxChars) {
      if (buf.trim()) {
        chunks.push(buf.trim());
        buf = "";
      }
      pushLong(part);
      continue;
    }
    if ((buf ? `${buf} ${part}` : part).length > maxChars) {
      if (buf.trim()) chunks.push(buf.trim());
      buf = part;
    } else {
      buf = buf ? `${buf} ${part}` : part;
    }
  }
  if (buf.trim()) chunks.push(buf.trim());
  return chunks;
}

/** Detects whether text is primarily Simplified Chinese or English for automatic TTS voice selection. */
export function detectSpeechLang(text: string): "zh-CN" | "en-US" {
  const cjk = (text.match(/[\u4e00-\u9fff]/g) ?? []).length;
  const latin = (text.match(/[A-Za-z]/g) ?? []).length;
  if (cjk === 0 && latin > 0) return "en-US";
  if (cjk >= 2 || cjk * 3 >= latin) return "zh-CN";
  return "en-US";
}

/** Appends newly dictated/transcribed speech onto an existing composer draft with natural spacing. */
export function mergeDictatedText(existing: string, spoken: string): string {
  const add = spoken.trim();
  if (!add) return existing;
  if (!existing.trim()) return add;
  const trimmedRight = existing.replace(/[ \t]+$/, "");
  const lastChar = trimmedRight.slice(-1);
  const firstChar = add.slice(0, 1);
  const needsSpace = /[A-Za-z0-9]$/.test(lastChar) && /^[A-Za-z0-9]/.test(firstChar);
  if (/\n$/.test(existing)) return `${existing}${add}`;
  return needsSpace ? `${trimmedRight} ${add}` : `${trimmedRight}${add}`;
}

/**
 * Resolves an OpenAI-compatible `/audio/transcriptions` endpoint strictly over HTTPS (or loopback for local Whisper).
 * Rejects plain remote HTTP, file://, and cloud metadata IPs.
 */
export function resolveWhisperEndpoint(apiBaseUrl?: string | null): string {
  const raw = (apiBaseUrl ?? "").trim();
  const base = raw || "https://api.openai.com/v1";
  let u: URL;
  try {
    u = new URL(base);
  } catch {
    throw new Error("Địa chỉ API chuyển giọng nói không hợp lệ");
  }
  const host = u.hostname.toLowerCase();
  const isLoopback = host === "127.0.0.1" || host === "localhost" || host === "::1";
  if (u.protocol !== "https:" && !(u.protocol === "http:" && isLoopback)) {
    throw new Error("API chuyển giọng nói chỉ hỗ trợ HTTPS hoặc localhost");
  }
  if (host === "169.254.169.254" || host === "metadata.google.internal") {
    throw new Error("Địa chỉ API không được phép");
  }
  const cleanPath = u.pathname.replace(/\/+$/, "");
  if (cleanPath.endsWith("/audio/transcriptions")) {
    return `${u.origin}${cleanPath}`;
  }
  if (cleanPath.endsWith("/v1")) {
    return `${u.origin}${cleanPath}/audio/transcriptions`;
  }
  return `${u.origin}${cleanPath}/v1/audio/transcriptions`;
}

/** Filters external accounts that have a stored API key suitable for Whisper-compatible transcription. */
export function listWhisperCapableAccounts(accounts: readonly ExternalAccount[]): ExternalAccount[] {
  return accounts.filter(
    (a) =>
      a.state !== "paused" &&
      a.transport === "api" &&
      a.hasSecret &&
      (a.platform === "chatgpt" || a.platform === "arena_ai" || a.platform === "social"),
  );
}
