import { createFileRoute, Link, useNavigate } from "@tanstack/react-router"
import { Bot, ChevronDown, Inbox, Keyboard, ListFilter, RefreshCw, Search, X } from "lucide-react"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { toast } from "sonner"
import { useCompose } from "~/components/app/shell"
import { QueryError } from "~/components/dashboard"
import { FolderPane, FOLDERS, latestMessage, ListSkeleton, LoadMoreSentinel, matchesFolder, MessageRow, ShortcutsDialog, ThreadView, UNSENT, useMailActions, useMailList, type FolderId, type ReplyMode } from "~/components/mail/list"
import { ActionMenu, AgentAvatar, Button, ConfirmDialog, EmptyState, Kbd } from "~/components/ui"
import { apiGet, enc, errorMessage, useAgents, useMe, useThread } from "~/lib/api"
import { cn, isTyping, useDocumentTitle } from "~/lib/utils"
import type { MessageSummaryT, MessageT } from "~/shared/api/domain"

export interface MailSearch { inbox?: string; folder?: FolderId; q?: string; t?: string }
const FOLDER_IDS = ["inbox", "sent", "drafts", "scheduled", "pending", "starred", "archived", "spam", "all"] as const
export const Route = createFileRoute("/app/mail")({
  validateSearch: (s: Record<string, unknown>): MailSearch => ({ inbox: typeof s.inbox === "string" ? s.inbox : undefined, folder: FOLDER_IDS.includes(s.folder as FolderId) ? (s.folder as FolderId) : undefined, q: typeof s.q === "string" && s.q ? s.q : undefined, t: typeof s.t === "string" ? s.t : undefined }),
  head: () => ({ meta: [{ title: "Mail — AGMX" }] }),
  component: MailPage
})

