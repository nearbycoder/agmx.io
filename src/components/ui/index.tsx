import { Check, Copy, MoreHorizontal, X } from "lucide-react"
import { cloneElement, createContext, forwardRef, isValidElement, useCallback, useContext, useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type FormEvent, type HTMLAttributes, type InputHTMLAttributes, type MouseEvent as RMouseEvent, type ReactElement, type ReactNode, type TextareaHTMLAttributes } from "react"
import { createPortal } from "react-dom"
import { toast } from "sonner"
import { markMarkup } from "~/brand/mark"
import { cn, initials } from "~/lib/utils"

export type Theme = "light" | "dark" | "system"
const ThemeCtx = createContext<{ theme: Theme; resolved: "light" | "dark"; setTheme: (t: Theme) => void }>({ theme: "system", resolved: "light", setTheme: () => {} })
const applyTheme = (t: Theme) => { const d = t === "dark" || (t === "system" && matchMedia("(prefers-color-scheme: dark)").matches); document.documentElement.classList.toggle("dark", d); return d ? "dark" : "light" }
const getT = (): Theme => { try { return (localStorage.getItem("agmx-theme") as Theme) || "system" } catch { return "system" } }
export const themeScript = `(function(){try{var t=localStorage.getItem('agmx-theme')||'system';if(t==='dark'||(t==='system'&&matchMedia('(prefers-color-scheme: dark)').matches))document.documentElement.classList.add('dark')}catch(e){}})()`
export const ThemeProvider = ({ children }: { children: ReactNode }) => {
  const [theme, setT] = useState<Theme>("system"), [resolved, setR] = useState<"light" | "dark">("light")
  useEffect(() => { const s = getT(); setT(s); setR(applyTheme(s)); const m = matchMedia("(prefers-color-scheme: dark)"), fn = () => setR(applyTheme(getT())); m.addEventListener("change", fn); return () => m.removeEventListener("change", fn) }, [])
  const setTheme = useCallback((t: Theme) => { try { localStorage.setItem("agmx-theme", t) } catch {}; setT(t); setR(applyTheme(t)) }, [])
  return <ThemeCtx.Provider value={{ theme, resolved, setTheme }}>{children}</ThemeCtx.Provider>
}
export const useTheme = () => useContext(ThemeCtx)

export const LogoMark = ({ className }: { className?: string }) => <svg viewBox="0 0 16 16" className={cn("size-7 shrink-0", className)} aria-hidden dangerouslySetInnerHTML={{ __html: markMarkup({ id: `agmx${useId().replace(/\W/g, "")}`, scale: 0.9 }) }} />
export const Logo = ({ className }: { className?: string }) => <span className={cn("row", className)}><LogoMark /><span className="text-[17px] font-semibold tracking-[-0.04em]">agmx</span></span>

export const AGENT_COLORS: Record<string, [string, string]> = {
  lime: ["bg-[#e4f0c9] text-[#3d5410] dark:bg-[#26301a] dark:text-[#c5e08f]", "#a9cf5c"],
  sky: ["bg-[#dae9f5] text-[#164466] dark:bg-[#14283a] dark:text-[#9fc9ea]", "#6aa6d4"],
  violet: ["bg-[#e6e0f5] text-[#46327d] dark:bg-[#231d36] dark:text-[#c4b6ef]", "#9a86d6"],
  amber: ["bg-[#f4e8cf] text-[#6b4b07] dark:bg-[#2f2614] dark:text-[#e6c57c]", "#d4a548"],
  rose: ["bg-[#f4dee2] text-[#7a2638] dark:bg-[#341c21] dark:text-[#eeaab7]", "#d98495"],
  teal: ["bg-[#d5ece7] text-[#13534a] dark:bg-[#142d29] dark:text-[#90d6c9]", "#5fb3a4"],
  slate: ["bg-[#e3e5e9] text-[#344150] dark:bg-[#20242a] dark:text-[#b8c1cc]", "#8a96a5"]
}
const AV = { xs: "size-5 rounded-[5px] text-[9px]", sm: "size-6 rounded-md text-[10px]", md: "size-8 rounded-lg text-[12px]", lg: "size-11 rounded-[10px] text-[15px]" } as const, TONES = Object.values(AGENT_COLORS)
export const AgentAvatar = ({ name, color, size = "md", className }: { name: string; color: string; size?: keyof typeof AV; className?: string }) => <span className={cn("inline-flex shrink-0 items-center justify-center font-semibold", (AGENT_COLORS[color] ?? AGENT_COLORS.lime!)[0], AV[size], className)}>{initials(name)}</span>
export const SenderAvatar = ({ name, address, className }: { name?: string | null; address: string; className?: string }) => { let h = 0; for (const c of address) h = (h * 31 + c.charCodeAt(0)) >>> 0; return <span className={cn("inline-flex size-8 shrink-0 items-center justify-center rounded-full text-[12px] font-semibold", TONES[h % TONES.length]![0], className)}>{initials(name || address)}</span> }

