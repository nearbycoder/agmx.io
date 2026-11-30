import { Link, useNavigate, useRouterState } from "@tanstack/react-router"
import { AlertCircle, BookOpen, Bot, CalendarClock, ChevronsUpDown, FileText, Forward, Globe, Inbox, KeyRound, LayoutGrid, LogOut, Menu, Moon, Paperclip, PenSquare, Reply, ReplyAll, Save, Search, Send, ServerCog, Settings, ShieldCheck, Sun, Trash2, X } from "lucide-react"
import { createContext, useContext, useEffect, useMemo, useRef, useState, type KeyboardEvent as RKey, type ReactNode } from "react"
import { toast } from "sonner"
import { useApprovals } from "~/components/dashboard"
import { ActionMenu, AgentAvatar, Button, Logo, Meter, Modal, useTheme } from "~/components/ui"
import { ApiFailure, apiPatch, apiPost, enc, qk, signOutAndLeave, useAgents, useMe, useMut, useSignupRequests } from "~/lib/api"
import type { SessionUser } from "~/lib/seo"
import { cn, formatBytes, initials, isTyping, modKey, useModKey } from "~/lib/utils"
import { parseAddress } from "~/shared/address"
import type { MessageT } from "~/shared/api/domain"

export const PageHeader = ({ title, description, actions, className }: { title: ReactNode; description?: ReactNode; actions?: ReactNode; className?: string }) => (
  <div className={cn("flex flex-col gap-4 pb-7 sm:flex-row sm:items-start sm:justify-between", className)}>
    <div className="min-w-0"><h1 className="text-[22px] font-semibold tracking-[-0.02em]">{title}</h1>{description && <p className="mt-1 max-w-2xl t-sub">{description}</p>}</div>
    {actions && <div className="row shrink-0 flex-wrap">{actions}</div>}
  </div>
)
export const Page = ({ children, className }: { children: ReactNode; className?: string }) => <div className={cn("mx-auto w-full max-w-6xl px-6 py-8 sm:px-8", className)}>{children}</div>

export interface ComposeDraft { from?: string; to?: string; cc?: string; bcc?: string; subject?: string; text?: string; draftId?: string; attachmentNames?: ReadonlyArray<string>; replyTo?: { messageId: string; mode: "reply" | "replyAll" | "forward"; subject: string; quoted?: string } }
const ComposeCtx = createContext<{ draft: ComposeDraft | null; open: (d?: ComposeDraft) => void; close: () => void }>({ draft: null, open: () => {}, close: () => {} })
export const ComposeProvider = ({ children }: { children: ReactNode }) => {
  const [draft, setDraft] = useState<ComposeDraft | null>(null)
  return <ComposeCtx.Provider value={useMemo(() => ({ draft, open: (d?: ComposeDraft) => setDraft((c) => c && !d ? c : (d ?? {})), close: () => setDraft(null) }), [draft])}>{children}</ComposeCtx.Provider>
}
export const useCompose = () => useContext(ComposeCtx)

const NAV = [{ to: "/app", label: "Overview", icon: LayoutGrid, exact: true }, { to: "/app/mail", label: "Mail", icon: Inbox }, { to: "/app/approvals", label: "Approvals", icon: ShieldCheck }, { to: "/app/agents", label: "Agents", icon: Bot }, { to: "/app/domains", label: "Domains", icon: Globe }, { to: "/app/keys", label: "API keys", icon: KeyRound }, { to: "/app/settings", label: "Settings", icon: Settings }] as const

