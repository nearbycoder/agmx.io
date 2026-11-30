import { keepPreviousData, useInfiniteQuery, useMutation, useQueryClient, type InfiniteData } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import { AlertTriangle, Archive, ArchiveRestore, ArrowLeft, CalendarDays, CheckCircle2, ChevronDown, Clock, Copy, Download, ExternalLink, EyeOff, FileText, Forward, Inbox, KeyRound, Layers, Link2, MailOpen, Package, Paperclip, Pencil, Receipt, Reply, ReplyAll, Send, ShieldAlert, ShieldCheck, ShieldQuestion, Star, Trash2, X } from "lucide-react"
import { forwardRef, useEffect, useRef, useState, type ReactNode } from "react"
import { toast } from "sonner"
import { QueryError } from "~/components/dashboard"
import { ActionMenu, AgentAvatar, Badge, Button, copyText, Kbd, Modal, SenderAvatar, Skeleton } from "~/components/ui"
import { ApiFailure, apiDel, apiGet, apiPatch, apiPost, enc, errorMessage, qk, useMut, useThread } from "~/lib/api"
import { cn, formatBytes, fullDate, mailTime, messageDate, modKey } from "~/lib/utils"
import type { AgentT, FolderT, MessagePageT, MessageSummaryT, MessageT, ThreadT } from "~/shared/api/domain"
import { HtmlFrame, PlainBody } from "./email-body"

export type FolderId = FolderT
export type ReplyMode = "reply" | "replyAll" | "forward"
interface MailFilters { inboxId?: string; folder?: FolderId; q?: string; unread?: "true" }
interface MessagePatch { isRead?: boolean; isStarred?: boolean; isArchived?: boolean; isSpam?: boolean; labels?: ReadonlyArray<string> }
export const UNSENT = new Set(["draft", "scheduled", "pending_approval", "rejected"])
export const latestMessage = <M extends { status: string }>(ms: ReadonlyArray<M>): M | undefined => [...ms].reverse().find((m) => !UNSENT.has(m.status)) ?? ms[ms.length - 1]
export const formatWhen = (iso: string) => new Date(iso).toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })
export const matchesFolder = (m: MessageSummaryT, f: string) => f === "inbox" ? m.direction === "inbound" && !m.isArchived && !m.isSpam : f === "sent" ? m.direction === "outbound" && !UNSENT.has(m.status) : f === "drafts" ? m.status === "draft" : f === "scheduled" ? m.status === "scheduled" : f === "pending" ? m.status === "pending_approval" || m.status === "rejected" : f === "starred" ? m.isStarred && !UNSENT.has(m.status) : f === "archived" ? m.isArchived && !UNSENT.has(m.status) : f === "spam" ? m.isSpam && !UNSENT.has(m.status) : !UNSENT.has(m.status)