const BV = { primary: "bg-ink text-bg hover:bg-ink/88", secondary: "bg-surface text-ink border border-line hover:border-line-strong hover:bg-surface-2 shadow-card", ghost: "text-ink-2 hover:bg-bg-subtle hover:text-ink", danger: "bg-danger text-white hover:bg-danger/90", "danger-ghost": "text-danger hover:bg-danger-soft" } as const
const BS = { sm: "h-[30px] px-2.5 text-[13px]", md: "h-[34px] px-3", lg: "h-10 px-4 text-[14px]", "icon-sm": "size-[30px]" } as const
export const Button = forwardRef<HTMLButtonElement, ButtonHTMLAttributes<HTMLButtonElement> & { variant?: keyof typeof BV; size?: keyof typeof BS; loading?: boolean; asChild?: boolean }>(({ className, variant = "primary", size = "md", loading, children, disabled, asChild, ...p }, ref) => {
  const cls = cn("inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg text-[13.5px] font-medium transition-colors select-none disabled:pointer-events-none disabled:opacity-50 [&_svg]:size-4 [&_svg]:shrink-0", BV[variant], BS[size], className)
  return asChild && isValidElement<{ className?: string }>(children) ? cloneElement(children as ReactElement<any>, { ...p, ref, className: cn(cls, children.props.className) }) : <button ref={ref} className={cls} disabled={disabled || loading} {...p}>{loading && <span className="size-3.5 animate-spin rounded-full border-2 border-current/25 border-t-current" />}{children}</button>
})

const BT = { neutral: "bg-bg-subtle text-ink-2 border border-line", ok: "bg-ok-soft text-ok", warn: "bg-warn-soft text-warn", danger: "bg-danger-soft text-danger", info: "bg-info-soft text-info" } as const
export const Badge = ({ className, tone = "neutral", ...p }: HTMLAttributes<HTMLSpanElement> & { tone?: keyof typeof BT }) => <span className={cn("inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium whitespace-nowrap", BT[tone], className)} {...p} />
export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(({ className, ...p }, ref) => <input ref={ref} className={cn("f-in h-[34px]", className)} {...p} />)
export const Textarea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement>>(({ className, ...p }, ref) => <textarea ref={ref} className={cn("f-in min-h-24 py-2", className)} {...p} />)
export const Field = ({ label, hint, error, children, htmlFor, className }: { label: ReactNode; hint?: ReactNode; error?: ReactNode; children: ReactNode; htmlFor?: string; className?: string }) => <div className={cn("flex flex-col gap-1.5", className)}><label htmlFor={htmlFor} className="text-[13px] font-medium text-ink-2">{label}</label>{children}{error ? <p role="alert" className="text-xs text-danger">{error}</p> : hint ? <p className="text-xs text-muted">{hint}</p> : null}</div>
export const AddonInput = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement> & { suffix?: ReactNode }>(({ className, suffix, ...p }, ref) => <div className={cn("flex h-[34px] items-stretch overflow-hidden rounded-lg border border-line bg-surface shadow-card focus-within:border-ink/50", className)}><input ref={ref} className="min-w-0 flex-1 bg-transparent px-3 text-sm outline-none" {...p} />{suffix && <span className="flex items-center border-l border-line bg-surface-2 px-3 font-mono text-[13px] text-muted">{suffix}</span>}</div>)

