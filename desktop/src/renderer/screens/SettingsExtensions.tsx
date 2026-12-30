import { AlertTriangle, ExternalLink, FolderPlus, Puzzle, RefreshCw, Settings2, ShieldAlert, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import type { BrowserExtensionView, ExtensionScope } from "@shared/browserExtensions";
import { getLocale } from "@shared/i18n";
import { Band, Select } from "../components/EmployeeBits";
import { Button, Empty, Pill, Spinner, Switch } from "../components/ui";
import { call } from "../lib/api";
import { pushToast } from "../lib/store";

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function BrowserExtensionsSettings() {
  const isZh = getLocale() === "zh";
  const L = (zh: string, en: string) => (isZh ? zh : en);
  const [items, setItems] = useState<BrowserExtensionView[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      const list = await call<BrowserExtensionView[]>("extensions.list", {}, { quiet: true });
      setItems(Array.isArray(list) ? list : []);
    } catch (e) {
      pushToast({ tone: "danger", title: errText(e) }, 4000);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const pickAndAdd = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const res = await call<{ canceled?: boolean; extension?: BrowserExtensionView }>(
        "extensions.pickAndAdd",
        {},
        { quiet: true },
      );
      if (res && !res.canceled && res.extension) {
        pushToast(
          {
            tone: "ok",
            title: L(
              `已添加插件「${res.extension.name}」v${res.extension.version}（打开对应浏览器窗口后即可使用）`,
              `Added extension "${res.extension.name}" v${res.extension.version}`,
            ),
          },
          4000,
        );
        await load();
      }
    } catch (e) {
      pushToast({ tone: "danger", title: errText(e) }, 5000);
    } finally {
      setBusy(false);
    }
  };

  const updateExt = async (id: string, patch: { enabled?: boolean; scope?: ExtensionScope }) => {
    try {
      await call("extensions.update", { id, ...patch }, { quiet: true });
      await load();
    } catch (e) {
      pushToast({ tone: "danger", title: errText(e) }, 4500);
    }
  };

  const removeExt = async (ext: BrowserExtensionView) => {
    try {
      await call("extensions.remove", { id: ext.id }, { quiet: true });
      pushToast({ tone: "info", title: L(`已移除插件「${ext.name}」`, `Removed "${ext.name}"`) }, 2600);
      await load();
    } catch (e) {
      pushToast({ tone: "danger", title: errText(e) }, 4500);
    }
  };

  const openExtUi = async (ext: BrowserExtensionView, page: "popup" | "options") => {
    try {
      await call("extensions.openUi", { id: ext.id, page }, { quiet: true });
    } catch (e) {
      pushToast({ tone: "attention", title: errText(e) }, 4500);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <section className="glass-card rounded-lg p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <h2 className="flex items-center gap-2 text-md font-semibold text-ink">
              <Puzzle className="size-4 text-violet-600" />
              <span>{L("内置浏览器本地 Chrome 插件（Muse / Canva / ChatGPT / Flow）", "Built-in Browser Chrome Extensions (Muse / Canva / ChatGPT / Flow)")}</span>
            </h2>
            <p className="mt-1 text-sm text-ink-2">
              {L(
                "支持加载本地解压版 Chrome 扩展文件夹（含 manifest.json），例如 Canva 精准断行字幕助手等辅助插件。加载后，对应的 Canva / Muse 浏览器窗口顶部会自动出现「插件」菜单栏，可直接一键打开插件弹窗 (Popup) 或设置页 (Options)。",
                "Load local unpacked Chrome extension folders (containing manifest.json) directly into your isolated Muse, Canva, ChatGPT, or Flow browser windows. Loaded windows show a native Extensions top menu to open Popup or Options UIs.",
              )}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Button size="sm" variant="ghost" icon={<RefreshCw className="size-3.5" />} onClick={() => void load()}>
              {L("刷新", "Refresh")}
            </Button>
            <Button size="sm" variant="primary" icon={<FolderPlus className="size-4" />} loading={busy} onClick={() => void pickAndAdd()}>
              {L("添加本地插件文件夹…", "Add Unpacked Extension…")}
            </Button>
          </div>
        </div>

        <div className="mt-3">
          <Band tone="attention" icon={<ShieldAlert className="size-4 text-attention-ink" />}>
            <span className="font-semibold">{L("安全提示：", "Security Note: ")}</span>
            {L(
              "浏览器插件可在匹配网站内读取页面内容，请只添加您完全信任的开源或团队内部插件；可按需将作用范围设为「仅 Canva」或「仅 Muse」，避免跨平台误注入。若个别重度插件依赖 Chrome 侧边栏，也可在节点属性里切换「本机 Chrome CDP」打开。",
              "Extensions can inspect pages on their permitted hosts. Only add extensions you fully trust, and narrow the scope (e.g. Canva Only or Muse Only) to keep sessions cleanly isolated.",
            )}
          </Band>
        </div>
      </section>

      <section className="glass-card rounded-lg p-5">
        {loading ? (
          <div className="flex justify-center py-8">
            <Spinner />
          </div>
        ) : items.length === 0 ? (
          <Empty
            icon={<Puzzle className="size-6" />}
            title={L("尚未添加任何本地浏览器插件", "No local Chrome extensions added yet")}
            body={L(
              "点击右上角「添加本地插件文件夹…」，选择包含 manifest.json 的解压插件目录（如 Canva 字幕断行助手），软件会自动识别适用范围并在打开浏览器窗口时挂载。",
              "Click Add Unpacked Extension above and select any folder containing manifest.json. New-muse automatically suggests the right scope and loads it into matching browser windows.",
            )}
          />
        ) : (
          <div className="flex flex-col gap-3">
            {items.map((ext) => (
              <div
                key={ext.id}
                className="flex flex-col gap-2.5 rounded-xl border border-line bg-surface/80 p-3.5"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-bold text-ink">{ext.name}</span>
                      <Pill tone="neutral" className="h-5 px-2 font-mono text-[11px]">
                        v{ext.version} · MV{ext.manifestVersion}
                      </Pill>
                      {!ext.existsOnDisk ? (
                        <Pill tone="danger" className="h-5 px-2 text-[11px]">
                          {L("本地目录已失效", "Folder missing")}
                        </Pill>
                      ) : ext.loadedSessions > 0 ? (
                        <Pill tone="ok" className="h-5 px-2 text-[11px]">
                          {L(`已挂载 ${ext.loadedSessions} 个窗口`, `Active in ${ext.loadedSessions} window(s)`)}
                        </Pill>
                      ) : ext.enabled ? (
                        <Pill tone="neutral" className="h-5 px-2 text-[11px]">
                          {L("待命（打开对应窗口自动加载）", "Ready (loads when window opens)")}
                        </Pill>
                      ) : (
                        <Pill tone="neutral" className="h-5 px-2 text-[11px]">
                          {L("已停用", "Disabled")}
                        </Pill>
                      )}
                    </div>
                    {ext.description && <p className="mt-1 text-xs text-ink-2">{ext.description}</p>}
                    <code className="mt-1 block truncate font-mono text-[11px] text-ink-3" title={ext.dirPath}>
                      {ext.dirPath}
                    </code>
                    {ext.hostPermissions.length > 0 && (
                      <div className="mt-1.5 flex flex-wrap gap-1">
                        {ext.hostPermissions.slice(0, 5).map((h) => (
                          <span key={h} className="rounded bg-ink/6 px-1.5 py-0.5 font-mono text-[10px] text-ink-2">
                            {h}
                          </span>
                        ))}
                        {ext.hostPermissions.length > 5 && (
                          <span className="rounded bg-ink/6 px-1.5 py-0.5 text-[10px] text-ink-3">
                            +{ext.hostPermissions.length - 5}
                          </span>
                        )}
                      </div>
                    )}
                    {ext.lastError && (
                      <div className="mt-1.5 flex items-center gap-1 text-xs text-danger-ink">
                        <AlertTriangle className="size-3.5 shrink-0" />
                        <span>{ext.lastError}</span>
                      </div>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <Select
                      aria-label={L("适用窗口范围", "Target window scope")}
                      value={ext.scope}
                      onChange={(e) => void updateExt(ext.id, { scope: e.target.value as ExtensionScope })}
                      className="h-8 w-auto min-w-[130px] text-xs"
                    >
                      <option value="canva">{L("仅 Canva 窗口", "Canva Only")}</option>
                      <option value="muse">{L("仅 Muse 窗口", "Muse Only")}</option>
                      <option value="external">{L("所有外部平台窗口", "All External Platforms")}</option>
                      <option value="all">{L("全部内置浏览器", "All Browser Windows")}</option>
                    </Select>
                    <Switch
                      label={L("启用插件", "Enable extension")}
                      checked={ext.enabled}
                      onChange={(v) => void updateExt(ext.id, { enabled: v })}
                    />
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line/60 pt-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {ext.popupPath && (
                      <Button
                        size="sm"
                        variant="ghost"
                        icon={<ExternalLink className="size-3.5" />}
                        disabled={!ext.enabled || ext.loadedSessions === 0}
                        title={L("在当前已打开的 Canva/Muse 窗口会话中弹出此插件的 Popup 界面", "Open this extension's Popup UI inside its active window session")}
                        onClick={() => void openExtUi(ext, "popup")}
                      >
                        {L("打开弹窗 (Popup)", "Open Popup")}
                      </Button>
                    )}
                    {ext.optionsPath && (
                      <Button
                        size="sm"
                        variant="ghost"
                        icon={<Settings2 className="size-3.5" />}
                        disabled={!ext.enabled || ext.loadedSessions === 0}
                        onClick={() => void openExtUi(ext, "options")}
                      >
                        {L("打开设置页 (Options)", "Open Options")}
                      </Button>
                    )}
                  </div>
                  <Button size="sm" variant="ghost" icon={<Trash2 className="size-3.5 text-danger-ink" />} onClick={() => void removeExt(ext)}>
                    {L("移除", "Remove")}
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
