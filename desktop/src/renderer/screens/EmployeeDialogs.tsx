import { AlertTriangle, Check, CircleAlert, FileArchive, RotateCcw, Send, Undo2, UserPlus } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { BRAND } from "@shared/brand";
import { EMPLOYEE_DESCRIPTION_MAX, EMPLOYEE_NAME_MAX, HANDLE_MAX, validateDescription, validateEmployeeName, validateHandle } from "@shared/employee/identity";
import { APPLY_MODE_LABEL, SKIP_REASON_LABEL, type ApplyMode } from "@shared/employee/plan";
import { TASK_PROMPT_MAX, TASK_TITLE_MAX, validateTaskInput } from "@shared/employee/tasks";
import { SWAP_STEPS, type EmployeeView, type Swap, type Task } from "@shared/employee/types";
import type { SwapPreview } from "@shared/employee/views";
import { formatNumber } from "@shared/format";
import { t, tc } from "@shared/i18n";
import { Band, ProgressBar, Select, TextArea } from "../components/EmployeeBits";
import { Dialog } from "../components/Overlay";
import { Button, Field, Segmented, Spinner, TextInput } from "../components/ui";
import { call } from "../lib/api";
import { charCount, formatSpan, useEmployee, useEmployees, useLooseAccounts } from "../lib/employees";
import { navigate } from "../lib/router";
import { pushToast } from "../lib/store";
import { AVATARS, cx } from "../lib/ui";
import { AvatarPicker } from "./Accounts";

// Build 4.0 S1a (create), S3 (give a task), S6/S6a (change of account) and the edit / delete dialogs of an employee.
// Every rule is checked again by main; what is checked here only lets the form say what is wrong next to the field.

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

// ---------------------------------------------------------------- S1a — create

export type CreateSource = "account" | "zip" | "none";

