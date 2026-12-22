// The portal's components (Figma "02 · Components"), built on the classes in portal.css. Pages use these instead
// of raw markup so every screen matches the approved design. Copy on the components comes from the page.
import { DateInput, TimeInput } from "./pickers";
import { SelectTick, useHold, useSelectable, type ItemSpec } from "./hold";
import { inIphoneApp } from "../lib/inApp";
import { forwardRef, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { deskMotion, nextSlide, pulse } from "../lib/motion";
import { linkProps } from "../lib/router";
import { Icon, type IconName, type IconSize } from "./Icon";

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(" ");

// ---------- Button ----------
type ButtonStyle = "primary" | "secondary" | "ghost" | "danger";
type ButtonProps = Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, "style"> & {
  variant?: ButtonStyle; size?: "md" | "sm"; loading?: boolean; icon?: IconName; iconEnd?: IconName; style?: React.CSSProperties;
};
// Heston (Oct 29): a button that is only words gets an icon, so it reads as clickable. Pass icon (before the words)
// or iconEnd (after); a ghost ButtonLink gets the arrow by itself.
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button({ variant = "secondary", size = "md", loading, icon, iconEnd, className, children, disabled, type = "button", ...rest }, ref) {
  return (
    <button ref={ref} type={type} className={cx("btn", variant !== "secondary" && variant, size === "sm" && "sm", loading && "loading", className)}
      disabled={disabled || loading} aria-busy={loading || undefined} {...rest}>
      {icon && <Icon name={icon} size={size === "sm" ? 16 : 20} />}
      {children}
      {iconEnd && <Icon name={iconEnd} size={size === "sm" ? 14 : 16} className="end" />}
      {loading && <span className="wp-spin" aria-hidden />}
    </button>
  );
});

/** A link that looks like a button (goes through the app's router). */
export function ButtonLink({ to, variant = "secondary", size = "md", icon, iconEnd, children, className }: { to: string; variant?: ButtonStyle; size?: "md" | "sm"; icon?: IconName; iconEnd?: IconName | false; children: React.ReactNode; className?: string }) {
  const end = iconEnd === false ? null : iconEnd ?? (variant === "ghost" && !icon ? "arrow-right" : null);
  return (
    <a {...linkProps(to)} className={cx("btn", variant !== "secondary" && variant, size === "sm" && "sm", className)}>
      {icon && <Icon name={icon} size={size === "sm" ? 16 : 20} />}{children}
      {end && <Icon name={end} size={size === "sm" ? 14 : 16} className="end" />}
    </a>
  );
}

// ---------- Icon button ----------
export const IconButton = forwardRef<HTMLButtonElement, Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, "children"> & { icon: IconName; label: string; touch?: boolean; on?: boolean; bare?: boolean; iconSize?: IconSize }>(
  function IconButton({ icon, label, touch, on, bare, iconSize = 20, className, type = "button", ...rest }, ref) {
    return (
      <button ref={ref} type={type} className={cx("icon-btn", touch && "touch", on && "on", bare && "bare", className)} aria-label={label} title={label} aria-pressed={on === undefined ? undefined : on} {...rest}>
        <Icon name={icon} size={iconSize} />
      </button>
    );
  },
);

// ---------- Fields ----------
export function Field({ label, hint, error, children, className }: { label?: React.ReactNode; hint?: React.ReactNode; error?: React.ReactNode; children: (id: string, describedBy?: string) => React.ReactNode; className?: string }) {
  const id = useId();
  const desc = error || hint ? `${id}-d` : undefined;
  return (
    <div className={cx("wp-field", className)}>
      {label && <label className="wp-field-label" htmlFor={id}>{label}</label>}
      {children(id, desc)}
      {error ? <span id={desc} className="wp-field-error" role="alert">{error}</span> : hint ? <span id={desc} className="wp-field-hint">{hint}</span> : null}
    </div>
  );
}