export const useMailList = (f: MailFilters) => useInfiniteQuery({ queryKey: qk.messages(f as Record<string, unknown>), queryFn: ({ pageParam }) => apiGet<MessagePageT>("/messages", { inboxId: f.inboxId, folder: f.folder, q: f.q || undefined, unread: f.unread, limit: 40, cursor: pageParam ?? undefined }), initialPageParam: null as string | null, getNextPageParam: (l) => l.nextCursor, placeholderData: keepPreviousData })
export const useMailActions = () => {
  const qc = useQueryClient(), settle = () => { for (const k of [["messages"], ["thread"], qk.inboxes, qk.agents]) void qc.invalidateQueries({ queryKey: k }) }
  const prep = async (ids: ReadonlyArray<string>, p: MessagePatch | "delete") => {
    await Promise.all([qc.cancelQueries({ queryKey: ["messages"] }), qc.cancelQueries({ queryKey: ["thread"] })])
    const s = new Set(ids), fn = <T extends { id: string }>(l: ReadonlyArray<T>) => p === "delete" ? l.filter((m) => !s.has(m.id)) : l.map((m) => (s.has(m.id) ? { ...m, ...p } : m))
    qc.setQueriesData<InfiniteData<MessagePageT> | MessagePageT>({ queryKey: ["messages"] }, (o) => !o ? o : "pages" in o ? { ...o, pages: o.pages.map((pg) => ({ ...pg, messages: fn(pg.messages) })) } : "messages" in o ? { ...o, messages: fn(o.messages) } : o)
    qc.setQueriesData<ThreadT & { messages: MessageT[] }>({ queryKey: ["thread"] }, (o) => (o?.messages ? { ...o, messages: fn(o.messages) } : o))
  }
  const update = useMutation({ mutationFn: ({ ids, patch }: { ids: ReadonlyArray<string>; patch: MessagePatch }) => Promise.all(ids.map((id) => apiPatch(`/messages/${enc(id)}`, patch))), onMutate: ({ ids, patch }) => prep(ids, patch), onError: (e) => toast.error(errorMessage(e)), onSettled: settle })
  const remove = useMutation({ mutationFn: (ids: ReadonlyArray<string>) => Promise.all(ids.map((id) => apiDel(`/messages/${enc(id)}`))), onMutate: (ids) => prep(ids, "delete"), onSuccess: (_, ids) => toast.success(ids.length > 1 ? `${ids.length} deleted` : "Deleted"), onError: (e) => toast.error(errorMessage(e)), onSettled: settle })
  return { update: (ids: ReadonlyArray<string>, patch: MessagePatch) => update.mutate({ ids, patch }), remove: (ids: ReadonlyArray<string>) => remove.mutate(ids) }
}

export const FOLDERS = [{ id: "inbox", label: "Inbox", icon: Inbox }, { id: "starred", label: "Starred", icon: Star }, { id: "sent", label: "Sent", icon: Send }, { id: "drafts", label: "Drafts", icon: FileText }, { id: "scheduled", label: "Scheduled", icon: Clock }, { id: "pending", label: "Held", icon: ShieldQuestion }, { id: "archived", label: "Archived", icon: Archive }, { id: "spam", label: "Spam", icon: ShieldAlert }, { id: "all", label: "All mail", icon: Layers }] as const
const ST: Record<string, ["ok" | "warn" | "danger" | "neutral" | "info", string, string]> = { sending: ["warn", "Sending", "text-warn"], sent: ["info", "Sent", ""], delivered: ["ok", "Delivered", ""], bounced: ["danger", "Bounced", "text-danger"], complained: ["danger", "Complaint", "text-danger"], failed: ["danger", "Failed", "text-danger"], draft: ["neutral", "Draft", "text-danger/90"], scheduled: ["info", "Scheduled", "text-info"], pending_approval: ["warn", "Awaiting approval", "text-warn"], rejected: ["danger", "Rejected", "text-danger"] }

export function FolderPane({ folder, inbox, agents }: { folder: FolderId; inbox?: string; agents: ReadonlyArray<AgentT> }) {
  const inboxes = agents.flatMap((a) => a.inboxes.map((i) => ({ ...i, agent: a }))), total = inboxes.reduce((s, i) => s + i.unreadCount, 0), sel = inbox ? (inboxes.find((i) => i.id === inbox)?.unreadCount ?? 0) : total
  const rc = (on: boolean) => cn("nav-item text-[13px]", on && "bg-bg-subtle font-medium text-ink")
  return (
    <nav aria-label="Mail folders" className="scrollbar-thin flex h-full w-[224px] shrink-0 flex-col overflow-y-auto border-r border-line bg-bg px-3 py-4">
      {FOLDERS.map((f) => <Link key={f.id} to="/app/mail" search={(p) => ({ inbox: p.inbox, q: p.q, folder: f.id === "inbox" ? undefined : f.id })} className={rc(folder === f.id)}><f.icon className="size-4 text-muted" />{f.label}{f.id === "inbox" && sel > 0 && <span className="ml-auto text-[12px] font-semibold tabular-nums">{sel}</span>}</Link>)}
      <div className="eyebrow mt-5 mb-1.5 px-2.5">Inboxes</div>
      <Link to="/app/mail" search={(p) => ({ folder: p.folder, q: p.q })} className={rc(!inbox)}><Layers className="size-4 text-muted" />All inboxes{total > 0 && <span className="ml-auto t-xs tabular-nums">{total}</span>}</Link>
      {inboxes.map((i) => <Link key={i.id} to="/app/mail" search={(p) => ({ folder: p.folder, q: p.q, inbox: i.id })} title={i.address} className={rc(inbox === i.id)}><AgentAvatar name={i.agent.name} color={i.agent.color} size="xs" /><span className="min-w-0 flex-1 truncate">{i.localPart}<span className="text-[12px] text-faint">@{i.domain}</span></span>{i.unreadCount > 0 && <span className="ml-auto text-[12px] font-semibold tabular-nums">{i.unreadCount}</span>}</Link>)}
    </nav>
  )
}