export function CreateEmployeeDialog({
  open,
  source: initial,
  onCreated,
  onClose,
}: {
  open: boolean;
  source: CreateSource;
  onCreated?: (emp: EmployeeView) => void;
  onClose: () => void;
}) {
  const employees = useEmployees();
  const loose = useLooseAccounts();
  const [source, setSource] = useState<CreateSource>(initial);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [avatar, setAvatar] = useState(0);
  const [accountId, setAccountId] = useState("");
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!open) return;
    setSource(initial);
    setName("");
    setDescription("");
    setAvatar(employees.length % AVATARS.length);
    setAccountId("");
    setTouched(false);
    setBusy(false);
    setError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const zip = source === "zip";
  const nameCheck = validateEmployeeName(name, employees.map((e) => e.name));
  const descCheck = validateDescription(description);
  // A package brings its own name: typing one here is only needed when that name is taken.
  const nameOk = zip && !name.trim() ? true : nameCheck.ok;
  const chosen = loose.some((a) => a.id === accountId) ? accountId : (loose[0]?.id ?? "");
  const canSubmit = nameOk && (zip || descCheck.ok) && (source !== "account" || !!chosen);
  const taken = t("Tên đã có");
  const nameError = touched && !nameOk && !nameCheck.ok ? t(nameCheck.reason) : zip && error === taken ? t("Tên trong gói đã có — đặt tên khác ở đây rồi chọn lại tệp") : null;

  const submit = async () => {
    setTouched(true);
    setError(null);
    if (!canSubmit || busy) return;
    setBusy(true);
    try {
      const e = zip
        ? await call<EmployeeView | null>("employee.importZip", name.trim() ? { name } : {}, { quiet: true })
        : await call<EmployeeView>("employee.create", { name, description, avatar, ...(source === "account" ? { accountId: chosen } : {}) }, { quiet: true });
      if (!e) return; // the file dialog was closed without a choice
      pushToast({ tone: "ok", title: zip ? t("Đã nhập nhân viên {name}", { name: e.name }) : t("Đã tạo nhân viên {name}", { name: e.name }) }, 3500);
      onClose();
      if (onCreated) onCreated(e);
      else navigate(`/employees/${e.id}`);
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={busy ? () => undefined : onClose}
      dismissable={!busy}
      title={t("Tạo nhân viên")}
      width={560}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            {t("Huỷ")}
          </Button>
          <Button variant="primary" icon={zip ? <FileArchive className="size-4" /> : <UserPlus className="size-4" />} onClick={() => void submit()} loading={busy} disabled={source === "account" && !chosen}>
            {zip ? t("Chọn tệp ZIP") : source === "account" && busy ? t("Đang đọc hồ sơ…") : t("Tạo nhân viên")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-1.5">
          <span className="text-sm font-medium text-ink">{t("Hồ sơ lấy từ đâu")}</span>
          <div>
            <Segmented<CreateSource>
              label={t("Hồ sơ lấy từ đâu")}
              value={source}
              onChange={(v) => {
                setSource(v);
                setError(null);
              }}
              options={[
                { value: "account", label: t("Tài khoản rời") },
                { value: "zip", label: t("Tệp ZIP") },
                { value: "none", label: t("Chưa gắn") },
              ]}
            />
          </div>
        </div>
        {source === "account" &&
          (loose.length > 0 ? (
            <Field label={t("Tài khoản rời")} htmlFor="emp-account" hint={t("App chỉ đọc hồ sơ đang có trên tài khoản này về máy, không ghi gì lên Muse.")}>
              <Select id="emp-account" value={chosen} onChange={(e) => setAccountId(e.target.value)}>
                {loose.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.alias}
                  </option>
                ))}
              </Select>
            </Field>
          ) : (
            <Band
              tone="attention"
              actions={
                <Button
                  size="sm"
                  onClick={() => {
                    onClose();
                    navigate("/accounts");
                  }}
                >
                  {t("Mở trang Tài khoản")}
                </Button>
              }
            >
              {t("Chưa có tài khoản rời nào sẵn sàng. Tài khoản rời là tài khoản đã đăng nhập, còn lượt và chưa gắn nhân viên nào.")}
            </Band>
          ))}
        {zip && <p className="text-sm leading-relaxed text-ink-2">{t("Bấm “Chọn tệp ZIP” rồi chọn gói đã xuất từ {app}. Nhân viên mới chưa gắn tài khoản; để trống tên thì lấy tên trong gói.", { app: BRAND.name })}</p>}
        {source === "none" && <p className="text-sm leading-relaxed text-ink-2">{t("Nhân viên bắt đầu với hồ sơ trống. Bạn gắn tài khoản sau ở trang của nhân viên.")}</p>}
        {!zip && <AvatarPicker value={avatar} onChange={setAvatar} />}
        <Field label={zip ? t("Tên (tuỳ chọn)") : t("Tên nhân viên")} htmlFor="emp-name" error={nameError}>
          <TextInput
            id="emp-name"
            value={name}
            maxLength={EMPLOYEE_NAME_MAX + 8}
            invalid={!!nameError}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void submit();
            }}
            autoComplete="off"
            data-autofocus
          />
        </Field>
        {!zip && (
          <Field label={t("Mô tả")} htmlFor="emp-desc" hint={t("Nhân viên này làm việc gì — agent đọc dòng này để chọn đúng người.")} error={touched && !descCheck.ok ? t(descCheck.reason) : null}>
            <TextArea id="emp-desc" rows={2} value={description} maxLength={EMPLOYEE_DESCRIPTION_MAX + 20} invalid={touched && !descCheck.ok} onChange={(e) => setDescription(e.target.value)} />
          </Field>
        )}
        {error && !(zip && error === taken) && (
          <p role="alert" className="text-sm text-danger-ink">
            {error}
          </p>
        )}
      </div>
    </Dialog>
  );
}

// ---------------------------------------------------------------- edit