export function AppShell({ user, children }: { user: SessionUser; children: ReactNode }) {
  const [mob, setMob] = useState(false), [pal, setPal] = useState(false), compose = useCompose(), path = useRouterState({ select: (s) => s.location.pathname })
  useEffect(() => {
    const fn = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); setPal((o) => !o) }
      else if (e.key === "c" && !e.defaultPrevented && !e.metaKey && !e.ctrlKey && !e.altKey && !isTyping(e.target) && !document.querySelector('[role="dialog"],[role="alertdialog"],[role="menu"]')) { e.preventDefault(); compose.open() }
    }
    addEventListener("keydown", fn); return () => removeEventListener("keydown", fn)
  }, [compose])
  return (
    <div className="flex h-dvh overflow-hidden bg-bg">
      <aside className="hidden w-[228px] shrink-0 border-r border-line bg-bg-subtle/40 lg:flex"><Sidebar user={user} onSearch={() => setPal(true)} /></aside>
      <Modal open={mob} onOpenChange={setMob} overlayClass="lg:hidden" className="fixed inset-y-0 left-0 z-50 flex w-[260px] border-r border-line bg-bg shadow-pop lg:hidden"><Sidebar user={user} onNavigate={() => setMob(false)} onSearch={() => { setMob(false); setPal(true) }} /></Modal>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="row-b h-14 shrink-0 border-b border-line bg-bg/80 px-4 lg:hidden">
          <Button variant="ghost" size="icon-sm" onClick={() => setMob(true)} aria-label="Menu"><Menu /></Button>
          <Link to="/app"><Logo /></Link>
          <div className="flex gap-1"><Button variant="ghost" size="icon-sm" onClick={() => setPal(true)} aria-label="Search"><Search /></Button><Button variant="ghost" size="icon-sm" onClick={() => compose.open()} aria-label="Compose"><PenSquare /></Button></div>
        </header>
        <main className={cn("min-h-0 flex-1", path.startsWith("/app/mail") ? "overflow-hidden" : "scrollbar-thin overflow-y-auto")}>{children}</main>
      </div>
      <CommandPalette open={pal} onOpenChange={setPal} isAdmin={user.role === "admin"} />
    </div>
  )
}

function Sidebar({ user, onNavigate, onSearch }: { user: SessionUser; onNavigate?: () => void; onSearch: () => void }) {
  const mod = useModKey(), path = useRouterState({ select: (s) => s.location.pathname }), nav = useNavigate(), { resolved, setTheme } = useTheme(), compose = useCompose()
  const { data: me } = useMe(), { data: agents } = useAgents(), { data: signups } = useSignupRequests(), { data: approvals } = useApprovals()
  const held = approvals?.length ?? 0, unread = agents?.reduce((s, a) => s + a.inboxes.reduce((n, i) => n + i.unreadCount, 0), 0) ?? 0
  const items = [...NAV, ...(user.role === "admin" ? [{ to: "/app/admin", label: "Operator", icon: ServerCog } as const] : [])], lim = me?.plan.monthlySends ?? null
  return (
    <div className="flex w-full flex-col">
      <div className="row-b h-14 shrink-0 pr-2.5 pl-4"><Link to="/app" onClick={onNavigate} className="row"><Logo /><span className="rounded border border-line px-1.5 text-[10.5px] text-muted">Beta</span></Link><Button variant="ghost" size="icon-sm" title="Compose (C)" aria-label="Compose" onClick={() => { compose.open(); onNavigate?.() }}><PenSquare /></Button></div>
      <div className="px-2.5"><button onClick={onSearch} className="nav-item w-full text-muted"><Search className="size-4" />Search<span className="ml-auto text-[11.5px] text-faint">{mod}K</span></button></div>
      <nav className="mt-2 flex flex-col gap-px px-2.5">
        {items.map((it) => {
          const act = "exact" in it && it.exact ? path === it.to || path === `${it.to}/` : path.startsWith(it.to), paused = it.label === "Agents" && (agents?.some((a) => a.sendingPaused) ?? false)
          return <Link key={it.to} to={it.to} onClick={onNavigate} className={cn("nav-item", act && "bg-ink/[0.06] font-medium text-ink dark:bg-white/[0.07]")}><it.icon className="size-4 text-muted" />{it.label}{it.label === "Mail" && unread > 0 && <span className="ml-auto t-xs font-medium tabular-nums">{unread}</span>}{it.label === "Approvals" && held > 0 && <span className="ml-auto rounded bg-warn-soft px-1.5 text-[11.5px] font-medium text-warn tabular-nums">{held}</span>}{paused ? <span className="dot ml-auto bg-danger" /> : it.label === "Agents" && (signups?.length ?? 0) > 0 ? <span className="dot ml-auto bg-warn" /> : null}</Link>
        })}
      </nav>
      <div className="flex-1" />
      {me && lim !== null && <Link to="/app/settings" onClick={onNavigate} className="mx-2.5 mb-1 stack-sm rounded-lg px-2.5 py-2 hover:bg-ink/[0.04]"><div className="row-b t-xs"><span>{me.plan.name}</span><span className="tabular-nums">{me.usage.sentThisMonth.toLocaleString()} / {lim.toLocaleString()}</span></div><Meter value={me.usage.sentThisMonth} max={lim} /></Link>}
      <div className="border-t border-line p-2">
        <ActionMenu align="start" className="w-56" trigger={<button className="flex w-full items-center gap-2.5 rounded-lg p-1.5 text-left hover:bg-ink/[0.04]"><span className="flex size-7 items-center justify-center rounded-full bg-ink text-[11px] font-semibold text-bg">{initials(user.name || user.email)}</span><span className="min-w-0 flex-1"><span className="block truncate text-[13px] font-medium">{user.name || "You"}</span><span className="block truncate t-xs">{user.email}</span></span><ChevronsUpDown className="size-4 text-faint" /></button>} items={[
          { label: resolved === "dark" ? "Light mode" : "Dark mode", icon: resolved === "dark" ? <Sun /> : <Moon />, onSelect: () => setTheme(resolved === "dark" ? "light" : "dark") },
          { label: "Settings", icon: <Settings />, onSelect: () => void nav({ to: "/app/settings" }) },
          { label: "Docs", icon: <BookOpen />, onSelect: () => void nav({ to: "/docs" }) },
          { label: "Sign out", icon: <LogOut />, sep: true, onSelect: () => void signOutAndLeave().then((ok) => !ok && toast.error("Sign-out failed")) }
        ]} />
      </div>
    </div>
  )
}