export const MessageRow = forwardRef<HTMLDivElement, { m: MessageSummaryT; inbox?: { address: string; agentName: string; color: string }; active: boolean; focused: boolean; showInbox: boolean; onOpen: () => void; onStar: () => void }>(({ m, inbox, active, focused, showInbox, onOpen, onStar }, ref) => {
  const unread = !m.isRead && m.direction === "inbound", code = m.extracted.codes[0], st = ST[m.status], risk = m.direction === "inbound" && m.security && m.security.risk !== "low" ? m.security.risk : null
  const who = m.direction === "outbound" ? `To ${m.to[0]?.name || m.to[0]?.address || "(none)"}${m.to.length > 1 ? ` +${m.to.length - 1}` : ""}` : m.from.name || m.from.address
  return (
    <div ref={ref} role="option" aria-selected={active} tabIndex={-1} onClick={onOpen} className={cn("group relative cursor-default border-b border-line/70 py-2.5 pr-4 pl-7 select-none", active ? "bg-bg-subtle" : focused ? "bg-bg-subtle/70" : "hover:bg-bg-subtle/50")}>
      {active && <span className="absolute inset-y-0 left-0 w-0.5 bg-ink" />}
      {unread && <span className="absolute top-[17px] left-3 size-[7px] rounded-full bg-accent" aria-label="Unread" />}
      <div className="row">
        {showInbox && inbox && <AgentAvatar name={inbox.agentName} color={inbox.color} size="xs" className="size-4 text-[8px]" />}
        <span className={cn("min-w-0 truncate text-[13.5px]", unread ? "font-semibold" : "text-ink-2")}>{who}</span>
        {st?.[2] && <span className={cn("shrink-0 text-[11.5px] font-medium", st[2])}>{st[1]}</span>}
        <span className="ml-auto flex shrink-0 items-center gap-1.5">
          {risk && <ShieldAlert className={cn("size-3.5", risk === "high" ? "text-danger" : "text-warn")} />}
          {m.attachmentCount > 0 && <Paperclip className="size-3 text-faint" />}{m.isStarred && <Star className="size-3 fill-warn text-warn" />}
          <span className={cn("text-[12px] tabular-nums", unread ? "font-medium" : "text-muted")}>{mailTime(m.status === "scheduled" && m.sendAt ? m.sendAt : m.createdAt)}</span>
        </span>
      </div>
      <p className="mt-0.5 truncate text-[13px]"><span className={unread ? "font-medium" : "text-ink-2"}>{m.subject || "(no subject)"}</span>{m.snippet && <span className="text-muted"> — {m.snippet}</span>}</p>
      {!m.isStarred && <button type="button" onClick={(e) => { e.stopPropagation(); onStar() }} aria-label="Star" className="absolute right-3 bottom-2 p-1 text-faint opacity-0 hover:text-ink group-hover:opacity-100"><Star className="size-3.5" /></button>}
      {(code || m.labels.length > 0) && <div className="mt-1.5 flex flex-wrap gap-1.5">{code && <button type="button" onClick={(e) => { e.stopPropagation(); void copyText(code, `Code ${code} copied`) }} className="rounded bg-accent-soft px-1.5 font-mono text-[11.5px] font-medium text-accent-ink">{code}</button>}{m.labels.map((l) => <span key={l} className="rounded px-1.5 text-[11.5px] text-muted ring-1 ring-line">{l}</span>)}</div>}
    </div>
  )
})
export const ListSkeleton = () => <div className="p-4 stack-sm">{[0, 1, 2, 3, 4, 5].map((i) => <Skeleton key={i} className="h-12" />)}</div>
export function LoadMoreSentinel({ onVisible, disabled }: { onVisible: () => void; disabled: boolean }) {
  const ref = useRef<HTMLDivElement>(null), cb = useRef(onVisible); cb.current = onVisible
  useEffect(() => { const el = ref.current; if (!el || disabled) return; const o = new IntersectionObserver((e) => e[0]?.isIntersecting && cb.current(), { rootMargin: "200px" }); o.observe(el); return () => o.disconnect() }, [disabled])
  return <div ref={ref} className="h-1" />
}
const KEYS = [["j / k", "Next / Prev"], ["o / esc", "Open / Close"], ["/", "Search"], ["c", "Compose"], ["r / a / f", "Reply / All / Fwd"], ["e / s / u", "Archive / Star / Unread"], ["#", "Delete"], ["⌘K", "Palette"], ["⌘↵ / ⌘S", "Send / Draft"]] as const
export const ShortcutsDialog = ({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) => (
  <Modal open={open} onOpenChange={onOpenChange} title="Keyboard shortcuts" className="max-w-md"><div className="divide-y divide-line">{KEYS.map(([k, l]) => <div key={k} className="row-b py-2 text-[13px]"><span className="text-ink-2">{l}</span><Kbd>{k.replace("⌘", modKey())}</Kbd></div>)}</div></Modal>
)

const isHttp = (v: string) => /^https?:\/\//i.test(v)
const fmtMoney = (n: number, c: string | null) => { if (!c) return n.toFixed(2); try { return n.toLocaleString(undefined, { style: "currency", currency: c }) } catch { return `${n.toFixed(2)} ${c}` } }
const TBtn = ({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }) => <Button variant="ghost" size="icon-sm" title={label} onClick={onClick} aria-label={label}>{children}</Button>
const StatusBadge = ({ status, sendAt }: { status: string; sendAt?: string | null }) => { const s = ST[status]; return <Badge tone={s?.[0] ?? "neutral"}>{status === "scheduled" && sendAt ? `Scheduled · ${formatWhen(sendAt)}` : (s?.[1] ?? status)}</Badge> }
const NOTE_T = { info: "border-info/20 bg-info-soft text-info", warn: "border-warn/25 bg-warn-soft text-warn", danger: "border-danger/20 bg-danger-soft text-danger", neutral: "border-line bg-bg-subtle/60 text-muted" } as const
const Note = ({ icon, tone, action, children }: { icon: ReactNode; tone: keyof typeof NOTE_T; action?: ReactNode; children: ReactNode }) => <div className={cn("mt-3 flex flex-wrap items-center gap-3 rounded-lg border px-3 py-2 text-[12.5px] [&>svg]:size-4 [&>svg]:shrink-0", NOTE_T[tone])}>{icon}<span className="min-w-0 flex-1 text-ink-2">{children}</span>{action}</div>

export function ThreadView({ threadId, onClose, onReply, onDelete, onArchived, onEditDraft }: { threadId: string; onClose: () => void; onReply: (m: MessageT, mode: ReplyMode) => void; onDelete: (ids: ReadonlyArray<string>, empty?: boolean) => void; onArchived: () => void; onEditDraft: (m: MessageT) => void }) {
  const { data: thread, isLoading, error, refetch } = useThread(threadId), actions = useMailActions(), [expanded, setExpanded] = useState<Set<string>>(new Set())
  const msgs = thread?.messages ?? [], latest = latestMessage(msgs), replyable = msgs.some((m) => !UNSENT.has(m.status)), latestIn = [...msgs].reverse().find((m) => m.direction === "inbound"), ids = msgs.map((m) => m.id)
  const arch = msgs.some((m) => m.direction === "inbound") ? msgs.filter((m) => m.direction === "inbound") : msgs, allArch = arch.length > 0 && arch.every((m) => m.isArchived), anySpam = msgs.some((m) => m.isSpam), starred = latest?.isStarred ?? false

  useEffect(() => {
    if (!thread) return
    setExpanded(new Set(thread.messages.filter((m, i) => i === thread.messages.length - 1 || (!m.isRead && m.direction === "inbound")).map((m) => m.id)))
    const unread = thread.messages.filter((m) => m.direction === "inbound" && !m.isRead).map((m) => m.id); if (unread.length) actions.update(unread, { isRead: true })
  }, [threadId, thread?.messages.length])

  if (isLoading) return <div className="p-6 stack"><Skeleton className="h-6 w-2/3" /><Skeleton className="h-24 w-full" /></div>
  if (!thread) return !error || (error instanceof ApiFailure && error.tag === "NotFound") ? <div className="flex h-full flex-col items-center justify-center gap-3 p-8"><p className="t-sub">Conversation not found.</p><Button variant="secondary" size="sm" onClick={onClose}>Close</Button></div> : <div className="flex h-full items-center justify-center p-6"><QueryError error={error} onRetry={() => void refetch()} what="conversation" /></div>

  const parts = thread.participants.length ? thread.participants : [...new Map(msgs.flatMap((m) => [m.from, ...m.to]).map((a) => [a.address, a])).values()]
  const tools: Array<[string, ReactNode, () => void] | false> = [
    ["Close (Esc)", <><ArrowLeft className="md:hidden" /><X className="hidden md:block" /></>, onClose],
    [allArch ? "Move to inbox" : "Archive (E)", allArch ? <ArchiveRestore /> : <Archive />, () => { actions.update(ids, { isArchived: !allArch }); if (!allArch) onArchived() }],
    Boolean(latestIn) && [anySpam ? "Not spam" : "Spam", anySpam ? <ShieldCheck /> : <ShieldAlert />, () => { actions.update(ids, { isSpam: !anySpam }); toast.success(anySpam ? "Inbox" : "Spam"); onArchived() }],
    Boolean(latestIn) && ["Mark unread (U)", <MailOpen />, () => { actions.update([latestIn!.id], { isRead: false }); onClose() }],
    [starred ? "Unstar (S)" : "Star (S)", <Star className={cn(starred && "fill-warn text-warn")} />, () => latest && actions.update([latest.id], { isStarred: !starred })],
    ["Delete (#)", <Trash2 />, () => onDelete(ids, true)]
  ]
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-[52px] shrink-0 items-center gap-0.5 border-b border-line px-3">
        {tools.filter((x): x is [string, ReactNode, () => void] => Boolean(x)).map(([l, ic, fn]) => <TBtn key={l} label={l} onClick={fn}>{ic}</TBtn>)}
        <div className="ml-auto"><ActionMenu label="More" items={[{ label: "Copy thread id", icon: <Copy />, onSelect: () => void copyText(thread.id) }, latest && { label: "Copy message id", icon: <Copy />, onSelect: () => void copyText(latest.id) }]} /></div>
      </div>
      <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-3xl px-5 pt-7 pb-12 sm:px-8">
          <h1 className="text-[20px] font-semibold">{thread.subject || "(no subject)"}</h1>
          <p className="mt-1 t-sub">{parts.slice(0, 5).map((p) => p.name || p.address).join(", ")} · {msgs.length} msg{msgs.length === 1 ? "" : "s"}</p>
          <div className="mt-6 border-t border-line">
            {msgs.map((m) => expanded.has(m.id)
              ? <MessageItem key={m.id} message={m} collapsible={msgs.length > 1} onCollapse={() => setExpanded((s) => new Set([...s].filter((x) => x !== m.id)))} onReply={(mode) => onReply(m, mode)} onStar={() => actions.update([m.id], { isStarred: !m.isStarred })} onDelete={() => onDelete([m.id], ids.length === 1)} onEditDraft={() => onEditDraft(m)} />
              : <button key={m.id} type="button" onClick={() => setExpanded((s) => new Set([...s, m.id]))} className="row-h flex h-11 w-full items-center gap-3 border-b border-line text-left"><SenderAvatar name={m.from.name} address={m.from.address} className="size-6 text-[9px]" /><span className="w-40 shrink-0 truncate text-[13px] font-medium">{m.from.name || m.from.address}</span>{UNSENT.has(m.status) && <StatusBadge status={m.status} sendAt={m.sendAt} />}<span className="min-w-0 flex-1 truncate t-sub">{m.snippet}</span><span className="t-xs tabular-nums">{mailTime(m.createdAt)}</span></button>)}
          </div>
          {latest && replyable && <div className="mt-6 flex flex-wrap gap-2">{([["reply", Reply, "Reply", latestIn ?? latest], ["replyAll", ReplyAll, "Reply all", latestIn ?? latest], ["forward", Forward, "Forward", latest]] as const).map(([md, I, l, target]) => <Button key={md} variant="secondary" size="sm" onClick={() => onReply(target, md)}><I /> {l}</Button>)}</div>}
        </div>
      </div>
    </div>
  )
}