export function EditEmployeeDialog({ employee: e, onClose }: { employee: EmployeeView; onClose: () => void }) {
  const employees = useEmployees();
  const [name, setName] = useState(e.name);
  const [handle, setHandle] = useState(e.handle);
  const [description, setDescription] = useState(e.description);
  const [avatar, setAvatar] = useState(e.avatar % AVATARS.length);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const others = employees.filter((x) => x.id !== e.id);
  const nameCheck = validateEmployeeName(name, others.map((x) => x.name));
  const handleCheck = validateHandle(handle, others.map((x) => x.handle));
  const descCheck = validateDescription(description);
  const ok = nameCheck.ok && handleCheck.ok && descCheck.ok;
  const save = async () => {
    if (!ok || busy) return;
    setBusy(true);
    setError(null);
    try {
      await call("employee.update", { id: e.id, name, handle, description, avatar }, { quiet: true });
      pushToast({ tone: "ok", title: t("Đã lưu") }, 2500);
      onClose();
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open
      onClose={onClose}
      title={t("Sửa thông tin nhân viên")}
      width={560}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t("Huỷ")}
          </Button>
          <Button variant="primary" onClick={() => void save()} loading={busy} disabled={!ok}>
            {t("Lưu")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <AvatarPicker value={avatar} onChange={setAvatar} />
        <Field label={t("Tên nhân viên")} htmlFor="edit-emp-name" error={!nameCheck.ok ? t(nameCheck.reason) : null}>
          <TextInput id="edit-emp-name" value={name} maxLength={EMPLOYEE_NAME_MAX + 8} invalid={!nameCheck.ok} onChange={(ev) => setName(ev.target.value)} autoComplete="off" data-autofocus />
        </Field>
        <Field label={t("Tên gọi cho agent")} htmlFor="edit-emp-handle" hint={t("Agent gọi nhân viên bằng tên này. Đổi rồi thì tên cũ không còn trỏ tới ai.")} error={!handleCheck.ok ? t(handleCheck.reason) : null}>
          <TextInput id="edit-emp-handle" className="font-mono" value={handle} maxLength={HANDLE_MAX + 8} invalid={!handleCheck.ok} onChange={(ev) => setHandle(ev.target.value)} autoComplete="off" spellCheck={false} />
        </Field>
        <Field label={t("Mô tả")} htmlFor="edit-emp-desc" error={!descCheck.ok ? t(descCheck.reason) : null}>
          <TextArea id="edit-emp-desc" rows={3} value={description} maxLength={EMPLOYEE_DESCRIPTION_MAX + 20} invalid={!descCheck.ok} onChange={(ev) => setDescription(ev.target.value)} />
        </Field>
        {error && (
          <p role="alert" className="text-sm text-danger-ink">
            {error}
          </p>
        )}
      </div>
    </Dialog>
  );
}

// ---------------------------------------------------------------- delete (AC-EMP-05)

export function RemoveEmployeeDialog({ employee: e, onClose, onRemoved }: { employee: EmployeeView; onClose: () => void; onRemoved: () => void }) {
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ok = typed.trim() === e.name;
  const run = async () => {
    if (!ok || busy) return;
    setBusy(true);
    setError(null);
    try {
      await call("employee.remove", { id: e.id, confirmName: typed.trim() }, { quiet: true });
      pushToast({ tone: "ok", title: t("Đã xoá nhân viên {name}", { name: e.name }) }, 3500);
      onRemoved();
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open
      onClose={onClose}
      title={t("Xoá nhân viên {name}?", { name: e.name })}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t("Không")}
          </Button>
          <Button variant="danger" onClick={() => void run()} loading={busy} disabled={!ok}>
            {t("Xoá nhân viên")}
          </Button>
        </>
      }
    >
      <div className="space-y-3 leading-relaxed">
        <p>{t("Hồ sơ và mọi bản sao lưu của nhân viên này ở máy sẽ bị xoá. Không xoá gì trên Muse.")}</p>
        {e.accountAlias && <p>{t("Tài khoản {alias} trở thành tài khoản rời.", { alias: e.accountAlias })}</p>}
        <p>{t("Việc chưa bắt đầu sẽ bị huỷ; việc đã xong vẫn còn trong danh sách việc, kèm tên nhân viên.")}</p>
        {e.runningTasks > 0 && <Band tone="attention">{t("Nhân viên đang chạy {n} việc — chờ xong hoặc huỷ các việc đó trước khi xoá.", { n: e.runningTasks })}</Band>}
        <Field label={t("Gõ “{name}” để xác nhận", { name: e.name })} htmlFor="rm-emp-name">
          <TextInput id="rm-emp-name" value={typed} onChange={(ev) => setTyped(ev.target.value)} autoComplete="off" data-autofocus />
        </Field>
        {typed && !ok && <p className="text-sm text-danger-ink">{t("Tên chưa khớp")}</p>}
        {error && (
          <p role="alert" className="text-sm text-danger-ink">
            {error}
          </p>
        )}
      </div>
    </Dialog>
  );
}

