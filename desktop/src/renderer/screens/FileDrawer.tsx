import { Copy, Pencil, RefreshCw, Save } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { PROFILE_FILE_MAX, PROFILE_GROUP_LABEL, profileGroup } from "@shared/employee/scope";
import { openText, saveText, type TextShape } from "@shared/employee/text";
import type { FileText } from "@shared/employee/views";
import { formatBytes, formatNumber } from "@shared/format";
import { t } from "@shared/i18n";
import { Band, TextArea } from "../components/EmployeeBits";
import { Confirm, Drawer } from "../components/Overlay";
import { Button, Pill, Spinner } from "../components/ui";
import { ApiError, call } from "../lib/api";
import { charCount } from "../lib/employees";
import { useWindowWidth } from "../lib/hooks";
import { pushToast } from "../lib/store";
import { AnswerBody, copyText } from "./ChatResult";

// Build 4.0 S2c — one file of an employee's profile: read it (Markdown is shown formatted), change its words, save.
// A save goes to Muse first and counts only once it reads back identical (AC-PRF-11); the text being typed stays on
// screen whatever happens. The byte-order mark and Windows line ends of the file are kept (shared/employee/text.ts).

/** Above this a Markdown file is shown as plain text: formatting a very long file would freeze the window. */
const RENDER_MAX = 200_000;
const NO_SHAPE: TextShape = { bom: false, crlf: false, mixed: false };