type InputProps = React.InputHTMLAttributes<HTMLInputElement> & { label?: React.ReactNode; hint?: React.ReactNode; error?: React.ReactNode };
export const TextField = forwardRef<HTMLInputElement, InputProps>(function TextField({ label, hint, error, className, ...rest }, ref) {
  return (
    <Field label={label} hint={hint} error={error} className={className}>
      {(id, d) => {
        // C-092: a day or a time is picked with the site's own pickers
        if (rest.type === "date" || rest.type === "time") {
          const { type, value, onChange, min, max, step, ...more } = rest;
          const Box = type === "date" ? DateInput : TimeInput;
          return <Box ref={ref} id={id} aria-describedby={d} {...more} value={String(value ?? "")} onChange={(e) => onChange?.(e as React.ChangeEvent<HTMLInputElement>)}
            {...(min !== undefined ? { min: String(min) } : {})} {...(max !== undefined ? { max: String(max) } : {})} {...(step !== undefined ? { step: Number(step) } : {})} />;
        }
        return <input ref={ref} id={id} className="input" aria-invalid={error ? true : undefined} aria-describedby={d} {...rest} />;
      }}
    </Field>
  );
});

type AreaProps = React.TextareaHTMLAttributes<HTMLTextAreaElement> & { label?: React.ReactNode; hint?: React.ReactNode; error?: React.ReactNode; compact?: boolean };
export const TextArea = forwardRef<HTMLTextAreaElement, AreaProps>(function TextArea({ label, hint, error, className, compact, rows, ...rest }, ref) {
  return (
    <Field label={label} hint={hint} error={error} className={className}>
      {(id, d) => <textarea ref={ref} id={id} className="input" rows={rows ?? (compact ? 3 : 4)} aria-invalid={error ? true : undefined} aria-describedby={d} {...rest} />}
    </Field>
  );
});