const useEsc = (on: boolean, fn: () => void) => useEffect(() => { if (!on) return; const h = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); fn() } }; addEventListener("keydown", h); return () => removeEventListener("keydown", h) }, [on, fn])
export const Modal = ({ open, onOpenChange, title, description, footer, children, role = "dialog", dismissible = true, overlayClass, className }: { open: boolean; onOpenChange: (o: boolean) => void; title?: ReactNode; description?: ReactNode; footer?: ReactNode; children?: ReactNode; role?: "dialog" | "alertdialog"; dismissible?: boolean; overlayClass?: string; className?: string }) => {
  useEsc(open && dismissible, () => onOpenChange(false))
  if (!open || typeof document === "undefined") return null
  const body = title !== undefined
    ? <><div className="row-b items-start px-6 pt-5 pb-1"><div><h2 className="text-base font-semibold">{title}</h2>{description && <p className="mt-1 t-sub">{description}</p>}</div><button type="button" onClick={() => onOpenChange(false)} className="ibtn -mr-2" aria-label="Close"><X className="size-4" /></button></div><div className="scrollbar-thin overflow-y-auto px-6 py-4">{children}</div>{footer && <div className="flex justify-end gap-2 border-t border-line bg-surface-2 px-6 py-3">{footer}</div>}</>
    : children
  return createPortal(<><div className={cn("pop-ov", overlayClass)} onClick={() => dismissible && onOpenChange(false)} /><div role={role} aria-modal className={cn(title !== undefined && "pop-box top-[12vh] flex max-h-[80vh] max-w-lg flex-col overflow-hidden", className)}>{body}</div></>, document.body)
}
export const FormDialog = ({ open, onOpenChange, title, description, submitLabel, submitVariant = "primary", loading, disabled, onSubmit, className, children }: { open: boolean; onOpenChange: (o: boolean) => void; title: ReactNode; description?: ReactNode; submitLabel: ReactNode; submitVariant?: "primary" | "danger"; loading?: boolean; disabled?: boolean; onSubmit: () => void; className?: string; children: ReactNode }) => {
  const id = useId()
  return <Modal open={open} onOpenChange={onOpenChange} title={title} description={description} className={className} footer={<><Button variant="secondary" disabled={loading} onClick={() => onOpenChange(false)}>Cancel</Button><Button type="submit" form={id} variant={submitVariant} loading={loading} disabled={disabled}>{submitLabel}</Button></>}><form id={id} className="stack" onSubmit={(e: FormEvent) => { e.preventDefault(); if (!disabled && !loading) onSubmit() }}>{children}</form></Modal>
}
export const ConfirmDialog = ({ open, onOpenChange, title, description, confirmLabel = "Confirm", tone = "danger", onConfirm, loading }: { open: boolean; onOpenChange: (o: boolean) => void; title: ReactNode; description: ReactNode; confirmLabel?: string; tone?: "danger" | "primary"; onConfirm: () => void; loading?: boolean }) => (
  <Modal open={open} onOpenChange={onOpenChange} role="alertdialog" className="pop-box top-[20vh] max-w-md p-6"><h2 className="text-base font-semibold">{title}</h2><p className="mt-2 text-sm text-muted">{description}</p><div className="mt-6 flex justify-end gap-2"><Button variant="secondary" onClick={() => onOpenChange(false)}>Cancel</Button><Button variant={tone} loading={loading} onClick={onConfirm}>{confirmLabel}</Button></div></Modal>
)