export function FileDrawer({
  employeeId,
  path,
  sha,
  hasAccount,
  edit,
  onClose,
}: {
  employeeId: string;
  path: string | null;
  /** The file's hash in the profile right now; null = the profile has no such file (it is being created). */
  sha: string | null;
  hasAccount: boolean;
  /** Open ready to type (a card's “Sửa”, a file that does not exist yet). */
  edit?: boolean;
  onClose: () => void;
}) {
  const width = Math.min(760, useWindowWidth() - 24);
  const [file, setFile] = useState<FileText | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [editing, setEditing] = useState(false);
  const [body, setBody] = useState("");
  const [shape, setShape] = useState<TextShape>(NO_SHAPE);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<{ message: string; conflict: boolean } | null>(null);
  const [askDiscard, setAskDiscard] = useState(false);
  const req = useRef(0);
  const creating = path !== null && sha === null && file === null;
  const group = path ? profileGroup(path) : null;

  const begin = useCallback((f: FileText | null) => {
    const o = openText(f?.text ?? "");
    setBody(o.body);
    setShape({ bom: o.bom, crlf: o.crlf, mixed: o.mixed });
    setSaveError(null);
    setEditing(true);
  }, []);

  const load = useCallback(
    async (thenEdit: boolean) => {
      if (!path) return;
      const n = ++req.current;
      setLoading(true);
      setLoadError(null);
      try {
        const f = await call<FileText>("employee.readFile", { id: employeeId, path }, { quiet: true });
        if (n !== req.current) return;
        setFile(f);
        if (thenEdit && f.editable && f.text !== null) begin(f);
      } catch (e) {
        if (n !== req.current) return;
        setLoadError((e as Error).message);
      } finally {
        if (n === req.current) setLoading(false);
      }
    },
    [employeeId, path, begin],
  );

  // Opening: read the file, or start an empty one when the profile does not have it yet.
  useEffect(() => {
    req.current++;
    setFile(null);
    setLoadError(null);
    setEditing(false);
    setSaveError(null);
    setAskDiscard(false);
    setSaving(false);
    if (!path) return;
    if (sha === null) begin(null);
    else void load(!!edit);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [employeeId, path]);

  // While only reading, the page follows the profile: a backup that changed the file shows the new text.
  const stale = !!file && sha !== null && sha !== file.sha256;
  useEffect(() => {
    if (stale && !editing && !saving) void load(false);
  }, [stale, editing, saving, load]);

  const original = openText(file?.text ?? "").body;
  const dirty = editing && body !== original;
  const out = saveText(body, shape);
  const bytes = editing ? new TextEncoder().encode(out).length : (file?.size ?? 0);
  const tooBig = bytes > PROFILE_FILE_MAX;

  const save = async () => {
    if (!path || saving || tooBig) return;
    setSaving(true);
    setSaveError(null);
    let saved = false;
    try {
      await call("employee.writeFile", { id: employeeId, path, text: out, baseSha256: file?.sha256 ?? null }, { quiet: true });
      saved = true;
    } catch (e) {
      setSaveError({ message: (e as Error).message, conflict: e instanceof ApiError && e.code === "conflict" });
    } finally {
      setSaving(false);
    }
    if (!saved) return;
    // The write is done and read back: the panel is free again at once (Esc right after “Đã lưu” closes it) and shows
    // what was saved; reading the file again only brings its new hash.
    pushToast({ tone: "ok", title: t("Đã lưu {path}", { path }) }, 3000);
    setFile((f) => (f ? { ...f, text: out, size: bytes } : f));
    setEditing(false);
    void load(false);
  };
  const close = () => {
    if (saving) return;
    if (dirty) setAskDiscard(true);
    else onClose();
  };
  const stopEditing = () => {
    if (creating) onClose();
    else {
      setEditing(false);
      setSaveError(null);
    }
  };

  const text = file?.text ?? null;
  const markdown = !!path && /\.(md|markdown)$/i.test(path) && text !== null && text.length <= RENDER_MAX;
  return (
    <Drawer
      open={path !== null}
      onClose={close}
      width={width}
      floating
      label={path ?? t("Tệp")}
      title={
        <span className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="min-w-0 break-all font-mono text-base">{path}</span>
          {group && <Pill tone="neutral">{t(PROFILE_GROUP_LABEL[group])}</Pill>}
          {creating && <Pill tone="accent">{t("Tệp mới")}</Pill>}
        </span>
      }
      footer={
        editing ? (
          <>
            <Button variant="primary" icon={<Save className="size-4" />} loading={saving} disabled={tooBig || (!dirty && !creating)} onClick={() => void save()}>
              {t("Lưu")}
            </Button>
            <Button variant="ghost" disabled={saving} onClick={() => (dirty ? setAskDiscard(true) : stopEditing())}>
              {t("Huỷ")}
            </Button>
            <span className="ml-auto self-center text-xs text-ink-2" role="status">
              {saving ? (hasAccount ? t("Đang ghi lên Muse và kiểm lại…") : t("Đang lưu…")) : t("{chars} ký tự · {size}", { chars: formatNumber(charCount(body)), size: formatBytes(bytes) })}
            </span>
          </>
        ) : file ? (
          <>
            {file.editable && text !== null && (
              <Button variant="primary" icon={<Pencil className="size-4" />} onClick={() => begin(file)}>
                {t("Sửa")}
              </Button>
            )}
            {text !== null && (
              <Button variant="ghost" icon={<Copy className="size-4" />} onClick={() => copyText(text, t("Đã chép nội dung tệp"))}>
                {t("Chép")}
              </Button>
            )}
            <span className="ml-auto self-center font-mono text-xs text-ink-2">{formatBytes(file.size)}</span>
          </>
        ) : undefined
      }
    >
      {loadError ? (
        <Band
          tone="danger"
          actions={
            <Button size="sm" onClick={() => void load(false)}>
              {t("Thử lại")}
            </Button>
          }
        >
          {loadError}
        </Band>
      ) : editing ? (
        <div className="flex h-full min-h-[320px] flex-col gap-3">
          {saveError && (
            <Band
              tone="danger"
              actions={
                saveError.conflict ? (
                  <>
                    <Button size="sm" icon={<Copy className="size-4" />} onClick={() => copyText(body, t("Đã chép phần đang gõ"))}>
                      {t("Chép phần đang gõ")}
                    </Button>
                    <Button
                      size="sm"
                      icon={<RefreshCw className="size-4" />}
                      onClick={() => {
                        setEditing(false);
                        setSaveError(null);
                        void load(true);
                      }}
                    >
                      {t("Tải lại tệp")}
                    </Button>
                  </>
                ) : undefined
              }
            >
              <span className="font-medium">{t("Chưa lưu được: {reason}", { reason: saveError.message })}</span>
              <span className="block text-ink-2">{t("Phần bạn đang gõ vẫn còn nguyên ở dưới.")}</span>
            </Band>
          )}
          {stale && !saveError && <Band tone="attention">{t("Tệp này vừa đổi sau một lần sao lưu. Lưu lúc này sẽ bị từ chối — chép phần đang gõ rồi tải lại tệp.")}</Band>}
          {shape.mixed && <Band tone="neutral">{t("Tệp trộn hai kiểu xuống dòng; khi lưu, mọi dòng dùng chung một kiểu.")}</Band>}
          {tooBig && <Band tone="danger">{t("Tệp lớn hơn giới hạn {max} của hồ sơ.", { max: formatBytes(PROFILE_FILE_MAX) })}</Band>}
          {creating && !hasAccount && <p className="text-sm text-ink-2">{t("Nhân viên chưa có tài khoản nên tệp được lưu ở máy; nó được nạp lên Muse khi bạn gắn tài khoản.")}</p>}
          <TextArea
            className="min-h-0 flex-1 resize-none font-mono text-sm leading-6"
            value={body}
            onChange={(e) => setBody(e.target.value)}
            readOnly={saving}
            spellCheck={false}
            aria-label={t("Nội dung tệp {path}", { path: path ?? "" })}
            onKeyDown={(e) => {
              if (e.key === "s" && (e.ctrlKey || e.metaKey)) {
                e.preventDefault();
                void save();
              }
            }}
            data-autofocus
          />
        </div>
      ) : !file ? (
        <p className="flex items-center justify-center gap-2 py-10 text-ink-2">
          {loading && <Spinner />} {t("Đang tải")}
        </p>
      ) : text === null ? (
        <p className="py-10 text-center leading-relaxed text-ink-2">{t("Tệp này không phải văn bản nên app không hiện nội dung. Nó vẫn được sao lưu và nạp lại nguyên vẹn.")}</p>
      ) : (
        <div className="flex flex-col gap-3">
          {!file.editable && <Band tone="neutral">{t("Tệp thiết lập chỉ được sao lưu: app không sửa và không nạp lại tệp này.")}</Band>}
          {text.trim() === "" ? (
            <p className="py-8 text-center text-ink-2">{t("Tệp trống")}</p>
          ) : markdown ? (
            <AnswerBody text={openText(text).body} clamp={false} />
          ) : (
            <pre className="whitespace-pre-wrap break-words rounded-[12px] bg-ink/4 px-4 py-3 font-mono text-sm leading-6 text-ink" data-selectable tabIndex={0}>
              {openText(text).body}
            </pre>
          )}
        </div>
      )}
      <Confirm
        open={askDiscard}
        title={t("Bỏ phần đang sửa?")}
        body={t("Những chữ bạn vừa gõ trong tệp này chưa được lưu.")}
        confirmLabel={t("Bỏ thay đổi")}
        cancelLabel={t("Sửa tiếp")}
        danger
        safeFocus
        onCancel={() => setAskDiscard(false)}
        onConfirm={() => {
          setAskDiscard(false);
          onClose();
        }}
      />
    </Drawer>
  );
}