function MailPage() {
  const search = Route.useSearch(), navigate = useNavigate({ from: Route.fullPath }), folder: FolderId = search.folder ?? "inbox"
  const compose = useCompose(), actions = useMailActions(), { data: agents, isLoading: agLoad, error: agErr, refetch: refAg } = useAgents(), { data: me } = useMe()
  const [unreadOnly, setUnreadOnly] = useState(false), [query, setQuery] = useState(search.q ?? ""), [cursor, setCursor] = useState(0)
  const [kbNav, setKbNav] = useState(false), [helpOpen, setHelpOpen] = useState(false), [pendingDel, setPendingDel] = useState<{ ids: ReadonlyArray<string>; empty?: boolean } | null>(null)
  const searchRef = useRef<HTMLInputElement>(null), rowRefs = useRef(new Map<string, HTMLDivElement>()), pushedQ = useRef(search.q)

  const messages = useMailList({ inboxId: search.inbox, folder, q: search.q, unread: unreadOnly ? "true" : undefined }), { data: thread } = useThread(search.t)
  const inboxMap = useMemo(() => new Map((agents ?? []).flatMap((a) => a.inboxes.map((i) => [i.id, { address: i.address, agentName: a.name, color: a.color }] as const))), [agents])
  const selectedInbox = search.inbox ? inboxMap.get(search.inbox) : undefined
  const rows = useMemo(() => { const seen = new Set<string>(), out: MessageSummaryT[] = []; for (const p of messages.data?.pages ?? []) for (const m of p.messages) if (!seen.has(m.id) && matchesFolder(m, folder) && (!unreadOnly || !m.isRead)) { seen.add(m.id); out.push(m) }; return out }, [messages.data, folder, unreadOnly])

  useEffect(() => { const h = setTimeout(() => { const n = query.trim() || undefined; if (n !== search.q) { pushedQ.current = n; void navigate({ search: (p) => ({ ...p, q: n }), replace: true }) } }, 250); return () => clearTimeout(h) }, [query])
  useEffect(() => { if (search.q !== pushedQ.current) { pushedQ.current = search.q; setQuery(search.q ?? "") } }, [search.q])
  useEffect(() => { if (search.t) { const i = rows.findIndex((r) => r.threadId === search.t); if (i >= 0) setCursor(i) } }, [search.t, rows])
  const focused = rows[Math.min(cursor, Math.max(0, rows.length - 1))]
  useEffect(() => { if (focused) rowRefs.current.get(focused.id)?.scrollIntoView({ block: "nearest" }) }, [focused])

  const openThread = useCallback((t: string | undefined) => void navigate({ search: (p) => ({ ...p, t }) }), [navigate])
  const fmtA = (a: { name?: string | null; address: string }) => (a.name ? `${a.name} <${a.address}>` : a.address)
  const openReply = useCallback((m: Pick<MessageT, "id" | "subject" | "snippet" | "from" | "inboxId" | "direction" | "to"> & { text?: string | null }, mode: ReplyMode) => {
    const s = m.direction === "inbound" ? m.from : m.to[0]
    compose.open({ from: inboxMap.get(m.inboxId)?.address, to: mode === "forward" ? "" : s ? fmtA(s) : "", replyTo: { messageId: m.id, mode, subject: m.subject, quoted: (m.text ?? m.snippet ?? "").slice(0, 2000) } })
  }, [compose, inboxMap])
  const openDraft = useCallback(async (id: string) => {
    try { const m = await apiGet<MessageT>(`/messages/${enc(id)}`); compose.open({ draftId: m.id, from: m.from.address, to: m.to.map(fmtA).join(", "), cc: m.cc.map(fmtA).join(", ") || undefined, bcc: m.bcc.map(fmtA).join(", ") || undefined, subject: m.subject, text: m.text ?? "", attachmentNames: m.attachments.map((a) => a.filename) }) }
    catch (e) { toast.error(errorMessage(e)) }
  }, [compose])
  const openRow = useCallback((m: MessageSummaryT) => (m.status === "draft" ? void openDraft(m.id) : openThread(m.threadId)), [openDraft, openThread])
  const targetIds = useCallback(() => (search.t && thread?.id === search.t ? thread.messages.map((m) => m.id) : focused ? [focused.id] : []), [search.t, thread, focused])
  const targetMsg = useCallback(() => (search.t && thread?.id === search.t && thread.messages.length ? ([...thread.messages].reverse().find((m) => m.direction === "inbound") ?? thread.messages.at(-1)!) : focused), [search.t, thread, focused])
  const advance = useCallback(() => { if (!search.t) return; const n = rows[cursor + 1] ?? rows[cursor - 1]; openThread(n && n.threadId !== search.t ? n.threadId : undefined) }, [search.t, rows, cursor, openThread])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || isTyping(e.target) || document.querySelector('[role="dialog"],[role="alertdialog"],[role="menu"]')) return
      const move = (d: number) => { e.preventDefault(); setKbNav(true); const n = Math.min(Math.max(cursor + d, 0), rows.length - 1); setCursor(n); if (search.t && rows[n]) openThread(rows[n]!.threadId) }
      switch (e.key) {
        case "j": case "ArrowDown": return move(1)
        case "k": case "ArrowUp": return move(-1)
        case "o": case "Enter": if (focused) { e.preventDefault(); openRow(focused) }; break
        case "Escape": if (search.t) { e.preventDefault(); openThread(undefined) }; break
        case "/": e.preventDefault(); searchRef.current?.focus(); break
        case "?": e.preventDefault(); setHelpOpen(true); break
        case "e": { const ids = targetIds(); if (ids.length) { e.preventDefault(); actions.update(ids, { isArchived: folder !== "archived" }); advance() } }; break
        case "s": { const m = search.t && thread?.id === search.t ? latestMessage(thread.messages) : focused; if (m) { e.preventDefault(); actions.update([m.id], { isStarred: !m.isStarred }) } }; break
        case "u": { const m = targetMsg(); if (m?.direction === "inbound") { e.preventDefault(); actions.update([m.id], { isRead: false }); if (search.t) openThread(undefined) } }; break
        case "r": case "a": case "f": { const m = targetMsg(); if (m && !UNSENT.has(m.status)) { e.preventDefault(); openReply(m, e.key === "r" ? "reply" : e.key === "a" ? "replyAll" : "forward") } }; break
        case "#": { const ids = targetIds(); if (ids.length) { e.preventDefault(); setPendingDel({ ids, empty: true }) } }; break
      }
    }
    addEventListener("keydown", onKey); return () => removeEventListener("keydown", onKey)
  }, [cursor, rows, focused, search.t, thread, folder, actions, openThread, openRow, openReply, targetIds, targetMsg, advance])

  const folderMeta = FOLDERS.find((f) => f.id === folder)!, totalUnread = (agents ?? []).reduce((s, a) => s + a.inboxes.reduce((n, i) => n + i.unreadCount, 0), 0)
  useDocumentTitle(search.t && thread ? `${thread.subject || "(no subject)"} — AGMX` : `${folderMeta.label}${folder === "inbox" && totalUnread ? ` (${totalUnread})` : ""} — AGMX`)

  if (agErr && !agents) return <div className="flex h-full items-center justify-center p-6"><QueryError error={agErr} onRetry={refAg} what="inboxes" /></div>
  if (!agLoad && !inboxMap.size) return <div className="flex h-full items-center justify-center p-6"><EmptyState icon={<Bot />} title="No inboxes yet" description={`Create an agent for @${me?.mailDomain ?? "bot.agmx.io"}.`} action={<Button asChild><Link to="/app/agents" search={{ new: true }}><Bot /> Create agent</Link></Button>} /></div>

  return (
    <div className="flex h-full min-h-0">
      <div className="hidden xl:flex"><FolderPane folder={folder} inbox={search.inbox} agents={agents ?? []} /></div>
      <section className={cn("flex min-h-0 w-full flex-col border-r border-line bg-surface md:w-[380px] md:shrink-0 lg:w-[420px]", search.t ? "hidden md:flex" : "flex")}>
        <div className="shrink-0 border-b border-line px-4 pt-3.5 pb-3">
          <div className="row h-8">
            <ActionMenu align="start" className="w-64" trigger={<button className="-ml-1.5 row min-w-0 rounded-lg px-1.5 py-1 text-left hover:bg-bg-subtle xl:pointer-events-none">{selectedInbox && <AgentAvatar name={selectedInbox.agentName} color={selectedInbox.color} size="xs" />}<span className="truncate text-[15px] font-semibold">{folderMeta.label}</span><span className="truncate t-sub">{selectedInbox?.address ?? "All inboxes"}</span><ChevronDown className="size-3.5 shrink-0 text-faint xl:hidden" /></button>} items={[
              ...FOLDERS.map((f, i) => ({ label: f.label, icon: <f.icon />, heading: i === 0 ? "Folder" : undefined, onSelect: () => void navigate({ search: (p) => ({ ...p, folder: f.id === "inbox" ? undefined : f.id, t: undefined }) }) })),
              { label: "All inboxes", icon: <Inbox />, sep: true, heading: "Inbox", onSelect: () => void navigate({ search: (p) => ({ ...p, inbox: undefined, t: undefined }) }) },
              ...[...inboxMap.entries()].map(([id, i]) => ({ label: i.address, icon: <AgentAvatar name={i.agentName} color={i.color} size="xs" />, onSelect: () => void navigate({ search: (p) => ({ ...p, inbox: id, t: undefined }) }) }))
            ]} />
            <div className="ml-auto flex">
              <Button variant="ghost" size="icon-sm" title={unreadOnly ? "Show all" : "Unread only"} onClick={() => setUnreadOnly((v) => !v)} className={cn(unreadOnly && "bg-bg-subtle")} aria-label="Unread only"><ListFilter /></Button>
              <Button variant="ghost" size="icon-sm" title="Refresh" onClick={() => void messages.refetch()} aria-label="Refresh"><RefreshCw className={cn(messages.isFetching && !messages.isFetchingNextPage && "animate-spin")} /></Button>
              <Button variant="ghost" size="icon-sm" title="Shortcuts" onClick={() => setHelpOpen(true)} aria-label="Shortcuts" className="hidden md:inline-flex"><Keyboard /></Button>
            </div>
          </div>
          <div className="relative mt-2.5">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-faint" />
            <input ref={searchRef} value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => { if (e.key === "Escape") { setQuery(""); e.currentTarget.blur() } }} placeholder="Search mail" aria-label="Search mail" className="f-in h-[34px] bg-bg pr-9 pl-8.5 focus:bg-surface" />
            {query ? <button onClick={() => setQuery("")} className="absolute top-1/2 right-2 -translate-y-1/2 p-1 text-faint" aria-label="Clear"><X className="size-3.5" /></button> : <Kbd className="absolute top-1/2 right-2 -translate-y-1/2">/</Kbd>}
          </div>
        </div>
        <div role="listbox" aria-label="Messages" className="scrollbar-thin min-h-0 flex-1 overflow-y-auto">
          {messages.isLoading || (messages.isPlaceholderData && !rows.length) ? <ListSkeleton />
            : messages.isError && !rows.length ? <QueryError error={messages.error} onRetry={() => messages.refetch()} what="messages" />
            : !rows.length ? <EmptyState icon={search.q ? <Search /> : <folderMeta.icon />} title={search.q ? "No matches" : `No ${folderMeta.label.toLowerCase()}`} description={search.q ? `Nothing matches “${search.q}”.` : "New mail appears here automatically."} />
            : <>{rows.map((m, i) => <MessageRow key={m.id} ref={(el) => { if (el) rowRefs.current.set(m.id, el); else rowRefs.current.delete(m.id) }} m={m} inbox={inboxMap.get(m.inboxId)} active={m.threadId === search.t} focused={kbNav && i === cursor} showInbox={!search.inbox && inboxMap.size > 1} onOpen={() => { setCursor(i); openRow(m) }} onStar={() => actions.update([m.id], { isStarred: !m.isStarred })} />)}<LoadMoreSentinel onVisible={() => void messages.fetchNextPage()} disabled={!messages.hasNextPage || messages.isFetchingNextPage} /><div className="py-5 text-center t-xs">{messages.isFetchingNextPage ? "Loading…" : messages.hasNextPage ? "" : `${rows.length} msg${rows.length === 1 ? "" : "s"}`}</div></>}
        </div>
      </section>
      <section className={cn("min-h-0 min-w-0 flex-1 bg-surface", search.t ? "flex flex-col" : "hidden md:flex md:flex-col")}>
        {search.t ? <ThreadView key={search.t} threadId={search.t} onClose={() => openThread(undefined)} onReply={openReply} onDelete={(ids, empty) => setPendingDel({ ids, empty })} onArchived={advance} onEditDraft={(m) => void openDraft(m.id)} />
          : <div className="flex h-full flex-col items-center justify-center p-8 text-center"><Inbox className="size-5 text-faint" /><h2 className="mt-3 text-[14px] font-semibold">{rows.length ? "No conversation selected" : "Waiting for mail"}</h2><div className="mt-4 flex gap-4 t-xs"><span className="row gap-1"><Kbd>j</Kbd><Kbd>k</Kbd> Move</span><span className="row gap-1"><Kbd>c</Kbd> Compose</span><button onClick={() => setHelpOpen(true)} className="row gap-1 hover:text-ink"><Kbd>?</Kbd> Shortcuts</button></div></div>}
      </section>
      <ShortcutsDialog open={helpOpen} onOpenChange={setHelpOpen} />
      <ConfirmDialog open={pendingDel !== null} onOpenChange={(o) => !o && setPendingDel(null)} title="Delete permanently?" description="Permanently deletes mail and attachments." confirmLabel="Delete" onConfirm={() => { if (!pendingDel) return; actions.remove(pendingDel.ids); const adv = pendingDel.empty; setPendingDel(null); if (adv) advance() }} />
    </div>
  )
}