type MenuEntry = { label: ReactNode; icon?: ReactNode; onSelect: () => void; danger?: boolean; shortcut?: string; sep?: boolean; heading?: string }
export function ActionMenu({ label = "Actions", items, trigger, align = "end", className }: { label?: string; items: ReadonlyArray<MenuEntry | false | null | undefined>; trigger?: ReactElement<any>; align?: "start" | "end"; className?: string }) {
  const [open, setOpen] = useState(false), [rect, setRect] = useState<DOMRect | null>(null), ref = useRef<HTMLDivElement>(null), [pos, setPos] = useState<{ top: number; left: number } | null>(null), close = () => setOpen(false)
  useEsc(open, close)
  useEffect(() => { if (!open) return; const t = setTimeout(() => { addEventListener("click", close); addEventListener("scroll", close, true) }, 0); return () => { clearTimeout(t); removeEventListener("click", close); removeEventListener("scroll", close, true) } }, [open])
  useEffect(() => { if (!open || !rect) return setPos(null); const w = ref.current?.offsetWidth ?? 200, h = ref.current?.offsetHeight ?? 200; setPos({ left: Math.max(8, Math.min(innerWidth - w - 8, align === "start" ? rect.left : rect.right - w)), top: rect.bottom + 6 + h > innerHeight && rect.top - h - 6 > 8 ? rect.top - h - 6 : rect.bottom + 6 }) }, [open, rect, align])
  const trg = trigger ?? <Button size="icon-sm" variant="ghost" aria-label={label}><MoreHorizontal /></Button>
  return (
    <>
      {cloneElement(trg, { "aria-expanded": open, "aria-haspopup": "menu", onClick: (e: RMouseEvent<HTMLElement>) => { e.stopPropagation(); trg.props.onClick?.(e); setRect(e.currentTarget.getBoundingClientRect()); setOpen((o) => !o) } })}
      {open && rect && typeof document !== "undefined" && createPortal(
        <div ref={ref} role="menu" onClick={(e) => e.stopPropagation()} style={{ top: pos?.top ?? rect.bottom + 6, left: pos?.left ?? rect.left }} className={cn("fixed z-50 min-w-48 rounded-xl border border-line bg-surface p-1 shadow-pop animate-pop", className)}>
          {items.filter((x): x is MenuEntry => Boolean(x)).map((it, i) => <div key={i}>{it.sep && <div role="separator" className="my-1 h-px bg-line" />}{it.heading && <div className="eyebrow px-2.5 pt-1.5 pb-1">{it.heading}</div>}<button type="button" role="menuitem" onClick={() => { close(); it.onSelect() }} className={cn("flex w-full cursor-default items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-[13px] hover:bg-bg-subtle [&_svg]:size-4 [&_svg]:text-muted", it.danger && "text-danger hover:bg-danger-soft [&_svg]:text-danger")}>{it.icon}<span className="flex-1">{it.label}</span>{it.shortcut && <span className="font-mono text-[11px] text-faint">{it.shortcut}</span>}</button></div>)}
        </div>, document.body
      )}
    </>
  )
}

