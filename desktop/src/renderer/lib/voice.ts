// Build 6.11 (v1.0.16) — Renderer-side TTS playback manager & voice preference store.

import { useEffect, useState } from "react";
import { chunkSpokenText, detectSpeechLang, normalizeSpokenText, type VoiceInputMode } from "@shared/voice";

const AUTO_SPEAK_KEY = "new-muse.voice.autoSpeak";
const VOICE_MODE_KEY = "new-muse.voice.inputMode";

type Listener = () => void;

function readBoolPref(key: string, fallback: boolean): boolean {
  try {
    const v = window.localStorage.getItem(key);
    if (v === "1" || v === "true") return true;
    if (v === "0" || v === "false") return false;
  } catch {
    /* ignore storage errors */
  }
  return fallback;
}

function readModePref(): VoiceInputMode {
  try {
    const v = window.localStorage.getItem(VOICE_MODE_KEY);
    if (v === "whisper_api") return "whisper_api";
  } catch {
    /* ignore */
  }
  return "os_dictation";
}

let autoSpeakState = typeof window !== "undefined" ? readBoolPref(AUTO_SPEAK_KEY, false) : false;
let voiceModeState: VoiceInputMode = typeof window !== "undefined" ? readModePref() : "os_dictation";
const prefListeners = new Set<Listener>();
const autoSpokenIds = new Set<string>();

function emitPrefs(): void {
  for (const fn of prefListeners) fn();
}

export function getAutoSpeakReplies(): boolean {
  return autoSpeakState;
}

export function setAutoSpeakReplies(on: boolean): void {
  autoSpeakState = on;
  try {
    window.localStorage.setItem(AUTO_SPEAK_KEY, on ? "1" : "0");
  } catch {
    /* ignore */
  }
  if (!on) speechController.stop();
  emitPrefs();
}

export function useAutoSpeakReplies(): [boolean, (on: boolean) => void] {
  const [val, setVal] = useState(autoSpeakState);
  useEffect(() => {
    const sync = () => setVal(autoSpeakState);
    prefListeners.add(sync);
    sync();
    return () => {
      prefListeners.delete(sync);
    };
  }, []);
  return [val, setAutoSpeakReplies];
}

export function getVoiceInputMode(): VoiceInputMode {
  return voiceModeState;
}

export function setVoiceInputMode(mode: VoiceInputMode): void {
  voiceModeState = mode;
  try {
    window.localStorage.setItem(VOICE_MODE_KEY, mode);
  } catch {
    /* ignore */
  }
  emitPrefs();
}

export function useVoiceInputMode(): [VoiceInputMode, (m: VoiceInputMode) => void] {
  const [val, setVal] = useState<VoiceInputMode>(voiceModeState);
  useEffect(() => {
    const sync = () => setVal(voiceModeState);
    prefListeners.add(sync);
    sync();
    return () => {
      prefListeners.delete(sync);
    };
  }, []);
  return [val, setVoiceInputMode];
}

function pickBestVoice(lang: "zh-CN" | "en-US"): SpeechSynthesisVoice | null {
  if (typeof window === "undefined" || !("speechSynthesis" in window)) return null;
  const voices = window.speechSynthesis.getVoices();
  if (!voices.length) return null;
  const wantPrefix = lang === "zh-CN" ? "zh" : "en";
  const matches = voices.filter((v) => v.lang.toLowerCase().startsWith(wantPrefix));
  if (!matches.length) return null;
  const preferredNames =
    lang === "zh-CN"
      ? [/xiaoxiao/i, /yunxi/i, /yaoyao/i, /huihui/i, /kangkang/i, /natural/i, /google/i, /tingting/i]
      : [/aria/i, /jenny/i, /guy/i, /natural/i, /samantha/i, /google/i, /zira/i];
  for (const re of preferredNames) {
    const found = matches.find((v) => re.test(v.name));
    if (found) return found;
  }
  const exact = matches.find((v) => v.lang.toLowerCase() === lang.toLowerCase());
  return exact ?? matches[0] ?? null;
}

class SpeechController {
  private playingId: string | null = null;
  private gen = 0;
  private listeners = new Set<Listener>();

  isSupported(): boolean {
    return typeof window !== "undefined" && "speechSynthesis" in window && typeof SpeechSynthesisUtterance !== "undefined";
  }

  getPlayingId(): string | null {
    return this.playingId;
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  private emit(): void {
    for (const fn of this.listeners) fn();
  }

  stop(): void {
    this.gen += 1;
    if (this.isSupported()) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        /* ignore */
      }
    }
    if (this.playingId !== null) {
      this.playingId = null;
      this.emit();
    }
  }

  speak(id: string, rawText: string): void {
    if (!this.isSupported()) return;
    const clean = normalizeSpokenText(rawText);
    const chunks = chunkSpokenText(clean, 180);
    if (chunks.length === 0) return;

    this.stop();
    const myGen = ++this.gen;
    const lang = detectSpeechLang(clean);
    const voice = pickBestVoice(lang);
    this.playingId = id;
    this.emit();

    const speakAt = (idx: number) => {
      if (this.gen !== myGen) return;
      if (idx >= chunks.length) {
        if (this.playingId === id) {
          this.playingId = null;
          this.emit();
        }
        return;
      }
      const utter = new SpeechSynthesisUtterance(chunks[idx]!);
      utter.lang = lang;
      utter.rate = 1.04;
      if (voice) utter.voice = voice;
      utter.onend = () => speakAt(idx + 1);
      utter.onerror = () => {
        if (this.gen === myGen && this.playingId === id) {
          this.playingId = null;
          this.emit();
        }
      };
      try {
        window.speechSynthesis.speak(utter);
      } catch {
        if (this.gen === myGen && this.playingId === id) {
          this.playingId = null;
          this.emit();
        }
      }
    };

    speakAt(0);
  }

  toggle(id: string, rawText: string): void {
    if (this.playingId === id) this.stop();
    else this.speak(id, rawText);
  }
}

export const speechController = new SpeechController();

export function usePlayingSpeechId(): string | null {
  const [id, setId] = useState<string | null>(() => speechController.getPlayingId());
  useEffect(() => speechController.subscribe(() => setId(speechController.getPlayingId())), []);
  return id;
}

/** Speaks a newly arrived AI reply once if the user explicitly enabled Auto-Speak. */
export function speakReplyIfAuto(id: string, text: string): void {
  if (!autoSpeakState || !text.trim() || autoSpokenIds.has(id)) return;
  autoSpokenIds.add(id);
  speechController.speak(id, text);
}

/** Marks existing historical reply IDs as already seen so turning Auto-Speak ON never replays old chat history. */
export function markReplySeenForAutoSpeak(id: string): void {
  autoSpokenIds.add(id);
}
