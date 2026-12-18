import { ChevronRight } from "lucide-react";
import { forwardRef, useCallback, useEffect, useId, useState, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from "react";
import { AVATARS, cx } from "../lib/ui";

// Build 4.0 P8 — small pieces the employee screens share. Same tokens as the rest of the app (screens.md: no new
// colour, shadow or type).

export function EmployeeAvatar({ avatar, size = 40, className }: { avatar: number; size?: number; className?: string }) {
  return (
    <span className={cx("inline-block shrink-0 overflow-hidden rounded-full bg-surface shadow-sm ring-1 ring-line", className)} style={{ width: size, height: size }} aria-hidden>
      <img src={AVATARS[avatar % AVATARS.length]} alt="" width={size} height={size} draggable={false} className="size-full object-cover" />
    </span>
  );
}

type BandTone = "attention" | "danger" | "accent" | "neutral";
const BAND: Record<BandTone, string> = {
  attention: "bg-attention-soft",
  danger: "bg-danger-soft",
  accent: "bg-accent-soft",
  neutral: "bg-ink/4",
};

/** A strip that says what is going on and offers the one thing to do about it. Errors interrupt, the rest is polite. */
export function Band({ tone, icon, children, actions }: { tone: BandTone; icon?: ReactNode; children: ReactNode; actions?: ReactNode }) {
  return (
    <div role={tone === "danger" ? "alert" : "status"} className={cx("flex flex-wrap items-center gap-x-4 gap-y-2 rounded-[14px] px-4 py-3 text-sm text-ink", BAND[tone])}>
      {icon && <span className="flex shrink-0 items-center">{icon}</span>}
      <div className="min-w-0 flex-1 leading-relaxed">{children}</div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

/** `total` 0 = how much is not known yet. */
export function ProgressBar({ done, total, label }: { done: number; total: number; label: string }) {
  const known = total > 0;
  const pct = known ? Math.min(100, Math.round((done / total) * 100)) : 0;
  return (
    <div role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={known ? total : undefined} aria-valuenow={known ? Math.min(done, total) : undefined} className="h-1.5 w-full overflow-hidden rounded-full bg-ink/8">
      <div className={cx("h-full rounded-full bg-accent transition-[width] duration-300", !known && "w-1/3 animate-pulse")} style={known ? { width: `${pct}%` } : undefined} />
    </div>
  );
}

/** A section that opens and closes; closed sections render nothing, so a long file list costs nothing until asked for. */
export function Disclosure({ title, count, children, defaultOpen = false }: { title: string; count?: ReactNode; children: ReactNode; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  const id = useId();
  return (
    <section className="glass-card rounded-lg">
      <h2>
        <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen((o) => !o)} className="flex w-full items-center gap-2 rounded-lg px-5 py-4 text-left text-md font-semibold text-ink focus-visible:ring-2 focus-visible:ring-accent">
          <ChevronRight className={cx("size-4 shrink-0 text-ink-2 transition-transform duration-150", open && "rotate-90")} aria-hidden />
          <span className="min-w-0 flex-1 truncate">{title}</span>
          {count !== undefined && <span className="font-mono text-sm font-normal text-ink-2">{count}</span>}
        </button>
      </h2>
      {open && (
        <div id={id} className="px-5 pb-5">
          {children}
        </div>
      )}
    </section>
  );
}

export const TextArea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement> & { invalid?: boolean }>(function TextArea({ className, invalid, ...rest }, ref) {
  return (
    <textarea
      ref={ref}
      className={cx(
        "w-full resize-y rounded-[12px] border bg-surface px-3 py-2 text-base leading-6 text-ink placeholder:text-ink-3 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent",
        invalid ? "border-danger" : "border-line-strong",
        className,
      )}
      {...rest}
    />
  );
});

export const Select = forwardRef<HTMLSelectElement, SelectHTMLAttributes<HTMLSelectElement>>(function Select({ className, children, ...rest }, ref) {
  return (
    <select ref={ref} className={cx("h-10 w-full rounded-[12px] border border-line-strong bg-surface px-3 text-base text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-50", className)} {...rest}>
      {children}
    </select>
  );
});

/** The width of an element, followed as it changes; the element itself is returned for a virtual list to scroll. */
export function useMeasure<T extends HTMLElement = HTMLDivElement>(): [(el: T | null) => void, number, T | null] {
  const [el, setEl] = useState<T | null>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    if (!el) return;
    setWidth(el.clientWidth);
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, [el]);
  const ref = useCallback((node: T | null) => setEl(node), []);
  return [ref, width, el];
}

/** Text only a screen reader gets, read out when it changes (screens.md: state changes are announced politely). */
export function LiveNote({ children }: { children: ReactNode }) {
  return (
    <span aria-live="polite" role="status" className="sr-only">
      {children}
    </span>
  );
}