export const Switch = ({ checked, onCheckedChange, disabled, id, "aria-label": ariaLabel }: { checked: boolean; onCheckedChange: (v: boolean) => void; disabled?: boolean; id?: string; "aria-label"?: string }) => <button type="button" role="switch" id={id} aria-label={ariaLabel} aria-checked={checked} disabled={disabled} onClick={() => onCheckedChange(!checked)} className={cn("relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors disabled:opacity-50", checked ? "border-ink bg-ink dark:border-accent dark:bg-accent" : "border-line bg-bg-subtle")}><span className={cn("block size-4 rounded-full bg-surface shadow-card transition-transform", checked ? "translate-x-[17px] dark:bg-ink" : "translate-x-0.5")} /></button>
export const Kbd = ({ children, className }: { children: ReactNode; className?: string }) => <kbd className={cn("inline-flex h-5 min-w-5 items-center justify-center rounded-md border border-line bg-surface px-1 font-mono text-[11px] text-muted", className)}>{children}</kbd>
export const Skeleton = ({ className }: { className?: string }) => <div className={cn("skeleton rounded-lg", className)} />
export const copyText = async (value: string, label = "Copied") => { try { await navigator.clipboard.writeText(value); toast.success(label); return true } catch { toast.error("Couldn't copy"); return false } }
export const CopyButton = ({ value, className, label, size = "sm" }: { value: string; className?: string; label?: string; size?: "sm" | "xs" }) => { const [ok, setOk] = useState(false); return <button type="button" aria-label="Copy" onClick={async (e) => { e.stopPropagation(); if (await copyText(value, label)) { setOk(true); setTimeout(() => setOk(false), 1500) } }} className={cn("ibtn", size === "xs" && "size-6", className)}>{ok ? <Check className="size-3.5 text-ok" /> : <Copy className="size-3.5" />}</button> }
export const EmptyState = ({ icon, title, description, action, className }: { icon: ReactNode; title: ReactNode; description?: ReactNode; action?: ReactNode; className?: string }) => <div className={cn("flex flex-col items-center justify-center px-6 py-14 text-center", className)}><div className="mb-3 text-faint [&_svg]:size-5">{icon}</div><h3 className="text-[14px] font-semibold">{title}</h3>{description && <p className="mt-1 max-w-sm t-sub">{description}</p>}{action && <div className="mt-5">{action}</div>}</div>
export const Meter = ({ value, max, className }: { value: number; max: number | null; className?: string }) => { if (max === null) return null; const p = max === 0 ? 100 : Math.min(100, (value / max) * 100); return <div className={cn("h-1 w-full overflow-hidden rounded-full bg-bg-subtle", className)}><div className={cn("h-full rounded-full", p >= 90 ? "bg-danger" : p >= 75 ? "bg-warn" : "bg-ink/80 dark:bg-ink/70")} style={{ width: `${Math.max(p, value > 0 ? 3 : 0)}%` }} /></div> }

const HI = /(\/\/[^\n]*|#[^\n]*)|("(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*')|\b(const|let|await|async|import|from|export|return|if|true|false|null|curl|GET|POST|PATCH|DELETE)\b|(\b\d+(?:\.\d+)?\b)/g
const Pre = ({ code }: { code: string }) => <pre className="scrollbar-thin overflow-x-auto p-4 text-[12.5px] leading-[1.7]"><code dangerouslySetInnerHTML={{ __html: code.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(HI, (m, c, s, k) => `<span class="tok-${c ? "c" : s ? "s" : k ? "k" : "n"}">${m}</span>`) }} /></pre>
export const CodeTabs = ({ tabs, className }: { tabs: Array<{ label: string; code: string; lang?: string }>; className?: string }) => { const [i, setI] = useState(0), t = tabs[i]!; return <div className={cn("code-box", className)}><div className="row-b border-b border-white/10 pr-2"><div className="scrollbar-thin flex overflow-x-auto">{tabs.map((x, k) => <button key={x.label} onClick={() => setI(k)} className={cn("relative px-4 py-2 font-mono text-[11.5px] whitespace-nowrap", k === i ? "text-white" : "text-white/40 hover:text-white/70")}>{x.label}{tabs.length > 1 && k === i && <span className="absolute inset-x-3 bottom-0 h-px bg-accent" />}</button>)}</div><CopyButton value={t.code} className="text-white/50 hover:bg-white/10 hover:text-white" /></div><Pre code={t.code} /></div> }
export const CodeBlock = ({ code, title = "code", className }: { code: string; lang?: string; title?: string; className?: string }) => <CodeTabs tabs={[{ label: title, code }]} className={className} />
