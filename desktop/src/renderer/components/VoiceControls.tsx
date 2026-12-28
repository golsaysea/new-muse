import { ChevronDown, Loader2, Mic, Square, Volume2, VolumeX } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { t } from "@shared/i18n";
import { listWhisperCapableAccounts } from "@shared/voice";
import { call } from "../lib/api";
import { pushToast, useUi } from "../lib/store";
import { cx } from "../lib/ui";
import {
  speechController,
  useAutoSpeakReplies,
  usePlayingSpeechId,
  useVoiceInputMode,
} from "../lib/voice";
import { Menu } from "./Overlay";

const MAX_RECORD_SECONDS = 120;

function pickRecorderMime(): string {
  if (typeof MediaRecorder === "undefined") return "audio/webm";
  const candidates = ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus", "audio/mp4"];
  return candidates.find((m) => MediaRecorder.isTypeSupported(m)) ?? "audio/webm";
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const s = typeof reader.result === "string" ? reader.result : "";
      const idx = s.indexOf(",");
      resolve(idx >= 0 ? s.slice(idx + 1) : s);
    };
    reader.onerror = () => reject(reader.error ?? new Error("read_failed"));
    reader.readAsDataURL(blob);
  });
}

function formatTimer(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

/**
 * Privacy-first voice input control usable inside every in-app composer:
 * - Default mode: triggers OS native dictation (`Win + H` on Windows) AFTER explicit confirmation.
 * - Optional Whisper API mode: records inside the app ONLY after explicit per-recording mic confirmation,
 *   immediately stops hardware tracks + revokes main-window mic grant when stopped, and appends transcribed text.
 */
export function VoiceInputButton({
  onText,
  targetRef,
  disabled = false,
  compact = false,
  className,
}: {
  onText: (spoken: string) => void;
  targetRef?: RefObject<HTMLTextAreaElement | null>;
  disabled?: boolean;
  compact?: boolean;
  className?: string;
}) {
  const externalAccounts = useUi((s) => s.snap?.externalAccounts ?? []);
  const whisperAccounts = useMemo(() => listWhisperCapableAccounts(externalAccounts), [externalAccounts]);
  const [mode, setMode] = useVoiceInputMode();
  const [recording, setRecording] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<number | null>(null);
  const stopRequestedRef = useRef(false);

  const releaseHardwareMic = () => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    const stream = streamRef.current;
    streamRef.current = null;
    if (stream) {
      for (const track of stream.getTracks()) {
        try {
          track.stop();
        } catch {
          /* ignore */
        }
      }
    }
    recorderRef.current = null;
    setRecording(false);
    setElapsed(0);
    // Immediately revoke in-memory mic permission so next recording asks confirmation again.
    void call("voice.revokeMic", {}, { quiet: true }).catch(() => undefined);
  };

  useEffect(() => {
    return () => {
      if (recorderRef.current && recorderRef.current.state !== "inactive") {
        stopRequestedRef.current = true;
        try {
          recorderRef.current.stop();
        } catch {
          /* ignore */
        }
      }
      releaseHardwareMic();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const focusTarget = () => {
    const el = targetRef?.current;
    if (!el) return;
    el.focus();
    try {
      const end = el.value.length;
      el.setSelectionRange(end, end);
    } catch {
      /* ignore */
    }
  };

  const stopRecordingAndTranscribe = () => {
    const rec = recorderRef.current;
    if (!rec || rec.state === "inactive") {
      releaseHardwareMic();
      return;
    }
    stopRequestedRef.current = false;
    try {
      rec.stop();
    } catch {
      releaseHardwareMic();
    }
  };

  const startWhisperRecording = async () => {
    if (whisperAccounts.length === 0) {
      pushToast(
        {
          tone: "info",
          title: t("Chưa có API Key cho Whisper — đã chuyển sang Đọc chính tả hệ thống (Win+H)"),
          body: t("Bạn có thể dùng Win+H miễn phí ngay, hoặc thêm tài khoản API ChatGPT/OpenAI trong mục Tài khoản."),
        },
        5500,
      );
      setMode("os_dictation");
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      pushToast({ tone: "danger", title: t("Thiết bị không hỗ trợ ghi âm trong ứng dụng") }, 4000);
      return;
    }
    try {
      // Triggers main-process native confirmation dialog ("Deny (Default)" vs "Allow") every time!
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      streamRef.current = stream;
      chunksRef.current = [];
      const mime = pickRecorderMime();
      const rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
      recorderRef.current = rec;
      rec.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) chunksRef.current.push(ev.data);
      };
      rec.onstop = () => {
        const collected = chunksRef.current.slice();
        chunksRef.current = [];
        const aborted = stopRequestedRef.current;
        releaseHardwareMic();
        if (aborted || collected.length === 0) return;
        const blob = new Blob(collected, { type: mime });
        setTranscribing(true);
        void blobToBase64(blob)
          .then((audioBase64) =>
            call<{ text: string; accountAlias: string }>(
              "voice.transcribeAudio",
              { audioBase64, mimeType: mime, language: "auto" },
              { quiet: true },
            ),
          )
          .then((res) => {
            if (res.text.trim()) {
              onText(res.text.trim());
              focusTarget();
            } else {
              pushToast({ tone: "info", title: t("Không nhận diện được lời nói — hãy thử lại") }, 3000);
            }
          })
          .catch((err) => {
            pushToast(
              {
                tone: "danger",
                title: t("Chuyển giọng nói thất bại"),
                body: err instanceof Error ? err.message : String(err),
              },
              5000,
            );
          })
          .finally(() => {
            setTranscribing(false);
          });
      };
      rec.start(250);
      setRecording(true);
      setElapsed(0);
      timerRef.current = window.setInterval(() => {
        setElapsed((prev) => {
          const next = prev + 1;
          if (next >= MAX_RECORD_SECONDS) {
            stopRecordingAndTranscribe();
          }
          return next;
        });
      }, 1000);
    } catch {
      releaseHardwareMic();
      pushToast(
        {
          tone: "info",
          title: t("Đã huỷ bật micro"),
          body: t("Micro luôn tắt khi chưa được bạn xác nhận."),
        },
        3000,
      );
    }
  };

  const triggerOsDictation = async () => {
    focusTarget();
    try {
      const res = await call<{ started: boolean; cancelled?: boolean; shortcut: string }>(
        "voice.startOsDictation",
        {},
        { quiet: true },
      );
      if (res.cancelled) return;
      focusTarget();
      if (res.started) {
        pushToast(
          {
            tone: "ok",
            title: t("Đã bật đọc chính tả hệ thống ({shortcut})", { shortcut: res.shortcut }),
            body: t("Nói trực tiếp để điền chữ; nói xong bấm dấu X trên thanh micro của hệ thống để ngắt ngay."),
          },
          4500,
        );
      } else {
        pushToast(
          {
            tone: "info",
            title: t("Hãy nhấn {shortcut} để bật đọc chính tả trực tiếp vào ô nhập", { shortcut: res.shortcut }),
          },
          4500,
        );
      }
    } catch (err) {
      pushToast(
        {
          tone: "danger",
          title: t("Không bật được đọc chính tả"),
          body: err instanceof Error ? err.message : String(err),
        },
        4000,
      );
    }
  };

  const handlePrimaryClick = () => {
    if (disabled || transcribing) return;
    if (recording) {
      stopRecordingAndTranscribe();
      return;
    }
    if (mode === "whisper_api") {
      void startWhisperRecording();
    } else {
      void triggerOsDictation();
    }
  };

  const effectiveModeLabel =
    mode === "whisper_api" ? t("Ghi âm chuyển chữ (Whisper API)") : t("Đọc chính tả hệ thống (Win+H · Miễn phí)");

  return (
    <div className={cx("inline-flex items-center", className)}>
      <button
        type="button"
        disabled={disabled || transcribing}
        onClick={handlePrimaryClick}
        aria-label={recording ? t("Dừng ghi âm và chuyển thành chữ") : effectiveModeLabel}
        title={
          recording
            ? t("Bấm để dừng ghi âm, ngắt micro ngay và chuyển thành chữ")
            : `${effectiveModeLabel} · ${t("Luôn hỏi xác nhận trước khi bật micro")}`
        }
        className={cx(
          "inline-flex items-center justify-center gap-1.5 rounded-full font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-45",
          compact ? "h-8 px-2.5 text-xs" : "h-10 px-3 text-sm",
          recording
            ? "animate-pulse bg-danger text-white shadow-sm hover:bg-danger/90"
            : "bg-ink/5 text-ink-2 hover:bg-ink/10 hover:text-ink",
        )}
      >
        {transcribing ? (
          <>
            <Loader2 className="size-4 animate-spin" aria-hidden />
            {!compact && <span>{t("Đang chuyển chữ…")}</span>}
          </>
        ) : recording ? (
          <>
            <Square className="size-3.5 fill-current" aria-hidden />
            <span className="font-mono text-xs">{formatTimer(elapsed)}</span>
          </>
        ) : (
          <>
            <Mic className="size-4" aria-hidden />
            {!compact && <span>{t("Giọng nói")}</span>}
          </>
        )}
      </button>

      {!recording && !transcribing && (
        <Menu
          label={t("Chọn nguồn nhập giọng nói")}
          width={290}
          items={[
            {
              label: t("Đọc chính tả hệ thống (Win+H · Miễn phí)"),
              detail: t("Hỗ trợ Trung & Anh, không cần API Key, tắt thanh là ngắt micro"),
              icon: <Mic className="size-4" />,
              checked: mode === "os_dictation",
              onSelect: () => setMode("os_dictation"),
            },
            {
              label: t("Ghi âm chuyển chữ (Whisper API)"),
              detail:
                whisperAccounts.length > 0
                  ? t("Dùng API Key đã lưu ({alias})", { alias: whisperAccounts[0]!.alias })
                  : t("Cần thêm tài khoản API ChatGPT/OpenAI trong Kho tài khoản"),
              icon: <Mic className="size-4" />,
              checked: mode === "whisper_api",
              disabled: whisperAccounts.length === 0,
              onSelect: () => setMode("whisper_api"),
            },
          ]}
          trigger={(p) => (
            <button
              type="button"
              {...p}
              disabled={disabled}
              aria-label={t("Đổi chế độ nhập giọng nói")}
              title={t("Đổi chế độ nhập giọng nói")}
              className={cx(
                "ml-0.5 inline-flex items-center justify-center rounded-full text-ink-2 hover:bg-ink/8 hover:text-ink disabled:opacity-40",
                compact ? "size-7" : "size-8",
              )}
            >
              <ChevronDown className="size-3.5" aria-hidden />
            </button>
          )}
        />
      )}
    </div>
  );
}

/**
 * Local offline TTS button placed on every AI reply card (never uses the microphone).
 */
export function SpeakReplyButton({
  id,
  text,
  compact = false,
  className,
}: {
  id: string;
  text: string;
  compact?: boolean;
  className?: string;
}) {
  const playingId = usePlayingSpeechId();
  if (!text.trim() || !speechController.isSupported()) return null;
  const active = playingId === id;
  return (
    <button
      type="button"
      onClick={() => speechController.toggle(id, text)}
      aria-pressed={active}
      title={active ? t("Dừng đọc câu trả lời") : t("Đọc to câu trả lời bằng giọng nói trên máy")}
      className={cx(
        "inline-flex items-center gap-1 rounded-full font-medium transition-colors",
        compact ? "px-2 py-0.5 text-[11px]" : "h-8 px-2.5 text-xs",
        active
          ? "border border-accent/45 bg-accent-soft text-accent-ink hover:bg-accent-soft/80"
          : "text-ink-2 hover:bg-ink/8 hover:text-ink",
        className,
      )}
    >
      {active ? <Square className="size-3 fill-current" aria-hidden /> : <Volume2 className="size-3.5" aria-hidden />}
      <span>{active ? t("Dừng đọc") : t("Đọc to")}</span>
    </button>
  );
}

/**
 * Optional Auto-Speak toggle for newly arriving AI replies (OFF by default).
 */
export function AutoSpeakToggle({ compact = false, className }: { compact?: boolean; className?: string }) {
  const [autoSpeak, setAutoSpeak] = useAutoSpeakReplies();
  if (!speechController.isSupported()) return null;
  return (
    <button
      type="button"
      aria-pressed={autoSpeak}
      onClick={() => setAutoSpeak(!autoSpeak)}
      title={
        autoSpeak
          ? t("Đang bật tự động đọc câu trả lời mới — bấm để tắt")
          : t("Tự động đọc to khi nhân viên trả lời (mặc định tắt)")
      }
      className={cx(
        "inline-flex items-center gap-1 rounded-full border font-medium transition-colors",
        compact ? "h-7 px-2 text-[11px]" : "h-9 px-2.5 text-xs",
        autoSpeak
          ? "border-accent/45 bg-accent-soft text-accent-ink hover:bg-accent-soft/80"
          : "border-line bg-ink/4 text-ink-2 hover:bg-ink/8 hover:text-ink",
        className,
      )}
    >
      {autoSpeak ? <Volume2 className="size-3.5" aria-hidden /> : <VolumeX className="size-3.5" aria-hidden />}
      <span>{autoSpeak ? t("Tự đọc: Bật") : t("Tự đọc")}</span>
    </button>
  );
}