function CommandPalette({ open, onOpenChange, isAdmin }: { open: boolean; onOpenChange: (o: boolean) => void; isAdmin: boolean }) {
  const nav = useNavigate(), { data: agents } = useAgents(), compose = useCompose(), [q, setQ] = useState(""), [idx, setIdx] = useState(0)
  useEffect(() => { if (open) { setQ(""); setIdx(0) } }, [open])
  const entries = useMemo(() => {
    const list: Array<[string, ReactNode, () => void]> = [
      ["Compose email", <PenSquare />, () => compose.open()],
      ...NAV.map((n): [string, ReactNode, () => void] => [n.label, <n.icon />, () => nav({ to: n.to })]),
      ...(isAdmin ? [["Operator", <ServerCog />, () => nav({ to: "/app/admin" })] as [string, ReactNode, () => void]] : []),
      ["Docs", <BookOpen />, () => nav({ to: "/docs" })],
      ...(agents ?? []).flatMap((a): Array<[string, ReactNode, () => void]> => [[a.name, <AgentAvatar name={a.name} color={a.color} size="xs" />, () => nav({ to: "/app/agents/$agentId", params: { agentId: a.id } })], ...a.inboxes.map((i): [string, ReactNode, () => void] => [i.address, <Inbox />, () => nav({ to: "/app/mail", search: { inbox: i.id } })])])
    ]
    const n = q.trim().toLowerCase(); return n ? list.filter((x) => x[0].toLowerCase().includes(n)) : list
  }, [agents, compose, isAdmin, nav, q])
  const act = Math.min(idx, Math.max(0, entries.length - 1))
  return (
    <Modal open={open} onOpenChange={onOpenChange} className="pop-box top-[14vh] max-w-lg overflow-hidden rounded-xl">
      <input autoFocus value={q} onChange={(e) => { setQ(e.target.value); setIdx(0) }} placeholder="Jump to…" onKeyDown={(e) => { if (e.key === "ArrowDown") { e.preventDefault(); setIdx((i) => (i + 1) % Math.max(1, entries.length)) } else if (e.key === "ArrowUp") { e.preventDefault(); setIdx((i) => (i - 1 + Math.max(1, entries.length)) % Math.max(1, entries.length)) } else if (e.key === "Enter" && entries[act]) { e.preventDefault(); onOpenChange(false); entries[act]![2]() } }} className="h-12 w-full border-b border-line bg-transparent px-4 text-[14px] outline-none" />
      <div className="scrollbar-thin max-h-[55vh] overflow-y-auto p-1.5">{!entries.length ? <div className="py-8 text-center t-sub">No matches.</div> : entries.map(([l, ic, fn], i) => <button key={`${l}-${i}`} type="button" onMouseEnter={() => setIdx(i)} onClick={() => { onOpenChange(false); fn() }} className={cn("flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-[13.5px] [&_svg]:size-4 [&_svg]:text-muted", i === act ? "bg-bg-subtle text-ink" : "text-ink-2")}>{ic}<span className="truncate">{l}</span></button>)}</div>
    </Modal>
  )
}