export function Toggle({ checked, onChange, label, disabled }: { checked: boolean; onChange: (on: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <span className="wp-toggle">
      <input type="checkbox" role="switch" checked={checked} disabled={disabled} aria-label={label} onChange={(e) => onChange(e.target.checked)} />
      <span className="track" aria-hidden /><span className="knob" aria-hidden />
    </span>
  );
}

export function Checkbox({ checked, onChange, label, hint, disabled }: { checked: boolean; onChange: (on: boolean) => void; label: React.ReactNode; hint?: React.ReactNode; disabled?: boolean }) {
  return (
    <label className="check" style={{ alignItems: "flex-start" }}>
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span className="box" aria-hidden>{checked && <Icon name="check" size={14} plain style={{ color: "var(--on-accent)", ["--icon-ground" as string]: "var(--accent)" }} />}</span>
      <span style={{ display: "grid", gap: 2 }}>
        <span>{label}</span>
        {hint && <span className="wp-small" style={{ fontWeight: 400 }}>{hint}</span>}
      </span>
    </label>
  );
}

// ---------- Tabs ----------
export type TabItem<K extends string> = { key: K; label: React.ReactNode; count?: number | string };
/** Underline tabs (Tab). */
export function Tabs<K extends string>({ items, value, onChange, label }: { items: TabItem<K>[]; value: K; onChange: (k: K) => void; label: string }) {
  return (
    <div className="wp-utabs" role="tablist" aria-label={label}>
      {items.map((t) => (
        <button key={t.key} role="tab" type="button" className="wp-utab" aria-selected={value === t.key} onClick={() => onChange(t.key)}>
          {t.label}{t.count !== undefined && <span className="secondary">{t.count}</span>}
        </button>
      ))}
    </div>
  );
}
/** Filter pills (Pill tab). */
export function PillTabs<K extends string>({ items, value, onChange, label }: { items: TabItem<K>[]; value: K; onChange: (k: K) => void; label: string }) {
  // D175: on desktop the highlight slides from the old tab to the new one, and what sits under the tabs slides the same way
  // (from the right going on, from the left going back). Transform and size only; a phone and "reduce motion" keep the plain look.
  const root = useRef<HTMLDivElement>(null);
  const last = useRef(-1);
  const sig = items.map((t) => `${t.key}:${t.count ?? ""}`).join("|");
  const place = () => {
    const el = root.current; if (!el) return;
    if (!deskMotion()) { el.removeAttribute("data-hl"); return; }
    el.setAttribute("data-hl", "");
    const btn = el.querySelector<HTMLElement>('[aria-selected="true"]'), pill = el.querySelector<HTMLElement>(".tabs-hl");
    if (!btn || !pill) return;
    pill.style.transform = `translate(${btn.offsetLeft}px, ${btn.offsetTop}px)`;
    pill.style.width = `${btn.offsetWidth}px`; pill.style.height = `${btn.offsetHeight}px`; pill.dataset.show = "1";
    if (!el.hasAttribute("data-ready")) requestAnimationFrame(() => el.setAttribute("data-ready", ""));
  };
  useLayoutEffect(() => {
    place();
    const el = root.current, at = items.findIndex((t) => t.key === value), from = last.current;
    last.current = at;
    if (!el || from < 0 || at < 0 || from === at || !deskMotion()) return;
    // the content under the tabs row: the row's later siblings inside the page
    const page = el.closest<HTMLElement>(".wp-page"); if (!page) return;
    let row: HTMLElement = el;
    while (row.parentElement && row.parentElement !== page) row = row.parentElement;
    if (row.parentElement !== page) return;
    page.querySelectorAll(":scope > [data-tabsrow]").forEach((x) => x.removeAttribute("data-tabsrow"));
    row.setAttribute("data-tabsrow", "");
    pulse(page, "data-tslide", nextSlide(page.getAttribute("data-tslide") ?? undefined, at > from ? "f" : "b"), 500, () => row.removeAttribute("data-tabsrow"));
  }, [value, sig]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const el = root.current; if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(place); ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return (
    <div className="tabs" role="tablist" aria-label={label} ref={root}>
      <span className="tabs-hl" aria-hidden />
      {items.map((t) => (
        <button key={t.key} role="tab" type="button" className="tab" aria-selected={value === t.key} onClick={() => onChange(t.key)}>
          {t.label}{t.count !== undefined && <span className="count">{t.count}</span>}
        </button>
      ))}
    </div>
  );
}
/** Segmented control (Segment). */
export function Segmented<K extends string>({ items, value, onChange, label }: { items: TabItem<K>[]; value: K; onChange: (k: K) => void; label: string }) {
  return (
    <div className="wp-seg" role="group" aria-label={label}>
      {items.map((t) => <button key={t.key} type="button" aria-pressed={value === t.key} onClick={() => onChange(t.key)}>{t.label}</button>)}
    </div>
  );
}

// ---------- Chips, badges ----------
export type Tone = "accent" | "success" | "warning" | "neutral" | "danger";
export function StatusChip({ tone = "accent", children }: { tone?: Tone; children: React.ReactNode }) {
  return <span className={`wp-status ${tone}`}>{children}</span>;
}
export function Badge({ n, label }: { n: number; label?: string }) {
  if (n <= 0) return null;
  return <span className="wp-badge" aria-label={label ?? `${n} unread`}>{n > 99 ? "99+" : n}</span>;
}
export const UnreadDot = ({ label = "Unread" }: { label?: string }) => <span className="wp-dot" role="img" aria-label={label} />;
/** "Maya Brooks" → "MB" (two), "M" (one). Email addresses use the part before the @. */
export function initials(name: string | null | undefined, two = false) {
  const words = (name || "?").trim().replace(/@.*/, "").split(/[\s._-]+/).filter((w) => /[\p{L}\p{N}]/u.test(w));
  const first = (w: string | undefined) => [...(w ?? "")].find((c) => /[\p{L}\p{N}]/u.test(c))?.toUpperCase() ?? "";
  if (!words.length) return "?";
  return two && words.length > 1 ? first(words[0]) + first(words[words.length - 1]) : first(words[0]) || "?";
}
/** Initials in a circle, or (Dec 17, Heston) the client's or vendor's own logo or photo when they have one. A picture
 *  that fails to load falls back to the initials. */
export function Avatar({ name, size = 32, two, src }: { name: string | null | undefined; size?: number; two?: boolean; src?: string | null }) {
  const [bad, setBad] = useState<string | null>(null);
  const pic = src && bad !== src;
  return <span className={pic ? "avatar pic" : "avatar"} style={{ width: size, height: size, flexBasis: size, fontSize: size >= 30 ? 12 : 11 }} aria-hidden>
    {pic ? <img src={src} alt="" loading="lazy" onError={() => setBad(src)} /> : initials(name, two)}
  </span>;
}

// ---------- Cards and lists ----------
/** A glass card holding rows, with an optional Section head. */
export function Card({ children, className, label, head }: { children: React.ReactNode; className?: string; label?: string; head?: React.ReactNode }) {
  return (
    <section className={cx("wp-card glass", className)} aria-label={label}>
      <div className="wp-rows">{head}{children}</div>
    </section>
  );
}
export function SectionHead({ label, count, action }: { label: string; count?: number | string; action?: React.ReactNode }) {
  return (
    <div className="wp-sechead">
      <span className="l">{label}</span>
      {count !== undefined && <span className="n">{count}</span>}
      <span className="sp" />
      {action}
    </div>
  );
}
export const Divider = () => <hr className="wp-divider" />;

/** A row's picture; a still that fails to load shows the empty frame instead of a broken image. */
function LeadThumb({ cls, src }: { cls: string; src: string | null }) {
  const [bad, setBad] = useState<string | null>(null);
  return src && bad !== src ? <img className={cls} src={src} alt="" loading="lazy" onError={() => setBad(src)} /> : <span className={cls} aria-hidden />;
}
type Lead = { icon: IconName } | { thumb: string | null; size?: 96 | 72 | 64 | 56 } | { avatar: string | null; size?: number; two?: boolean; src?: string | null } | null;
function LeadView({ lead }: { lead: Lead }) {
  if (!lead) return null;
  if ("icon" in lead) return <Icon name={lead.icon} size={20} className="lead-icon" />;
  if ("thumb" in lead) {
    const cls = cx("lead-thumb", lead.size && lead.size !== 96 && `t${lead.size}`);
    return <LeadThumb cls={cls} src={lead.thumb} />;
  }
  return <Avatar name={lead.avatar} size={lead.size ?? 32} two={lead.two} src={lead.src} />;
}

/** C-017 (Dec 19): in the iPhone app a row that opens something by a tap (not a link) can be held too: Open. */
function appOpen(title: React.ReactNode, label: string | undefined, onClick: (() => void) | undefined): ItemSpec | null {
  if (!onClick || !inIphoneApp()) return null;
  const t = typeof title === "string" ? title : label ?? "This item";
  return { id: `row:${t}`, title: t, actions: [{ key: "open", label: "Open", icon: <Icon name="external" size={16} />, run: onClick }] };
}

/** List row. Give it `to` (a link), `onClick` (a button), or neither (static). */
export function ListRow({ lead = null, title, titleChip, meta, trailing, chip, action, chevron, to, onClick, selected, className, label, menu }: {
  lead?: Lead; title: React.ReactNode; titleChip?: React.ReactNode; meta?: React.ReactNode; trailing?: React.ReactNode; chip?: React.ReactNode;
  action?: React.ReactNode; chevron?: boolean; to?: string; onClick?: () => void; selected?: boolean; className?: string; label?: string;
  /** D170: its options, on a hold (phone) or a right-click (computer); select-several inside a <SelectList> */
  menu?: ItemSpec | null;
}) {
  // D170: every row that opens somewhere has the basic menu (Open, Share, Copy link); a page adds its own options with `menu`.
  const spec = menu === undefined ? (to ? { id: to, title: typeof title === "string" ? title : label ?? to, href: to } : appOpen(title, label, onClick)) : menu && !menu.href && to ? { ...menu, href: to } : menu;
  const hold = useHold(spec);
  const sel = useSelectable(spec);
  const extra = sel.selecting ? { ...sel.tapProps, "aria-checked": sel.picked, role: "checkbox" } : hold;
  const body = (
    <>
      {sel.selecting ? <SelectTick on={sel.picked} label={`Select ${typeof title === "string" ? title : spec?.title ?? ""}`} onToggle={sel.toggle} /> : <LeadView lead={lead} />}
      <span className="txt">
        <span className="ttl"><span>{title}</span>{titleChip}</span>
        {meta && <span className="meta">{meta}</span>}
      </span>
      {trailing && <span className="trail">{trailing}</span>}
      {chip}
      {!sel.selecting && action}
      {chevron && !sel.selecting && <Icon name="chevron-right" size={16} className="chev" />}
    </>
  );
  const cls = cx("wp-row", className, sel.picked && "picked");
  if (to) return <a {...linkProps(to)} {...extra} className={cls} aria-current={selected ? "page" : undefined} aria-label={label}>{body}</a>;
  if (onClick) return <button type="button" {...extra} className={cls} onClick={onClick} aria-selected={selected || undefined} aria-label={label}>{body}</button>;
  return <div {...extra} className={cls} aria-selected={selected || undefined}>{body}</div>;
}

/** Inbox item: an icon, title and detail, an optional status and button, the time, and the unread dot. */
export function InboxItem({ icon, title, detail, status, action, time, unread, to, onClick, selected }: {
  icon: IconName; title: React.ReactNode; detail?: React.ReactNode; status?: React.ReactNode; action?: React.ReactNode; time?: React.ReactNode;
  unread?: boolean; to?: string; onClick?: () => void; selected?: boolean;
}) {
  // Nov 21 (Heston: right-click anything on the Dashboard): a row that opens somewhere has the basic menu, like ListRow.
  const hold = useHold(to ? { id: to, title: typeof title === "string" ? title : to, href: to } : appOpen(title, undefined, onClick));
  const body = (
    <>
      <Icon name={icon} size={20} className="lead-icon" />
      <span className="txt">
        <span className="ttl"><span style={{ whiteSpace: "normal" }}>{title}</span></span>
        {detail && <span className="meta">{detail}</span>}
      </span>
      {action}
      {status && <span className="trail">{status}</span>}
      {time && <span className="time">{time}</span>}
      <span className="unread">{unread && <UnreadDot />}</span>
    </>
  );
  const cls = "wp-row inbox";
  if (to) return <a {...linkProps(to)} {...hold} className={cls} aria-current={selected ? "page" : undefined}>{body}</a>;
  if (onClick) return <button type="button" {...hold} className={cls} onClick={onClick} aria-selected={selected || undefined}>{body}</button>;
  return <div className={cls}>{body}</div>;
}

export function SkeletonRows({ n = 3, label = "Loading" }: { n?: number; label?: string }) {
  return (
    <div role="status" aria-label={label}>
      {Array.from({ length: n }, (_, i) => (
        <div key={i} className="wp-skel" aria-hidden><span className="a" /><span className="ls"><span className="l1" /><span className="l2" /></span><span className="t" /></div>
      ))}
    </div>
  );
}

// ---------- Page header, empty state, dialog header ----------
/** `help` is a guide's address (Phase 5d step 4): a small "?" beside the heading opens it. */
export function PageHeader({ eyebrow, title, sub, actions, help }: { eyebrow?: React.ReactNode; title: React.ReactNode; sub?: React.ReactNode; actions?: React.ReactNode; help?: string }) {
  return (
    <header className="wp-pagehead">
      <div className="txt">
        {eyebrow && <span className="wp-eyebrow">{eyebrow}</span>}
        <h1 className="wp-h2">{typeof title === "string" ? title.replace(/\.$/, "") : title}{help && <a {...linkProps(help)} className="help-mark" aria-label="Help for this page" title="Help for this page">?</a>}</h1>
        {sub && <p className="wp-body">{sub}</p>}
      </div>
      {actions && <div className="acts">{actions}</div>}
    </header>
  );
}

export function EmptyState({ icon = "check-circle", title, body, actions }: { icon?: IconName; title: React.ReactNode; body?: React.ReactNode; actions?: React.ReactNode }) {
  return (
    <div className="wp-empty glass">
      <span className="ring"><Icon name={icon} size={24} /></span>
      <h2 className="wp-h4">{title}</h2>
      {body && <p className="wp-body">{body}</p>}
      {actions && <div className="acts">{actions}</div>}
    </div>
  );
}

export function DialogHeader({ eyebrow, title, body, onClose }: { eyebrow?: React.ReactNode; title: React.ReactNode; body?: React.ReactNode; onClose?: () => void }) {
  return (
    <div className="wp-dhead">
      <div className="txt">
        {eyebrow && <span className="wp-eyebrow">{eyebrow}</span>}
        <h2 className="wp-h4">{title}</h2>
        {body && <p className="wp-body">{body}</p>}
      </div>
      {onClose && <IconButton icon="close" label="Close" bare iconSize={20} className="x" onClick={onClose} />}
    </div>
  );
}

export const Spinner = ({ size = 16, label }: { size?: number; label?: string }) => (
  <span className="wp-spin" style={{ width: size, height: size }} role={label ? "status" : undefined} aria-label={label} aria-hidden={label ? undefined : true} />
);
