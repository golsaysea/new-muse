import { execFile } from "node:child_process";
import { dialog, type BrowserWindow } from "electron";
import { t } from "../shared/i18n";
import {
  fileExtForVoiceMime,
  isAllowedVoiceMime,
  MAX_VOICE_AUDIO_BYTES,
  resolveWhisperEndpoint,
} from "../shared/voice";
import { CommandError } from "./commandError";
import type { ExternalAccountService } from "./externalAccounts";
import type { SessionMicGuard } from "./micPrompt";

export interface VoiceServiceHost {
  mainWindow(): BrowserWindow | null;
  externalAccounts: ExternalAccountService | null;
  micGuard: SessionMicGuard;
  fetchImpl: typeof fetch;
  testMode: boolean;
  log?(level: "info" | "warn" | "error", scope: string, msg: string, data?: Record<string, unknown>): void;
}

export interface VoiceStatusView {
  platform: NodeJS.Platform;
  osDictationSupported: boolean;
  osDictationShortcut: string;
  whisperAccounts: { id: string; alias: string; platform: string }[];
}

const WIN_DICTATION_PS =
  `Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public static class NmWinDict { [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo); public static void Go() { keybd_event(0x5B, 0, 0, UIntPtr.Zero); keybd_event(0x48, 0, 0, UIntPtr.Zero); System.Threading.Thread.Sleep(45); keybd_event(0x48, 0, 2, UIntPtr.Zero); keybd_event(0x5B, 0, 2, UIntPtr.Zero); } }'; [NmWinDict]::Go()`;

function triggerWinH(): Promise<boolean> {
  return new Promise((resolve) => {
    execFile(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", WIN_DICTATION_PS],
      { windowsHide: true, timeout: 6000 },
      (err) => resolve(!err),
    );
  });
}

/**
 * Build 6.11 (v1.0.16) — In-app privacy-first voice service:
 * 1. OS native dictation (`Win + H` on Windows 10/11) with explicit confirmation every time.
 * 2. Optional Whisper-compatible audio transcription using existing OS-Vault API keys (never exposes secrets to renderer).
 * 3. Explicit immediate microphone revocation after each recording.
 */
export class VoiceService {
  constructor(private readonly host: VoiceServiceHost) {}

  status(): VoiceStatusView {
    const accounts = this.host.externalAccounts?.listVoiceApiAccounts() ?? [];
    return {
      platform: process.platform,
      osDictationSupported: process.platform === "win32" || process.platform === "darwin",
      osDictationShortcut: process.platform === "darwin" ? "Fn x2" : "Win + H",
      whisperAccounts: accounts.map((a) => ({ id: a.id, alias: a.alias, platform: a.platform })),
    };
  }

  /**
   * Asks explicit confirmation BEFORE triggering Windows native Voice Typing (`Win + H`).
   * Microphone stays 100% controlled by the OS dictation bar and shuts off the moment the user closes it.
   */
  async startOsDictation(): Promise<{ started: boolean; cancelled?: boolean; shortcut: string }> {
    const shortcut = process.platform === "darwin" ? "Fn x2" : "Win + H";
    const win = this.host.mainWindow();
    if (!win || win.isDestroyed() || !win.isVisible()) {
      return { started: false, shortcut };
    }
    if (this.host.testMode) {
      return { started: true, shortcut };
    }
    const res = await dialog.showMessageBox(win, {
      type: "question",
      buttons: [
        t("Huỷ (mặc định)"),
        t("Bật đọc chính tả hệ thống ({shortcut})", { shortcut }),
      ],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
      title: t("Xác nhận nhập bằng giọng nói"),
      message: t("Mở thanh đọc chính tả của hệ thống ({shortcut}) để nhập chữ vào ô hiện tại?", { shortcut }),
      detail: t(
        "Micro mặc định luôn tắt. Thanh đọc chính tả do hệ điều hành quản lý trực tiếp (hỗ trợ tiếng Trung & tiếng Anh miễn phí); nói xong đóng thanh micro là hệ thống tự ngắt ngay.",
      ),
    });
    if (res.response !== 1 || win.isDestroyed()) {
      return { started: false, cancelled: true, shortcut };
    }
    if (process.platform === "win32") {
      win.focus();
      await new Promise((r) => setTimeout(r, 140));
      const ok = await triggerWinH();
      return { started: ok, shortcut };
    }
    // macOS / Linux: guide user to press native shortcut directly after confirmation.
    return { started: false, shortcut };
  }

