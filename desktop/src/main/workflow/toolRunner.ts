import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import {
  BROWSER_FIRST_PROVIDERS,
  DEFAULT_TOOL_BASE_URL,
  DEFAULT_TOOL_MODEL,
  DEFAULT_TOOL_WEB_URL,
  resolveBrowserSlotId,
  safeExternalHttpUrl,
  type BrowserBridgeExecuteResult,
  type OpenToolBrowserResult,
  type WorkflowNode,
  type WorkflowRunFile,
  type WorkflowToolMode,
  type WorkflowToolProvider,
} from "../../shared/workflow";

const execFileAsync = promisify(execFile);

const IMAGE_EXT = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif"]);
const VIDEO_EXT = new Set([".mp4", ".webm", ".mov", ".mkv"]);
const AUDIO_EXT = new Set([".mp3", ".wav", ".m4a", ".ogg"]);

export function classifyFileKind(filePath: string): WorkflowRunFile["kind"] {
  const ext = path.extname(filePath).toLowerCase();
  if (IMAGE_EXT.has(ext)) return "image";
  if (VIDEO_EXT.has(ext)) return "video";
  if (AUDIO_EXT.has(ext)) return "audio";
  return "file";
}

function safeFileName(raw: string, fallback: string): string {
  const base = path.basename(String(raw || "")).replace(/[^a-zA-Z0-9._-]+/g, "_");
  return base && base !== "." && base !== ".." ? base.slice(0, 120) : fallback;
}

function mapAspectToSize(aspect: WorkflowNode["config"]["aspectRatio"]): string {
  switch (aspect) {
    case "16:9":
      return "1536x1024";
    case "9:16":
      return "1024x1536";
    case "4:5":
      return "1024x1280";
    default:
      return "1024x1024";
  }
}

function mapAspectToFfmpegScale(aspect: WorkflowNode["config"]["aspectRatio"]): string {
  switch (aspect) {
    case "16:9":
      return "1920:1080";
    case "1:1":
      return "1080:1080";
    case "4:5":
      return "1080:1350";
    default:
      return "1080:1920";
  }
}

export type ToolRunResult =
  | { status: "done"; outputText: string; files: WorkflowRunFile[] }
  | { status: "needs_manual"; message: string; files: WorkflowRunFile[] }
  | { status: "failed"; error: string };

export interface ToolRunnerDeps {
  fetchImpl: typeof fetch;
  makePreviewUrl: (filePath: string) => string;
  now: () => number;
  openBrowser?: (opts: {
    slotId: string;
    title: string;
    url: string;
    mode: "builtin_session" | "local_browser_cdp";
    browserId?: string;
    browserExePath?: string;
    cdpPort?: number;
    promptToCopy?: string;
  }) => Promise<OpenToolBrowserResult>;
  executeBridge?: (
    node: WorkflowNode,
    opts: { action: "open" | "fill_prompt" | "inspect"; url?: string; text?: string },
  ) => Promise<BrowserBridgeExecuteResult>;
}

/**
 * Runs an external Tool/Model Provider node safely:
 * - Secrets come strictly from OS Vault (never persisted in node config or logs).
 * - Outbound URLs pass `safeExternalHttpUrl` (HTTPS or localhost only, no cloud metadata SSRF).
 * - Local FFmpeg uses `execFile` without a shell (zero command injection).
 */