type FileDraft = { id: string; filename: string; contentType: string; size: number; content: string }
const splitR = (v?: string) => (v ?? "").split(/[,;\n]/).map((s) => s.trim()).filter(Boolean)
const readB64 = (f: File) => new Promise<string>((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(",")[1] ?? ""); r.onerror = () => rej(r.error); r.readAsDataURL(f) })
const toLoc = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
const CRow = ({ label, children, trailing }: { label: string; children: ReactNode; trailing?: ReactNode }) => <div className="flex min-h-10 items-center gap-3 border-b border-line px-4 last:border-0"><span className="w-14 shrink-0 t-sub">{label}</span><div className="flex min-w-0 flex-1 items-center">{children}</div>{trailing}</div>
const MKEYS = [["messages"], ["thread"], ["approvals"], qk.inboxes, qk.agents, qk.me]

export const ComposeWindow = () => { const { draft, close } = useCompose(), k = useRef(0), last = useRef<ComposeDraft | null>(null); if (!draft) return null; if (last.current !== draft) { last.current = draft; k.current++ }; return <ComposePanel key={k.current} draft={draft} onClose={close} /> }

function ComposePanel({ draft, onClose }: { draft: ComposeDraft; onClose: () => void }) {
  const nav = useNavigate(), curInbox = useRouterState({ select: (s) => (s.location.search as { inbox?: string }).inbox }), { data: me } = useMe(), { data: agents } = useAgents()
  const maxMb = me?.plan.maxMessageMb ?? 10, inboxes = useMemo(() => (agents ?? []).flatMap((a) => a.inboxes), [agents])
  const mode = draft.draftId ? "new" : (draft.replyTo?.mode ?? "new"), isReply = mode === "reply" || mode === "replyAll", canDraft = mode !== "forward", idem = useMemo(() => crypto.randomUUID?.() ?? `${Date.now()}`, [])
  const [f, setF] = useState({ from: draft.from ?? "", to: isReply ? "" : (draft.to ?? ""), cc: draft.cc ?? "", bcc: draft.bcc ?? "", subject: draft.replyTo ? (isReply ? (/^re:/i.test(draft.replyTo.subject) ? draft.replyTo.subject : `Re: ${draft.replyTo.subject}`) : (/^fwd?:/i.test(draft.replyTo.subject) ? draft.replyTo.subject : `Fwd: ${draft.replyTo.subject}`)) : (draft.subject ?? ""), body: draft.text ?? "", sendAt: toLoc(new Date(Date.now() + 3600_000)) })
  const [ui, setUi] = useState({ cc: Boolean(draft.cc), bcc: Boolean(draft.bcc), quoted: false, confirm: false, sched: false })
  const [files, setFiles] = useState<FileDraft[]>([]), [error, setError] = useState<string | null>(null), fIn = useRef<HTMLInputElement>(null)
  const set = (p: Partial<typeof f>) => setF((s) => ({ ...s, ...p })), setU = (p: Partial<typeof ui>) => setUi((s) => ({ ...s, ...p })), exAtts = draft.attachmentNames ?? [], totB = files.reduce((s, x) => s + x.size, 0)
  useEffect(() => { if (!f.from && inboxes.length) set({ from: (inboxes.find((i) => i.id === curInbox) ?? inboxes[0]!).address }) }, [inboxes, curInbox, f.from])

  const dirty = f.body.trim() !== (draft.text ?? "").trim() || files.length > 0 || (!draft.replyTo && (f.subject !== (draft.subject ?? "") || f.to !== (draft.to ?? "")))
  const atts = () => (files.length ? files.map(({ filename, contentType, content }) => ({ filename, contentType, content })) : undefined), recips = () => ({ to: splitR(f.to), cc: splitR(f.cc), bcc: splitR(f.bcc) })
  const baseBody = () => ({ from: f.from || undefined, ...recips(), subject: f.subject, text: f.body, attachments: atts() })

  const send = useMut(async (sendAt?: string) => {
    if (draft.draftId) { await apiPatch(`/drafts/${enc(draft.draftId)}`, baseBody()); return apiPost<MessageT>(`/drafts/${enc(draft.draftId)}/send`, { sendAt }) }
    if (draft.replyTo && isReply) return apiPost<MessageT>(`/messages/${enc(draft.replyTo.messageId)}/reply`, { text: f.body, replyAll: mode === "replyAll", attachments: atts(), sendAt, idempotencyKey: idem })
    if (draft.replyTo) return apiPost<MessageT>(`/messages/${enc(draft.replyTo.messageId)}/forward`, { to: splitR(f.to), text: f.body || undefined, sendAt, idempotencyKey: idem })
    return apiPost<MessageT>("/messages", { ...baseBody(), sendAt, idempotencyKey: idem })
  }, { keys: MKEYS, ok: (m) => { toast.success(m.status === "scheduled" ? "Scheduled" : m.status === "pending_approval" ? "Held for approval" : m.status === "failed" ? "Send failed" : "Sent", { action: { label: "View", onClick: () => void nav({ to: "/app/mail", search: { folder: m.status === "scheduled" ? "scheduled" : m.status === "pending_approval" ? "pending" : "sent", t: m.threadId } }) } }); onClose() }, err: (e) => setError(e instanceof ApiFailure && e.tag === "QuotaExceeded" ? `Plan limit reached. ${e.message}` : e instanceof Error ? e.message : "Error") })
  const saveDraft = useMut(() => draft.draftId ? apiPatch<MessageT>(`/drafts/${enc(draft.draftId)}`, baseBody()) : draft.replyTo && isReply ? apiPost<MessageT>("/drafts", { replyToMessageId: draft.replyTo.messageId, replyAll: mode === "replyAll", text: f.body, attachments: atts() }) : apiPost<MessageT>("/drafts", baseBody()), { keys: MKEYS, msg: "Draft saved", ok: onClose, err: (e) => { setU({ confirm: false }); setError(e instanceof Error ? e.message : "Error") } })

  const busy = send.isPending || saveDraft.isPending, reqClose = () => { if (!busy) dirty ? setU({ confirm: true }) : onClose() }
  const submit = (sendAt?: Date) => {
    if (busy) return; const r = recips(); setError(null)
    if (!isReply) { if (!r.to.length) return setError("Add a recipient."); const bad = [...r.to, ...r.cc, ...r.bcc].filter((x) => !parseAddress(x)); if (bad.length) return setError(`Invalid: ${bad.join(", ")}`) }
    if (mode === "new" && !f.from) return setError("Choose an inbox.")
    if (!f.body.trim() && !files.length && !exAtts.length && mode !== "forward") return setError("Write a message or attach a file.")
    if (sendAt && (Number.isNaN(sendAt.getTime()) || sendAt.getTime() <= Date.now() + 30_000)) return setError("Pick a future time.")
    send.mutate(sendAt?.toISOString())
  }
  const onKey = (e: RKey) => { if ((e.metaKey || e.ctrlKey) && e.key === "Enter") { e.preventDefault(); submit(ui.sched ? new Date(f.sendAt) : undefined) } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s" && canDraft) { e.preventDefault(); saveDraft.mutate() } else if (e.key === "Escape" && !ui.confirm) { e.preventDefault(); e.stopPropagation(); reqClose() } }
  const addFiles = async (list: FileList | null) => { if (!list) return; const inc = [...list]; if (inc.reduce((s, x) => s + x.size, totB) > maxMb * 1048576) return setError(`Max ${maxMb} MB.`); const next = await Promise.all(inc.map(async (x) => ({ id: `${x.name}-${Math.random().toString(36).slice(2, 7)}`, filename: x.name, contentType: x.type || "application/octet-stream", size: x.size, content: await readB64(x) }))); setFiles((c) => [...c, ...next]) }
  const title = draft.draftId ? "Draft" : mode === "reply" ? "Reply" : mode === "replyAll" ? "Reply all" : mode === "forward" ? "Forward" : "New message"
  const Icon = draft.draftId ? FileText : mode === "reply" ? Reply : mode === "replyAll" ? ReplyAll : mode === "forward" ? Forward : Send, inp = "min-w-0 flex-1 bg-transparent py-2 text-[13.5px] outline-none"

  return (
    <>
      <div role="region" aria-label={title} onKeyDown={onKey} className="fixed inset-0 z-40 flex flex-col overflow-hidden bg-surface shadow-pop animate-pop sm:inset-auto sm:right-6 sm:bottom-4 sm:h-[min(580px,calc(100dvh-2rem))] sm:w-[520px] sm:rounded-xl sm:border sm:border-line">
        <div className="row h-11 shrink-0 border-b border-line bg-bg-subtle/60 pr-2 pl-4"><Icon className="size-3.5 text-muted" /><span className="min-w-0 flex-1 truncate text-[13px] font-semibold">{title}</span><button onClick={reqClose} className="ibtn" aria-label="Close"><X className="size-4" /></button></div>
        <div className="shrink-0 border-b border-line">
          <CRow label="From">{mode === "new" ? <select aria-label="From" value={f.from} onChange={(e) => set({ from: e.target.value })} className={inp}>{!inboxes.length ? <option value="">No inboxes</option> : inboxes.map((i) => <option key={i.id} value={i.address}>{i.address}</option>)}</select> : <span className="truncate py-2 text-[13.5px] text-ink-2">{f.from || "original inbox"}</span>}</CRow>
          {isReply ? <CRow label="To"><span className="truncate py-2 text-[13.5px] text-ink-2">{draft.to || "sender"}{mode === "replyAll" ? " + all" : ""}</span></CRow> : <>
            <CRow label="To" trailing={mode === "new" && <div className="flex gap-1 t-xs">{!ui.cc && <button onClick={() => setU({ cc: true })}>Cc</button>}{!ui.bcc && <button onClick={() => setU({ bcc: true })}>Bcc</button>}</div>}><input aria-label="To" autoFocus value={f.to} onChange={(e) => set({ to: e.target.value })} placeholder="name@example.com" className={inp} /></CRow>
            {ui.cc && <CRow label="Cc"><input aria-label="Cc" value={f.cc} onChange={(e) => set({ cc: e.target.value })} className={inp} /></CRow>}
            {ui.bcc && <CRow label="Bcc"><input aria-label="Bcc" value={f.bcc} onChange={(e) => set({ bcc: e.target.value })} className={inp} /></CRow>}
          </>}
          <CRow label="Subject">{mode === "new" ? <input aria-label="Subject" value={f.subject} onChange={(e) => set({ subject: e.target.value })} placeholder="Subject" className={cn(inp, "font-medium")} /> : <span className="truncate py-2 text-[13.5px] font-medium">{f.subject}</span>}</CRow>
        </div>
        <div className="scrollbar-thin flex min-h-0 flex-1 flex-col overflow-y-auto">
          <textarea aria-label="Message" value={f.body} onChange={(e) => set({ body: e.target.value })} placeholder="Write your message…" className="min-h-[160px] w-full flex-1 resize-none bg-transparent px-4 py-3 text-[14px] leading-relaxed outline-none" />
          {draft.replyTo?.quoted && <div className="px-4 pb-3"><button onClick={() => setU({ quoted: !ui.quoted })} className="rounded px-1.5 t-xs ring-1 ring-line">{ui.quoted ? "Hide" : "•••"}</button>{ui.quoted && <div className="mt-2 border-l-2 border-line pl-3 t-xs whitespace-pre-wrap">{draft.replyTo.quoted}</div>}</div>}
          {(exAtts.length > 0 || files.length > 0) && <div className="flex flex-wrap gap-1.5 px-4 pb-3">{exAtts.map((n) => <span key={n} className="chip h-7 t-xs"><Paperclip className="size-3" />{n}</span>)}{files.map((x) => <span key={x.id} className="chip h-7 pr-1 text-[12px]"><Paperclip className="size-3 text-muted" />{x.filename}<button onClick={() => setFiles((c) => c.filter((y) => y.id !== x.id))} className="ibtn size-5" aria-label="Remove"><X className="size-3" /></button></span>)}</div>}
        </div>
        {error && <div role="alert" className="mx-3 mb-2 row rounded-lg border border-danger/20 bg-danger-soft px-3 py-2 text-[12.5px] text-danger"><AlertCircle className="size-3.5 shrink-0" /><span className="flex-1">{error}</span><button onClick={() => setError(null)}><X className="size-3.5" /></button></div>}
        {ui.sched && <div className="mx-3 mb-2 row-b flex-wrap rounded-lg border border-line bg-bg-subtle/60 px-3 py-2"><input type="datetime-local" value={f.sendAt} min={toLoc(new Date())} onChange={(e) => set({ sendAt: e.target.value })} className="h-[30px] rounded border border-line bg-surface px-2 text-[13px] dark:[color-scheme:dark]" /><span className="flex gap-1.5"><Button variant="ghost" size="sm" onClick={() => setU({ sched: false })}>Cancel</Button><Button size="sm" loading={send.isPending} onClick={() => submit(new Date(f.sendAt))}>Schedule</Button></span></div>}
        <div className="flex shrink-0 items-center gap-1 border-t border-line px-3 py-2.5">
          <Button onClick={() => submit()} loading={send.isPending}>Send</Button>
          <Button variant="ghost" size="icon-sm" title="Schedule" onClick={() => setU({ sched: !ui.sched })} aria-label="Schedule"><CalendarClock /></Button>
          {mode !== "forward" && <Button variant="ghost" size="icon-sm" title="Attach" onClick={() => fIn.current?.click()} aria-label="Attach" disabled={exAtts.length > 0}><Paperclip /></Button>}
          {canDraft && <Button variant="ghost" size="icon-sm" title={`Save draft (${modKey()}S)`} onClick={() => saveDraft.mutate()} loading={saveDraft.isPending} aria-label="Save draft" disabled={send.isPending}>{!saveDraft.isPending && <Save />}</Button>}
          <input ref={fIn} type="file" multiple className="hidden" onChange={(e) => void addFiles(e.target.files).then(() => (e.target.value = ""))} />
          {files.length > 0 && <span className="t-xs">{formatBytes(totB)} / {maxMb} MB</span>}
          <span className="ml-auto" /><Button variant="ghost" size="icon-sm" title="Discard" onClick={reqClose} aria-label="Discard"><Trash2 /></Button>
        </div>
      </div>
      <Modal open={ui.confirm} onOpenChange={(o) => setU({ confirm: o })} role="alertdialog" className="pop-box top-[20vh] max-w-md rounded-xl p-6">
        <h2 className="text-base font-semibold">{canDraft ? "Save as draft?" : "Discard message?"}</h2>
        <div className="mt-6 row"><Button variant="danger-ghost" onClick={onClose}>Discard</Button><span className="ml-auto row"><Button variant="secondary" onClick={() => setU({ confirm: false })}>Cancel</Button>{canDraft && <Button loading={saveDraft.isPending} onClick={() => saveDraft.mutate()}>Save draft</Button>}</span></div>
      </Modal>
    </>
  )
}