  revokeMainWindowMic(): { revoked: boolean } {
    const win = this.host.mainWindow();
    const revoked = this.host.micGuard.revoke(win ?? undefined, {
      mute: false,
      lockWebrtc: true,
      reloadIfActive: false,
    });
    return { revoked };
  }

  async transcribeAudio(input: {
    audioBase64: string;
    mimeType: string;
    accountId?: string | null;
    language?: "zh" | "en" | "auto";
  }): Promise<{ text: string; accountAlias: string }> {
    // Always revoke main-window mic grant immediately when an audio clip arrives for transcription.
    this.revokeMainWindowMic();

    if (!isAllowedVoiceMime(input.mimeType)) {
      throw new CommandError("Định dạng âm thanh không được hỗ trợ", "invalid_input");
    }
    const cleanB64 = input.audioBase64.replace(/^data:[^;]+;base64,/i, "").trim();
    const bytes = Buffer.from(cleanB64, "base64");
    if (bytes.length === 0) {
      throw new CommandError("Bản ghi âm trống — hãy thử nói lại", "invalid_input");
    }
    if (bytes.length > MAX_VOICE_AUDIO_BYTES) {
      throw new CommandError("Đoạn ghi âm vượt quá 12 MB — hãy chia ngắn hơn", "invalid_input");
    }
    const cfg = this.host.externalAccounts?.getVoiceApiConfig(input.accountId ?? null) ?? null;
    if (!cfg) {
      throw new CommandError(
        "Chưa có tài khoản API ChatGPT/OpenAI có API Key trong Kho tài khoản — hãy dùng chế độ Đọc chính tả hệ thống (Win+H) miễn phí hoặc thêm API Key.",
        "not_configured",
      );
    }

    let endpoint: string;
    try {
      endpoint = resolveWhisperEndpoint(cfg.apiBaseUrl);
    } catch (e) {
      throw new CommandError((e as Error).message, "invalid_input");
    }

    const ext = fileExtForVoiceMime(input.mimeType);
    const form = new FormData();
    form.append("file", new Blob([bytes], { type: input.mimeType }), `voice.${ext}`);
    form.append("model", "whisper-1");
    if (input.language === "zh" || input.language === "en") {
      form.append("language", input.language);
    }
    form.append("prompt", "中文和English混合语音，保留Muse、Facebook、YouTube、Reels、ChatGPT等专有名词。");

    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 45_000);
    try {
      const resp = await this.host.fetchImpl(endpoint, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${cfg.apiKey}`,
        },
        body: form,
        signal: ac.signal,
      });
      const rawText = await resp.text();
      if (!resp.ok) {
        this.host.log?.("warn", "voice", "whisper request failed", { status: resp.status, alias: cfg.alias });
        throw new CommandError(
          t("Chuyển giọng nói thất bại (HTTP {status})", { status: resp.status }),
          "upstream_error",
        );
      }
      let text = "";
      try {
        const parsed = JSON.parse(rawText) as { text?: unknown };
        text = typeof parsed.text === "string" ? parsed.text.trim() : "";
      } catch {
        text = rawText.trim();
      }
      return { text, accountAlias: cfg.alias };
    } catch (e) {
      if (e instanceof CommandError) throw e;
      throw new CommandError("Không kết nối được dịch vụ chuyển giọng nói — hãy kiểm tra mạng hoặc dùng Win+H", "network_error");
    } finally {
      clearTimeout(timer);
    }
  }
}