export async function runToolNode(
  node: WorkflowNode,
  inputText: string,
  inputFiles: readonly WorkflowRunFile[],
  secret: string | null,
  outputDir: string,
  deps: ToolRunnerDeps,
): Promise<ToolRunResult> {
  const provider: WorkflowToolProvider = node.config.provider ?? "arena_ai";
  const toolMode: WorkflowToolMode =
    node.config.toolMode ?? (provider === "google_flow" || provider === "colab_bridge" ? "video" : provider === "ffmpeg_compose" ? "compose" : "image");
  const model = (node.config.model || DEFAULT_TOOL_MODEL[provider]).trim();
  const prefix = (node.config.promptPrefix || "").trim();
  const prompt = prefix ? `${prefix}\n\n${inputText}`.trim() : inputText.trim();

  // Persistent built-in session OR user's own local Chrome/Edge via CDP (login-once cookies, never asks AI for passwords)
  const browserMode = node.config.browserMode ?? (BROWSER_FIRST_PROVIDERS.has(provider) ? "builtin_session" : "api");
  if (provider !== "ffmpeg_compose" && (browserMode === "builtin_session" || browserMode === "local_browser_cdp")) {
    const rawUrl = (node.config.toolWebUrl || DEFAULT_TOOL_WEB_URL[provider] || "").trim();
    const safeWeb = safeExternalHttpUrl(rawUrl);
    if (safeWeb && deps.executeBridge) {
      try {
        const res = await deps.executeBridge(node, {
          action: prompt ? "fill_prompt" : "open",
          text: prompt || undefined,
        });
        const label =
          res.mode === "local_browser_cdp"
            ? `CDP :${node.config.cdpPort ?? 9222}`
            : "Cửa sổ đăng nhập tích hợp";
        const fillNote = res.filled
          ? "và đã tự điền lệnh vào ô nhập chính"
          : "và chép sẵn lệnh vào khay nhớ tạm";
        return {
          status: "needs_manual",
          message: `Đã mở ${res.url || safeWeb} qua ${label} ${fillNote} — hoàn tất thao tác trên web rồi đính kèm tệp kết quả tại bảng Duyệt để đi tiếp.`,
          files: [...inputFiles],
        };
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        return {
          status: "needs_manual",
          message: `Không tự mở được trình duyệt (${reason}) — hãy mở ${safeWeb} thủ công rồi đính kèm tệp tại bảng Duyệt.`,
          files: [...inputFiles],
        };
      }
    }
    if (safeWeb && deps.openBrowser) {
      try {
        const opened = await deps.openBrowser({
          slotId: resolveBrowserSlotId(node),
          title: node.config.accountLabel ? `${node.title} (${node.config.accountLabel})` : node.title,
          url: safeWeb,
          mode: browserMode,
          browserId: node.config.browserId,
          browserExePath: node.config.browserExePath,
          cdpPort: node.config.cdpPort,
          promptToCopy: prompt,
        });
        const label =
          opened.mode === "local_browser_cdp"
            ? `${opened.browserName ?? "Browser"} (CDP :${opened.cdpPort ?? 9222})`
            : "Cửa sổ đăng nhập tích hợp";
        return {
          status: "needs_manual",
          message: `Đã mở ${safeWeb} qua ${label} và chép sẵn lệnh vào khay nhớ tạm — hoàn tất tạo trên web rồi đính kèm ảnh/MP4 tại bảng Duyệt để đi tiếp.`,
          files: [...inputFiles],
        };
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        return {
          status: "needs_manual",
          message: `Không tự mở được trình duyệt (${reason}) — hãy mở ${safeWeb} thủ công rồi đính kèm tệp tại bảng Duyệt.`,
          files: [...inputFiles],
        };
      }
    }
    if (BROWSER_FIRST_PROVIDERS.has(provider)) {
      return {
        status: "needs_manual",
        message: safeWeb
          ? `Hãy mở ${safeWeb} trên trình duyệt thành phần, chạy yêu cầu rồi đính kèm tệp kết quả tại bảng Duyệt để đi tiếp.`
          : "Chưa cấu hình URL trang web cho thành phần trình duyệt này — hãy nhập URL https:// trong bảng Thuộc tính.",
        files: [...inputFiles],
      };
    }
  }
  const targetDir = (node.config.outputDir || "").trim() || outputDir;
  fs.mkdirSync(targetDir, { recursive: true });

  const makeFile = (absPath: string): WorkflowRunFile => ({
    path: absPath,
    name: path.basename(absPath),
    kind: classifyFileKind(absPath),
    previewUrl: deps.makePreviewUrl(absPath),
  });

  // 1. OpenAI-compatible (ChatGPT API) & Arena AI API
  if (provider === "openai_compat" || provider === "arena_ai") {
    const rawBase = (node.config.baseUrl || DEFAULT_TOOL_BASE_URL[provider]).trim();
    const baseUrl = safeExternalHttpUrl(rawBase);
    if (!baseUrl) {
      return { status: "failed", error: "Địa chỉ API không hợp lệ (chỉ chấp nhận https:// hoặc localhost)" };
    }
    if (!secret) {
      return {
        status: "needs_manual",
        message:
          provider === "arena_ai"
            ? "Chưa cấu hình Arena API Key — bạn có thể điền khoá ở Thuộc tính nút, hoặc tự tạo trên arena.ai rồi đính kèm tệp tại đây để đi tiếp."
            : "Chưa cấu hình API Key — bạn có thể điền khoá ở Thuộc tính nút, hoặc tự chạy rồi đính kèm kết quả tại đây.",
        files: [...inputFiles],
      };
    }

    if (toolMode === "image") {
      try {
        const res = await deps.fetchImpl(`${baseUrl}/images/generations`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${secret}`,
          },
          body: JSON.stringify({
            model,
            prompt: prompt.slice(0, 4000),
            n: 1,
            size: mapAspectToSize(node.config.aspectRatio),
          }),
        });
        if (!res.ok) {
          const errBody = await res.text().catch(() => "");
          return { status: "failed", error: `API trả lỗi HTTP ${res.status}: ${errBody.slice(0, 240)}` };
        }
        const json = (await res.json()) as { data?: { b64_json?: string; url?: string; revised_prompt?: string }[] };
        const first = json.data?.[0];
        if (!first) return { status: "failed", error: "API không trả về dữ liệu hình ảnh" };

        let imgBuf: Buffer;
        if (first.b64_json) {
          imgBuf = Buffer.from(first.b64_json, "base64");
        } else if (first.url) {
          const safeUrl = safeExternalHttpUrl(first.url);
          if (!safeUrl) return { status: "failed", error: "Liên kết ảnh trả về không hợp lệ" };
          const dl = await deps.fetchImpl(safeUrl);
          if (!dl.ok) return { status: "failed", error: `Không tải được ảnh trả về (HTTP ${dl.status})` };
          imgBuf = Buffer.from(await dl.arrayBuffer());
        } else {
          return { status: "failed", error: "Phản hồi ảnh thiếu cả b64_json lẫn url" };
        }
        const outPath = path.join(targetDir, `img_${deps.now()}_${safeFileName(model, "image")}.png`);
        fs.writeFileSync(outPath, imgBuf);
        const file = makeFile(outPath);
        return {
          status: "done",
          outputText: first.revised_prompt ? `${first.revised_prompt}\n\n[File: ${file.name}]` : `[Image generated via ${model}: ${file.name}]\n${prompt.slice(0, 400)}`,
          files: [file],
        };
      } catch (err) {
        return { status: "failed", error: `Gọi API tạo ảnh thất bại: ${(err as Error).message}` };
      }
    }

    // Text generation via /chat/completions
    try {
      const res = await deps.fetchImpl(`${baseUrl}/chat/completions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${secret}`,
        },
        body: JSON.stringify({
          model,
          messages: [{ role: "user", content: prompt }],
        }),
      });
      if (!res.ok) {
        const errBody = await res.text().catch(() => "");
        return { status: "failed", error: `API trả lỗi HTTP ${res.status}: ${errBody.slice(0, 240)}` };
      }
      const json = (await res.json()) as { choices?: { message?: { content?: string } }[] };
      const text = json.choices?.[0]?.message?.content?.trim() ?? "";
      if (!text) return { status: "failed", error: "API không trả về nội dung văn bản" };
      return { status: "done", outputText: text, files: [...inputFiles] };
    } catch (err) {
      return { status: "failed", error: `Gọi API văn bản thất bại: ${(err as Error).message}` };
    }
  }

  // 2. Google Colab HTTP Bridge (also supports custom Google Flow bridge if baseUrl points to a bridge endpoint)
  if (provider === "colab_bridge" || (provider === "google_flow" && node.config.baseUrl && !node.config.baseUrl.includes("labs.google"))) {
    const rawBase = (node.config.baseUrl || "").trim();
    const baseUrl = safeExternalHttpUrl(rawBase);
    if (!baseUrl) {
      return {
        status: "needs_manual",
        message: "Chưa dán URL cầu nối Colab / Flow (https://*.trycloudflare.com hoặc http://127.0.0.1:8000) — bạn có thể điền ở Thuộc tính nút hoặc đính kèm thành phẩm thủ công.",
        files: [...inputFiles],
      };
    }
    const endpoint = baseUrl.endsWith("/generate") ? baseUrl : `${baseUrl}/generate`;
    const imagesBase64: string[] = [];
    for (const f of inputFiles) {
      if (f.kind !== "image" || imagesBase64.length >= 4) continue;
      try {
        const st = fs.statSync(f.path);
        if (st.isFile() && st.size <= 12 * 1024 * 1024) {
          imagesBase64.push(fs.readFileSync(f.path).toString("base64"));
        }
      } catch {
        /* skip unreadable file */
      }
    }

    try {
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (secret) headers.Authorization = `Bearer ${secret}`;
      const res = await deps.fetchImpl(endpoint, {
        method: "POST",
        headers,
        body: JSON.stringify({
          prompt,
          model,
          aspect_ratio: node.config.aspectRatio ?? "9:16",
          images_base64: imagesBase64,
        }),
      });
      if (!res.ok) {
        const errBody = await res.text().catch(() => "");
        return { status: "failed", error: `Cầu nối trả lỗi HTTP ${res.status}: ${errBody.slice(0, 240)}` };
      }
      const json = (await res.json()) as {
        text?: string;
        files?: { name?: string; mime?: string; base64?: string; url?: string }[];
      };
      const outFiles: WorkflowRunFile[] = [];
      let idx = 1;
      for (const item of json.files ?? []) {
        const ext = item.mime?.includes("mp4") ? ".mp4" : item.mime?.includes("png") ? ".png" : item.mime?.includes("jpeg") ? ".jpg" : ".bin";
        const fname = safeFileName(item.name ?? "", `bridge_${deps.now()}_${idx++}${ext}`);
        const outPath = path.join(targetDir, `${deps.now()}_${fname}`);
        if (item.base64) {
          fs.writeFileSync(outPath, Buffer.from(item.base64, "base64"));
          outFiles.push(makeFile(outPath));
        } else if (item.url) {
          const safeUrl = safeExternalHttpUrl(item.url);
          if (safeUrl) {
            const dl = await deps.fetchImpl(safeUrl);
            if (dl.ok) {
              fs.writeFileSync(outPath, Buffer.from(await dl.arrayBuffer()));
              outFiles.push(makeFile(outPath));
            }
          }
        }
      }
      return {
        status: "done",
        outputText: (json.text || "").trim() || (outFiles.length > 0 ? `[Generated ${outFiles.length} file(s)]` : prompt),
        files: outFiles.length > 0 ? outFiles : [...inputFiles],
      };
    } catch (err) {
      return { status: "failed", error: `Không kết nối được cầu nối Colab / Flow: ${(err as Error).message}` };
    }
  }

  // 3. Google Flow Web mode (when using labs.google directly without a custom HTTP bridge)
  if (provider === "google_flow") {
    return {
      status: "needs_manual",
      message: "Nút Google Flow đang ở chế độ trình duyệt web — hãy tạo video trên labs.google/fx/tools/flow rồi đính kèm tệp MP4 ở bảng Duyệt để tiếp tục luồng.",
      files: [...inputFiles],
    };
  }

  // 4. Local FFmpeg auto-stitch (or external compose webhook)
  if (provider === "ffmpeg_compose") {
    const rawWebhook = (node.config.baseUrl || "").trim();
    if (rawWebhook) {
      const safeUrl = safeExternalHttpUrl(rawWebhook);
      if (!safeUrl) return { status: "failed", error: "Địa chỉ Webhook ghép video không hợp lệ" };
      try {
        const headers: Record<string, string> = { "Content-Type": "application/json" };
        if (secret) headers.Authorization = `Bearer ${secret}`;
        const res = await deps.fetchImpl(safeUrl, {
          method: "POST",
          headers,
          body: JSON.stringify({ prompt, aspect_ratio: node.config.aspectRatio ?? "9:16", files: inputFiles.map((f) => f.path) }),
        });
        if (!res.ok) return { status: "failed", error: `Webhook ghép video trả lỗi HTTP ${res.status}` };
        const json = (await res.json().catch(() => ({}))) as { text?: string; outputPath?: string };
        const files = json.outputPath && fs.existsSync(json.outputPath) ? [makeFile(json.outputPath)] : [...inputFiles];
        return { status: "done", outputText: json.text || `[Composed via webhook]`, files };
      } catch (err) {
        return { status: "failed", error: `Gọi Webhook ghép video thất bại: ${(err as Error).message}` };
      }
    }

    const videos = inputFiles.filter((f) => f.kind === "video" && fs.existsSync(f.path));
    const images = inputFiles.filter((f) => f.kind === "image" && fs.existsSync(f.path));
    if (videos.length === 0 && images.length === 0) {
      return {
        status: "needs_manual",
        message: "Chưa có tệp ảnh hoặc video đầu vào để ghép — hãy đính kèm tệp thành phẩm hoặc hoàn tất bước trước rồi chạy lại.",
        files: [],
      };
    }

    const outPath = path.join(targetDir, `composed_${deps.now()}.mp4`);
    const scale = mapAspectToFfmpegScale(node.config.aspectRatio);
    try {
      if (videos.length >= 2) {
        const listFile = path.join(targetDir, `concat_${deps.now()}.txt`);
        const lines = videos.map((v) => `file '${v.path.replace(/'/g, "'\\''")}'`);
        fs.writeFileSync(listFile, lines.join("\n"), "utf8");
        try {
          await execFileAsync("ffmpeg", ["-y", "-f", "concat", "-safe", "0", "-i", listFile, "-c", "copy", outPath], { timeout: 120_000 });
        } finally {
          fs.rmSync(listFile, { force: true });
        }
      } else if (videos.length === 1) {
        fs.copyFileSync(videos[0]!.path, outPath);
      } else {
        // Turn 1+ generated storyboard images into a clean 3-second-per-frame MP4 preview using FFmpeg
        const listFile = path.join(targetDir, `slides_${deps.now()}.txt`);
        const lines: string[] = [];
        for (const img of images) {
          lines.push(`file '${img.path.replace(/'/g, "'\\''")}'`);
          lines.push("duration 3");
        }
        lines.push(`file '${images[images.length - 1]!.path.replace(/'/g, "'\\''")}'`);
        fs.writeFileSync(listFile, lines.join("\n"), "utf8");
        try {
          await execFileAsync(
            "ffmpeg",
            [
              "-y",
              "-f",
              "concat",
              "-safe",
              "0",
              "-i",
              listFile,
              "-vf",
              `scale=${scale}:force_original_aspect_ratio=decrease,pad=${scale}:(ow-iw)/2:(oh-ih)/2,format=yuv420p`,
              "-r",
              "30",
              "-c:v",
              "libx264",
              outPath,
            ],
            { timeout: 120_000 },
          );
        } finally {
          fs.rmSync(listFile, { force: true });
        }
      }
      const outFile = makeFile(outPath);
      return {
        status: "done",
        outputText: `[Composed MP4 ready: ${outFile.name}]\n${prompt.slice(0, 400)}`,
        files: [outFile],
      };
    } catch (err) {
      return {
        status: "needs_manual",
        message: `Không chạy được FFmpeg cục bộ (${(err as Error).message.slice(0, 120)}) — hãy cài FFmpeg hoặc đính kèm tệp MP4 thủ công tại bước duyệt.`,
        files: [...inputFiles],
      };
    }
  }

  return { status: "failed", error: "Chưa hỗ trợ loại công cụ này" };
}
