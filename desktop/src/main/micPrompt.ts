import { dialog, systemPreferences, type BrowserWindow, type WebContents } from "electron";
import { t } from "../shared/i18n";

/** Short cooldown after explicit Deny so a site's auto-retry loop cannot spam dialogs. */
const DENY_COOLDOWN_MS = 1500;

function formatSafeOrigin(rawUrl: string): string {
  try {
    return new URL(rawUrl).origin;
  } catch {
    return rawUrl || "https://";
  }
}

/**
 * Build 6.10 (v1.0.15) — Session-scoped, opt-in-every-time microphone guard for visible Electron windows.
 *
 * Security invariants:
 * - Microphone is OFF by default every time a window opens (in-memory only; never persisted to disk).
 * - Before any visible window can capture audio, a native confirmation dialog asks the user with
 *   "Deny (Default)" as the default & cancel button.
 * - Simultaneous `getUserMedia` calls coalesce onto one dialog so prompts never stack.
 * - Closing, hiding, or navigating away immediately revokes the grant, restores the title, mutes audio,
 *   locks WebRTC back to `disable_non_proxied_udp`, and (for reused hidden windows) reloads the page when
 *   mic was active so Chromium releases the OS microphone hardware handle immediately.
 */
export class SessionMicGuard {
  private granted = new Set<number>();
  private inFlight = new Map<number, Promise<boolean>>();
  private denyUntil = new Map<number, number>();
  private baseTitles = new Map<number, string>();

  isGranted(wc: WebContents): boolean {
    return this.granted.has(wc.id);
  }

  confirm(win: BrowserWindow, label: string, originUrl: string): Promise<boolean> {
    if (win.isDestroyed() || !win.isVisible()) return Promise.resolve(false);
    const id = win.webContents.id;
    if (this.granted.has(id)) return Promise.resolve(true);
    if ((this.denyUntil.get(id) ?? 0) > Date.now()) return Promise.resolve(false);
    const pending = this.inFlight.get(id);
    if (pending) return pending;

    const task = (async (): Promise<boolean> => {
      try {
        const origin = formatSafeOrigin(originUrl);
        const res = await dialog.showMessageBox(win, {
          type: "question",
          buttons: [
            t("Từ chối (mặc định)"),
            t("Chỉ cho phép trong lần mở cửa sổ này"),
          ],
          defaultId: 0,
          cancelId: 0,
          noLink: true,
          title: t("Xác nhận quyền micro"),
          message: t("Cho phép “{label}” dùng micro để trò chuyện giọng nói?", { label }),
          detail: t(
            "Nguồn: {origin}\nQuyền micro mặc định luôn tắt để bảo vệ quyền riêng tư. Nếu bạn đồng ý, quyền sẽ tự động thu hồi và ngắt micro ngay khi đóng hoặc ẩn cửa sổ này.",
            { origin },
          ),
        });
        if (win.isDestroyed() || !win.isVisible() || res.response !== 1) {
          this.denyUntil.set(id, Date.now() + DENY_COOLDOWN_MS);
          return false;
        }
        if (process.platform === "darwin" && typeof systemPreferences.askForMediaAccess === "function") {
          const osGranted = await systemPreferences.askForMediaAccess("microphone").catch(() => false);
          if (!osGranted) return false;
        }
        if (win.isDestroyed() || !win.isVisible()) return false;
        this.granted.add(id);
        this.denyUntil.delete(id);
        const curTitle = win.getTitle();
        if (!this.baseTitles.has(id)) {
          this.baseTitles.set(id, curTitle);
        }
        const base = this.baseTitles.get(id) ?? curTitle;
        win.setTitle(`🎙 ${base} · ${t("Micro đang bật")}`);
        return true;
      } catch {
        return false;
      } finally {
        this.inFlight.delete(id);
      }
    })();

    this.inFlight.set(id, task);
    return task;
  }

  /**
   * Immediately revokes microphone permission for a window.
   * When `reloadIfActive` is true and microphone had been granted in this window, reloads the webContents
   * so Chromium immediately tears down any live MediaStreamTrack and releases the OS mic hardware.
   */
  revoke(
    win: BrowserWindow | undefined,
    opts?: { mute?: boolean; lockWebrtc?: boolean; reloadIfActive?: boolean },
  ): boolean {
    if (!win || win.isDestroyed()) return false;
    const wc = win.webContents;
    const id = wc.id;
    const wasGranted = this.granted.delete(id);
    this.denyUntil.delete(id);
    const base = this.baseTitles.get(id);
    if (base !== undefined) {
      this.baseTitles.delete(id);
      win.setTitle(base);
    }
    if (opts?.mute) wc.setAudioMuted(true);
    if (opts?.lockWebrtc) wc.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
    if (wasGranted && opts?.reloadIfActive) {
      try {
        wc.reload();
      } catch {
        /* ignore reload error if page is tearing down */
      }
    }
    return wasGranted;
  }

  forget(wcId: number): void {
    this.granted.delete(wcId);
    this.inFlight.delete(wcId);
    this.denyUntil.delete(wcId);
    this.baseTitles.delete(wcId);
  }
}