const ExtRow = ({ icon, children }: { icon: ReactNode; children: ReactNode }) => <div className="flex flex-wrap items-center gap-2.5 px-3 py-2 [&>svg]:size-3.5 [&>svg]:text-muted">{icon}{children}</div>
function MessageItem({ message: m, collapsible, onCollapse, onReply, onStar, onDelete, onEditDraft }: { message: MessageT; collapsible: boolean; onCollapse: () => void; onReply: (mode: ReplyMode) => void; onStar: () => void; onDelete: () => void; onEditDraft: () => void }) {
  const [view, setView] = useState<"safe" | "original">(() => (m.security?.risk === "high" ? "safe" : "original")), [why, setWhy] = useState(false), [openAtt, setOpenAtt] = useState<Record<string, boolean>>({})
  const cancel = useMut((id: string) => apiPost<MessageT>(`/messages/${enc(id)}/cancel`), { keys: [["messages"], ["thread"]], msg: "Moved to Drafts" })
  const unsent = UNSENT.has(m.status), recips = [...m.to, ...m.cc, ...m.bcc], files = m.attachments.filter((a) => !a.inline)
  const verdicts = (["spf", "dkim", "dmarc"] as const).map((k) => [k, m.verdicts[k]] as const).filter(([, v]) => v), ex = m.extracted, actLinks = ex.links.filter((l) => ["verify", "login", "reset"].includes(l.kind)).slice(0, 3)
  const sec = m.direction === "inbound" ? m.security : null, quarantined = m.verdicts.virus?.toUpperCase() === "FAIL"
  const banner = m.status === "scheduled" ? [<Clock />, "info", `Scheduled ${m.sendAt ? formatWhen(m.sendAt) : ""}.`, <Button variant="secondary" size="sm" loading={cancel.isPending} onClick={() => cancel.mutate(m.id)}>Cancel</Button>]
    : m.status === "pending_approval" ? [<ShieldAlert />, "warn", m.heldReason ?? "Held for approval.", <Button asChild variant="secondary" size="sm"><Link to="/app/approvals">Review</Link></Button>]
    : m.status === "rejected" ? [<AlertTriangle />, "danger", m.error ?? "Rejected."]
    : m.status === "draft" ? [<Pencil />, "neutral", "Unsent draft.", <Button variant="secondary" size="sm" onClick={onEditDraft}>Edit draft</Button>] : null
  return (
    <article className="border-b border-line py-5">
      <header className={cn("flex items-start gap-3", collapsible && "cursor-pointer")} onClick={(e) => { if (collapsible && !(e.target as HTMLElement).closest("button,a")) onCollapse() }}>
        <SenderAvatar name={m.from.name} address={m.from.address} className="mt-0.5" />
        <div className="min-w-0 flex-1"><div className="flex items-baseline gap-2"><span className="truncate text-[14px] font-semibold">{m.from.name || m.from.address}</span>{m.from.name && <span className="hidden truncate t-xs font-mono sm:inline">{m.from.address}</span>}</div><div className="truncate text-[12.5px] text-muted">{recips.length ? `To ${recips.slice(0, 4).map((r) => r.name || r.address).join(", ")}` : "Undisclosed"}</div></div>
        <div className="flex shrink-0 items-center"><span className="mr-1.5 t-xs tabular-nums" title={fullDate(m.createdAt)}>{messageDate(m.createdAt)}</span><TBtn label={m.isStarred ? "Unstar" : "Star"} onClick={onStar}><Star className={cn(m.isStarred && "fill-warn text-warn")} /></TBtn><ActionMenu label="Actions" items={[m.status === "draft" && { label: "Edit draft", icon: <Pencil />, onSelect: onEditDraft }, m.status === "scheduled" && { label: "Cancel scheduled", icon: <Clock />, onSelect: () => cancel.mutate(m.id) }, !unsent && { label: "Reply", icon: <Reply />, shortcut: "R", onSelect: () => onReply("reply") }, !unsent && { label: "Reply all", icon: <ReplyAll />, shortcut: "A", onSelect: () => onReply("replyAll") }, !unsent && { label: "Forward", icon: <Forward />, shortcut: "F", onSelect: () => onReply("forward") }, { label: "Copy id", icon: <Copy />, sep: true, onSelect: () => void copyText(m.id) }, { label: "Delete", icon: <Trash2 />, danger: true, sep: true, onSelect: onDelete }]} /></div>
      </header>
      <div className="sm:pl-11">
        {((m.direction === "outbound" && !unsent) || m.isSpam || verdicts.length > 0) && <div className="mt-2 flex flex-wrap items-center gap-3 t-xs">{m.direction === "outbound" && !unsent && <StatusBadge status={m.status} sendAt={m.sendAt} />}{m.isSpam && <span className="font-medium text-danger">Spam</span>}{verdicts.length > 0 && <span>{verdicts.map(([k, v]) => `${k.toUpperCase()} ${String(v).toLowerCase()}`).join(" · ")}</span>}</div>}
        {m.error && ["failed", "bounced", "complained"].includes(m.status) && <Note icon={<AlertTriangle />} tone="danger">{m.error}</Note>}
        {banner && <Note icon={banner[0]} tone={banner[1] as keyof typeof NOTE_T} action={banner[3]}>{banner[2]}</Note>}
        {sec && (sec.risk !== "low" || sec.hiddenContent) && <Note icon={sec.risk === "low" ? <EyeOff /> : <ShieldAlert />} tone={sec.risk === "high" ? "danger" : sec.risk === "medium" ? "warn" : "neutral"} action={<div className="inline-flex rounded bg-surface p-0.5 ring-1 ring-line">{(["safe", "original"] as const).map((v) => <button key={v} type="button" onClick={() => setView(v)} className={cn("rounded px-2 py-0.5 text-[11.5px] capitalize", view === v ? "bg-bg-subtle font-medium text-ink" : "text-muted")}>{v}</button>)}</div>}><span>{sec.sender === "failed" ? "Failed sender checks — codes/links withheld." : sec.risk === "low" ? "Hidden content stripped." : "Suspicious content detected."}</span>{sec.reasons.length > 0 && <button type="button" onClick={() => setWhy((w) => !w)} className="ml-2 underline">{why ? "Hide" : "Why?"}</button>}{why && <ul className="mt-1 list-disc pl-4">{sec.reasons.map((r) => <li key={r}>{r}</li>)}</ul>}</Note>}
        {m.direction === "inbound" && (ex.codes.length > 0 || actLinks.length > 0 || ex.events.length > 0 || Boolean(ex.receipt) || ex.tracking.length > 0) && (
          <div className="mt-3 divide-y divide-line overflow-hidden rounded-lg border border-line bg-bg-subtle/60 text-[13px]">
            {(ex.codes.length > 0 || actLinks.length > 0) && <ExtRow icon={<KeyRound />}>{ex.codes.map((c) => <button key={c} type="button" onClick={() => void copyText(c, `Code ${c} copied`)} className="row rounded bg-accent-soft px-2 py-0.5 font-mono font-semibold text-accent-ink">{c}<Copy className="size-3" /></button>)}{actLinks.map((l) => isHttp(l.url) ? <a key={l.url} href={l.url} target="_blank" rel="noreferrer noopener" className="chip h-7">{l.kind === "verify" ? <CheckCircle2 className="size-3.5 text-ok" /> : <Link2 className="size-3.5 text-muted" />}{l.text || l.kind}<ExternalLink className="size-3 text-faint" /></a> : null)}</ExtRow>}
            {ex.events.map((ev, i) => <ExtRow key={i} icon={<CalendarDays />}><span className="font-medium">{ev.title}</span>{ev.start && <span className="text-muted">{ev.start}</span>}{ev.url && isHttp(ev.url) && <a href={ev.url} target="_blank" rel="noreferrer noopener" className="underline">Link</a>}</ExtRow>)}
            {ex.receipt && <ExtRow icon={<Receipt />}>{ex.receipt.total !== null && <span className="font-semibold">{fmtMoney(ex.receipt.total, ex.receipt.currency)}</span>}{ex.receipt.merchant && <span>{ex.receipt.merchant}</span>}{ex.receipt.orderNumber && <span className="font-mono text-muted">#{ex.receipt.orderNumber}</span>}</ExtRow>}
            {ex.tracking.length > 0 && <ExtRow icon={<Package />}>{ex.tracking.map((t) => <span key={t.number} className="row font-mono text-[12px]">{t.carrier.toUpperCase()} {t.number}{t.url && isHttp(t.url) && <a href={t.url} target="_blank" rel="noreferrer noopener" className="font-sans underline">Track</a>}</span>)}</ExtRow>}
          </div>
        )}
        <div className="mt-4">{view === "safe" && m.direction === "inbound" ? <PlainBody text={m.safeText ?? m.text ?? ""} /> : m.html ? <HtmlFrame html={m.html} attachments={m.attachments} /> : m.text ? <PlainBody text={m.text} /> : <p className="t-sub italic">(empty)</p>}</div>
        {files.length > 0 && <div className="mt-5 grid gap-2 sm:grid-cols-2">{files.map((a) => quarantined ? <div key={a.id} className="row rounded-lg border border-danger/20 bg-danger-soft/50 p-2 text-[13px]"><ShieldAlert className="size-4 text-danger" /><span className="truncate line-through">{a.filename}</span></div>
          : <div key={a.id} className={cn("rounded-lg border border-line", openAtt[a.id] && "sm:col-span-2")}><a href={a.downloadUrl} className="row-h flex items-center gap-3 p-2 pr-3"><FileText className="size-5 shrink-0 text-muted" /><span className="min-w-0 flex-1 text-[13px]"><span className="block truncate font-medium">{a.filename}</span><span className="block t-xs">{formatBytes(a.size)}</span></span><Download className="size-4 text-faint" /></a>{a.extractedText && <><button type="button" onClick={() => setOpenAtt((o) => ({ ...o, [a.id]: !o[a.id] }))} className="flex w-full items-center gap-1 border-t border-line px-3 py-1.5 t-xs"><ChevronDown className={cn("size-3", openAtt[a.id] && "rotate-180")} />{openAtt[a.id] ? "Hide" : "Preview"}</button>{openAtt[a.id] && <pre className="scrollbar-thin max-h-64 overflow-auto border-t border-line bg-bg-subtle/50 p-3 font-mono text-[11.5px] whitespace-pre-wrap">{a.extractedText}</pre>}</>}</div>)}</div>}
      </div>
    </article>
  )
}