// ---------------------------------------------------------------- S3 — give a task

export function AssignTaskDialog({ open, employeeId, onClose }: { open: boolean; /** Fixed when opened from an employee's page. */ employeeId?: string; onClose: () => void }) {
  const employees = useEmployees();
  const [autonomous, setAutonomous] = useState(false);
  const [who, setWho] = useState(employeeId ?? "");
  const [title, setTitle] = useState("");
  const [prompt, setPrompt] = useState("");
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // One id for what is on the form: a double click (or a second try of the same text) is one task, not two (AC-TSK-07).
  const [requestId, setRequestId] = useState("");
  useEffect(() => {
    if (!open) return;
    setAutonomous(false);
    setWho(employeeId ?? employees[0]?.id ?? "");
    setTitle("");
    setPrompt("");
    setTouched(false);
    setBusy(false);
    setError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  useEffect(() => {
    if (open) setRequestId(crypto.randomUUID());
  }, [open, who, title, prompt, autonomous]);

  const target = employees.find((e) => e.id === who) ?? null;
  const check = validateTaskInput({ prompt, title: title.trim() ? title : undefined });
  const chars = charCount(prompt.trim());
  const submit = async () => {
    setTouched(true);
    if (!check.ok || !target || busy) return;
    setBusy(true);
    setError(null);
    try {
      const task = await call<Task>("task.assign", { employee: target.id, prompt, autonomous, ...(title.trim() ? { title } : {}), clientRequestId: requestId }, { quiet: true });
      pushToast({ tone: "ok", title: t("Đã giao việc {code} cho {name}", { code: task.code, name: target.name }) }, 3500);
      onClose();
      navigate(employeeId ? `/employees/${target.id}/tasks/${task.code}` : `/employees/tasks/${task.code}`);
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      // While the task is on its way the form stays: closed and opened again it would be a new form with a new
      // request id, and the same task could be given twice.
      onClose={busy ? () => undefined : onClose}
      dismissable={!busy}
      title={employeeId && target ? t("Giao việc cho {name}", { name: target.name }) : t("Giao việc")}
      width={640}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            {t("Huỷ")}
          </Button>
          <Button variant="primary" icon={<Send className="size-4" />} onClick={() => void submit()} loading={busy} disabled={!target}>
            {t("Giao việc")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {!employeeId && (
          <Field label={tc("field", "Nhân viên")} htmlFor="task-who">
            <Select id="task-who" value={who} onChange={(e) => setWho(e.target.value)}>
              {employees.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.name}
                </option>
              ))}
            </Select>
          </Field>
        )}
        {target && !target.accountId && <Band tone="attention">{t("{name} chưa có tài khoản — việc vẫn được nhận và sẽ chờ tới khi nhân viên có tài khoản.", { name: target.name })}</Band>}
        {target && target.accountId && target.accountTrouble && (
          <Band tone="attention">{target.accountTrouble === "needs_login" ? t("Tài khoản của {name} cần đăng nhập lại — việc sẽ chờ tài khoản.", { name: target.name }) : t("Tài khoản của {name} đã hết lượt — việc sẽ chờ tài khoản.", { name: target.name })}</Band>
        )}
        <label className="flex items-center gap-2 text-sm text-ink"><input type="checkbox" checked={autonomous} onChange={e => setAutonomous(e.target.checked)} />{t("Tự quyết trong phạm vi việc này (tối đa 6 lượt)")}</label>
        <Field label={t("Tiêu đề (tuỳ chọn)")} htmlFor="task-title" hint={t("Để trống thì lấy dòng đầu của nội dung.")} error={touched && !check.ok && charCount(title.trim()) > TASK_TITLE_MAX ? t(check.reason) : null}>
          <TextInput id="task-title" value={title} maxLength={TASK_TITLE_MAX + 40} onChange={(e) => setTitle(e.target.value)} autoComplete="off" />
        </Field>
        <Field
          label={t("Nội dung việc")}
          htmlFor="task-prompt"
          hint={t("{count}/{max} ký tự · Ctrl+Enter để giao", { count: formatNumber(chars), max: formatNumber(TASK_PROMPT_MAX) })}
          error={touched && !check.ok && charCount(title.trim()) <= TASK_TITLE_MAX ? t(check.reason) : null}
        >
          <TextArea
            id="task-prompt"
            rows={9}
            value={prompt}
            invalid={touched && !check.ok && charCount(title.trim()) <= TASK_TITLE_MAX}
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                e.preventDefault();
                void submit();
              }
            }}
            placeholder={t("Viết việc cần làm như nhắn cho một đồng nghiệp…")}
            data-autofocus
          />
        </Field>
        {error && (
          <p role="alert" className="text-sm text-danger-ink">
            {error}
          </p>
        )}
      </div>
    </Dialog>
  );
}

// ---------------------------------------------------------------- S6 / S6a — change of account

/** The line under a finished or stopped change of account: what was written, deleted, already the same, left alone. */
export function swapCounts(s: Pick<Swap, "written" | "deleted" | "matched" | "kept">): string {
  return t("Ghi {written} · Xoá {deleted} · Đã khớp {matched} · Giữ {kept}", { written: formatNumber(s.written), deleted: formatNumber(s.deleted), matched: formatNumber(s.matched), kept: formatNumber(s.kept) });
}

export function SwapDialog({ employee, preselect, resume, onClose }: { employee: EmployeeView; /** The account a suggestion named (AC-SWP-09). */ preselect?: string | null; /** A change that stopped part-way: the dialog opens on what happened, with “Thử lại” and “Hoàn tác”. */ resume?: Swap | null; onClose: () => void }) {
  const e = useEmployee(employee.id) ?? employee;
  const loose = useLooseAccounts();
  const [to, setTo] = useState(preselect ?? "");
  const [mode, setMode] = useState<ApplyMode>(employee.swapMode);
  const [typed, setTyped] = useState("");
  const [preview, setPreview] = useState<{ key: string; data?: SwapPreview; error?: string } | null>(null);
  const [again, setAgain] = useState(0);
  const [phase, setPhase] = useState<"choose" | "running" | "ended">(resume ? "ended" : "choose");
  const [running, setRunning] = useState<"swap" | "undo">("swap");
  const [target, setTarget] = useState<{ id: string; alias: string } | null>(null);
  const [result, setResult] = useState<Swap | null>(resume ?? null);
  const [failure, setFailure] = useState<string | null>(null);
  const [showDeleted, setShowDeleted] = useState(false);
  const alive = useRef(true);
  useEffect(
    () => () => {
      alive.current = false;
    },
    [],
  );

  const attach = !employee.accountId;
  const chosen = loose.find((a) => a.id === to) ?? loose[0] ?? null;
  const key = chosen ? `${chosen.id}:${mode}` : "";
  useEffect(() => {
    if (phase !== "choose" || !chosen) return;
    let live = true;
    setPreview({ key });
    // The destination is read to say what would change: wait for the choice to settle before asking Muse.
    const timer = setTimeout(() => {
      call<SwapPreview>("employee.previewSwap", { id: employee.id, toAccountId: chosen.id, mode }, { quiet: true }).then(
        (data) => live && setPreview({ key, data }),
        (err: unknown) => live && setPreview({ key, error: errText(err) }),
      );
    }, 250);
    return () => {
      live = false;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, phase, again]);
  useEffect(() => {
    setTyped("");
    setShowDeleted(false);
  }, [key]);

  const pv = preview && preview.key === key ? preview : null;
  const clean = mode === "clean";
  const confirmed = !clean || (!!chosen && typed.trim() === chosen.alias);
  const canStart = !!chosen && !!pv?.data && confirmed;

  const settle = (s: Swap, what: "swap" | "undo") => {
    if (alive.current) {
      setResult(s);
      setPhase("ended");
      return;
    }
    // The dialog was closed while the change ran: say how it ended where the person is now.
    if (s.state === "done") pushToast({ tone: "ok", title: t("{name} đã chuyển sang {alias}", { name: e.name, alias: s.toAlias }), route: `/employees/${employee.id}` }, 6000);
    else if (s.state === "undone") pushToast({ tone: "ok", title: t("Đã hoàn tác lần đổi tài khoản của {name}", { name: e.name }), route: `/employees/${employee.id}` }, 6000);
    else pushToast({ tone: "attention", title: what === "undo" ? t("Hoàn tác chưa xong cho {name}", { name: e.name }) : t("Đổi tài khoản của {name} bị lỗi", { name: e.name }), body: s.error ? t(s.error) : undefined, route: `/employees/${employee.id}` }, 10000);
  };
  const refused = (err: unknown, back: "choose" | "ended") => {
    if (alive.current) {
      setFailure(errText(err));
      setPhase(back);
    } else pushToast({ tone: "attention", title: errText(err), route: `/employees/${employee.id}` }, 10000);
  };

  const start = async () => {
    if (!chosen || !canStart) return;
    setTarget({ id: chosen.id, alias: chosen.alias });
    setRunning("swap");
    setFailure(null);
    setPhase("running");
    try {
      settle(await call<Swap>("employee.swap", { id: employee.id, toAccountId: chosen.id, mode, ...(clean ? { confirmAlias: typed.trim() } : {}) }, { quiet: true }), "swap");
    } catch (err) {
      refused(err, "choose");
    }
  };
  const retry = async (what: "swap" | "undo") => {
    if (!result) return;
    setRunning(what);
    setFailure(null);
    setPhase("running");
    try {
      settle(await call<Swap>(what === "undo" ? "employee.undoSwap" : "employee.retrySwap", { swapId: result.id }, { quiet: true }), what);
    } catch (err) {
      refused(err, "ended");
    }
  };

  const title = attach ? t("Gắn tài khoản cho {name}", { name: e.name }) : t("Đổi tài khoản cho {name}", { name: e.name });
  const step = e.progress?.kind === "swap" ? (e.progress.step ?? 1) : 1;

  let body: React.ReactNode;
  let footer: React.ReactNode;
  if (phase === "choose") {
    footer = (
      <>
        <Button variant="ghost" onClick={onClose}>
          {t("Huỷ")}
        </Button>
        <Button variant={clean ? "danger" : "primary"} onClick={() => void start()} disabled={!canStart}>
          {attach ? t("Bắt đầu gắn") : t("Bắt đầu đổi")}
        </Button>
      </>
    );
    body =
      loose.length === 0 ? (
        <Band
          tone="attention"
          actions={
            <Button
              size="sm"
              onClick={() => {
                onClose();
                navigate("/accounts");
              }}
            >
              {t("Mở trang Tài khoản")}
            </Button>
          }
        >
          {t("Chưa có tài khoản rời nào sẵn sàng. Tài khoản rời là tài khoản đã đăng nhập, còn lượt và chưa gắn nhân viên nào.")}
        </Band>
      ) : (
        <div className="flex flex-col gap-4">
          {failure && <Band tone="danger">{failure}</Band>}
          <Field label={t("Tài khoản đích")} htmlFor="swap-to" hint={attach ? undefined : t("Tài khoản {alias} trở thành tài khoản rời; tệp trên đó không bị đụng.", { alias: e.accountAlias ?? "" })}>
            <Select id="swap-to" value={chosen?.id ?? ""} onChange={(ev) => setTo(ev.target.value)}>
              {loose.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.alias}
                </option>
              ))}
            </Select>
          </Field>
          <div className="flex flex-col gap-1.5">
            <span className="text-sm font-medium text-ink">{t("Cách nạp hồ sơ")}</span>
            <div>
              <Segmented<ApplyMode>
                label={t("Cách nạp hồ sơ")}
                value={mode}
                onChange={setMode}
                options={[
                  { value: "merge", label: t(APPLY_MODE_LABEL.merge) },
                  { value: "clean", label: t(APPLY_MODE_LABEL.clean) },
                ]}
              />
            </div>
            <p className="text-sm leading-relaxed text-ink-2">
              {clean ? t("Tệp bộ nhớ và skill riêng đang có trên tài khoản đích mà hồ sơ không có sẽ bị xoá, rồi hồ sơ của nhân viên được ghi lên.") : t("Hồ sơ của nhân viên được ghi lên tài khoản đích; tệp sẵn có ở đó mà hồ sơ không có thì giữ nguyên.")}
            </p>
          </div>
          <div className="rounded-[12px] bg-ink/4 px-4 py-3 text-sm" aria-live="polite">
            {!pv || (!pv.data && !pv.error) ? (
              <span className="flex items-center gap-2 text-ink-2">
                <Spinner /> {t("Đang đọc tài khoản đích để xem trước…")}
              </span>
            ) : pv.error ? (
              <span className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-danger-ink">{pv.error}</span>
                <Button size="sm" onClick={() => setAgain((n) => n + 1)}>
                  {t("Thử lại")}
                </Button>
              </span>
            ) : (
              pv.data && (
                <div className="flex flex-col gap-1.5">
                  <span className="font-medium text-ink">{t("Xem trước: {counts}", { counts: swapCounts(pv.data) })}</span>
                  {pv.data.skipped.length > 0 && (
                    <span className="text-ink-2">
                      {t("{n} tệp trên tài khoản đích không sao lưu được nên để nguyên:", { n: pv.data.skipped.length })} {pv.data.skipped.slice(0, 3).map((s) => `${s.path} — ${t(SKIP_REASON_LABEL[s.reason])}`).join("; ")}
                      {pv.data.skipped.length > 3 ? "…" : ""}
                    </span>
                  )}
                </div>
              )
            )}
          </div>
          {clean && chosen && pv?.data && (
            <div className="flex flex-col gap-3 rounded-[12px] bg-danger-soft px-4 py-3 text-sm text-ink">
              <p className="flex items-start gap-2 font-medium">
                <AlertTriangle className="mt-0.5 size-4 shrink-0 text-danger-ink" aria-hidden />
                {t("Làm sạch tài khoản {alias}: {n} tệp trên tài khoản này sẽ bị xoá.", { alias: chosen.alias, n: formatNumber(pv.data.deleted) })}
              </p>
              <p className="leading-relaxed">{t("Hội thoại cũ của tài khoản này không xoá được từ app; muốn xoá hết, dùng nút Reset trong Settings › Data controls của Muse.")}</p>
              {pv.data.deletePaths.length > 0 && (
                <div>
                  <button type="button" className="text-sm font-semibold text-accent-ink hover:underline" aria-expanded={showDeleted} onClick={() => setShowDeleted((s) => !s)}>
                    {showDeleted ? t("Ẩn danh sách tệp sẽ xoá") : t("Xem {n} tệp sẽ xoá", { n: formatNumber(pv.data.deletePaths.length) })}
                  </button>
                  {showDeleted && (
                    <ul className="scroll-area mt-2 max-h-40 space-y-0.5 font-mono text-xs text-ink-2" data-selectable>
                      {pv.data.deletePaths.map((p) => (
                        <li key={p} className="break-all">
                          {p}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
              <Field label={t("Gõ “{alias}” để xác nhận", { alias: chosen.alias })} htmlFor="swap-confirm">
                <TextInput id="swap-confirm" value={typed} onChange={(ev) => setTyped(ev.target.value)} autoComplete="off" />
              </Field>
              {typed && !confirmed && <p className="text-sm text-danger-ink">{t("Tên chưa khớp")}</p>}
            </div>
          )}
        </div>
      );
  } else if (phase === "running") {
    footer = (
      <Button variant="ghost" onClick={onClose}>
        {t("Ẩn — việc đổi vẫn chạy")}
      </Button>
    );
    body =
      running === "undo" ? (
        <p className="flex items-center gap-2">
          <Spinner /> {t("Đang đưa tài khoản {alias} về như trước khi nạp…", { alias: target?.alias ?? result?.toAlias ?? "" })}
        </p>
      ) : (
        <div className="flex flex-col gap-3">
          <p className="text-ink">{t("Đang chuyển sang {alias}. Đừng tắt app cho tới khi xong.", { alias: target?.alias ?? result?.toAlias ?? "" })}</p>
          <ol className="flex flex-col gap-1.5" aria-label={t("Các bước đổi tài khoản")}>
            {SWAP_STEPS.map((label, i) => {
              const n = i + 1;
              const state = n < step ? "done" : n === step ? "now" : "todo";
              return (
                <li key={label} className={cx("flex items-center gap-2.5 text-sm", state === "todo" ? "text-ink-3" : "text-ink")} aria-current={state === "now" ? "step" : undefined}>
                  <span className={cx("flex size-5 shrink-0 items-center justify-center rounded-full", state === "done" ? "bg-ok text-on-ink" : "bg-ink/8")}>{state === "done" ? <Check className="size-3.5" aria-hidden /> : state === "now" ? <Spinner className="size-3.5" /> : <span className="font-mono text-[10px]">{n}</span>}</span>
                  <span className="flex-1">{t(label)}</span>
                  {state === "now" && e.progress && e.progress.total > 0 && (
                    <span className="font-mono text-xs text-ink-2">
                      {formatNumber(e.progress.done)}/{formatNumber(e.progress.total)}
                    </span>
                  )}
                </li>
              );
            })}
          </ol>
          {e.progress && e.progress.total > 0 && <ProgressBar done={e.progress.done} total={e.progress.total} label={t("Tiến độ bước đang chạy")} />}
        </div>
      );
  } else {
    const s = result;
    const failed = !s || s.state === "failed";
    footer = (
      <>
        {s && failed && (
          <>
            <Button icon={<Undo2 className="size-4" />} onClick={() => void retry("undo")}>
              {t("Hoàn tác")}
            </Button>
            <Button icon={<RotateCcw className="size-4" />} onClick={() => void retry("swap")}>
              {t("Thử lại")}
            </Button>
          </>
        )}
        <Button variant="primary" onClick={onClose} data-autofocus>
          {t("Đóng")}
        </Button>
      </>
    );
    body = !s ? null : s.state === "done" ? (
      <div className="flex flex-col gap-2">
        <p className="flex items-center gap-2 font-medium text-ink">
          <span className="flex size-5 items-center justify-center rounded-full bg-ok text-on-ink">
            <Check className="size-3.5" aria-hidden />
          </span>
          {t("{name} đã chuyển sang {alias}", { name: e.name, alias: s.toAlias })}
        </p>
        <p>{swapCounts(s)}</p>
        {s.sourceAgeMs !== null && <p>{t("Tài khoản cũ không đọc được lần cuối, nên hồ sơ đã nạp là bản sao lưu cách đây {age}.", { age: formatSpan(s.sourceAgeMs) })}</p>}
      </div>
    ) : s.state === "undone" ? (
      <p className="text-ink">{t("Đã hoàn tác: tài khoản {alias} trở về như trước khi nạp, {name} ở lại tài khoản cũ.", { alias: s.toAlias, name: e.name })}</p>
    ) : (
      <div className="flex flex-col gap-3">
        {failure && <Band tone="danger">{failure}</Band>}
        <p className="flex items-start gap-2 font-medium text-ink">
          <CircleAlert className="mt-0.5 size-4 shrink-0 text-danger-ink" aria-hidden />
          {t("Dừng ở bước {step}/7 — {label}", { step: s.step, label: t(SWAP_STEPS[Math.min(SWAP_STEPS.length, Math.max(1, s.step)) - 1]) })}
        </p>
        {s.error && <p className="text-danger-ink">{t(s.error)}</p>}
        {s.errorPath && (
          <p className="break-all font-mono text-sm" data-selectable>
            {s.errorPath}
          </p>
        )}
        <p className="leading-relaxed">{t("“Thử lại” lập lại kế hoạch, ghi và đọc lại theo đúng thứ tự. “Hoàn tác” đưa tài khoản đích về như trước khi nạp; nhân viên ở lại tài khoản cũ.")}</p>
      </div>
    );
  }

  return (
    <Dialog open onClose={onClose} title={title} width={600} footer={footer}>
      {body}
    </Dialog>
  );
}
