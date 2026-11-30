import { createFileRoute, Link, useNavigate } from "@tanstack/react-router"
import { Bot, Plus, Search, ShieldCheck, Webhook } from "lucide-react"
import { useMemo, useState } from "react"
import { Page, PageHeader } from "~/components/app/shell"
import { CreateAgentDialog, DataPanel, InboxStatusBadge, SignupCallout } from "~/components/dashboard"
import { AgentAvatar, Button, CopyButton, EmptyState, Input } from "~/components/ui"
import { useAgents, useMe } from "~/lib/api"
import { cn, relativeTime } from "~/lib/utils"
import type { AgentT } from "~/shared/api/domain"

export const Route = createFileRoute("/app/agents/")({
  validateSearch: (s: Record<string, unknown>): { new?: boolean } => ({ new: s.new === true || s.new === "true" ? true : undefined }),
  head: () => ({ meta: [{ title: "Agents — AGMX" }] }),
  component: AgentsPage
})

function AgentsPage() {
  const search = Route.useSearch(), navigate = useNavigate({ from: "/app/agents/" }), { data: agents, isLoading, error, refetch } = useAgents(), { data: me } = useMe()
  const [query, setQuery] = useState(""), [filter, setFilter] = useState<"all" | "active" | "paused">("all")
  const open = Boolean(search.new), setOpen = (v: boolean) => void navigate({ search: v ? { new: true } : {}, replace: true })
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return (agents ?? []).filter((a) => (filter === "all" || a.status === filter) && (!q || a.name.toLowerCase().includes(q) || (a.description ?? "").toLowerCase().includes(q) || a.inboxes.some((i) => i.address.includes(q))))
  }, [agents, query, filter])
  const atLimit = me && me.plan.maxAgents !== null && me.usage.agents >= me.plan.maxAgents

  return (
    <Page>
      <PageHeader title="Agents" description="Each agent has its own inboxes, API keys and webhook." actions={<Button disabled={Boolean(atLimit)} onClick={() => setOpen(true)}><Plus /> New agent</Button>} />
      <div className="stack gap-6">
        <SignupCallout />
        {agents?.length ? (
          <div className="row-resp">
            <div className="relative w-full sm:max-w-xs"><Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-faint" /><Input placeholder="Search agents or addresses" className="pl-9" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search agents" /></div>
            <div className="inline-flex gap-0.5 self-start rounded-lg border border-line bg-surface p-0.5">
              {(["all", "active", "paused"] as const).map((f) => <button key={f} onClick={() => setFilter(f)} className={cn("rounded-md px-2.5 py-1 text-[13px] capitalize", filter === f ? "bg-ink/[0.06] font-medium dark:bg-white/[0.08]" : "text-muted hover:text-ink")}>{f} <span className="text-[12px] text-faint tabular-nums">{f === "all" ? agents.length : agents.filter((a) => a.status === f).length}</span></button>)}
            </div>
          </div>
        ) : null}
        <DataPanel loading={isLoading} error={error} hasData={filtered.length > 0} onRetry={refetch} what="agents" skeletonClass="h-40"
          empty={agents?.length === 0 ? <EmptyState icon={<Bot />} title="No agents yet" description={`Create an agent for @${me?.mailDomain ?? "bot.agmx.io"}.`} action={<Button onClick={() => setOpen(true)}><Plus /> New agent</Button>} /> : <EmptyState icon={<Search />} title="No matching agents" description="Try another search or filter." />}>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">{filtered.map((a) => <AgentCard key={a.id} agent={a} />)}</div>
        </DataPanel>
      </div>
      <CreateAgentDialog open={open} onOpenChange={setOpen} />
    </Page>
  )
}

function AgentCard({ agent }: { agent: AgentT }) {
  const unread = agent.inboxes.reduce((s, i) => s + i.unreadCount, 0), msgs = agent.inboxes.reduce((s, i) => s + i.messageCount, 0)
  const last = agent.inboxes.map((i) => i.lastMessageAt).filter(Boolean).sort().at(-1) ?? null, paused = agent.status === "paused"
  return (
    <Link to="/app/agents/$agentId" params={{ agentId: agent.id }} className="card group flex min-w-0 flex-col p-4 hover:border-line-strong">
      <div className="flex items-start gap-3">
        <AgentAvatar name={agent.name} color={agent.color} />
        <div className="min-w-0 flex-1">
          <div className="row"><h3 className="truncate text-[14px] font-semibold">{agent.name}</h3>{unread > 0 && <span className="row t-xs font-medium text-ink tabular-nums"><span className="dot bg-accent" />{unread}</span>}</div>
          <div className="mt-0.5 flex items-center gap-1.5 t-xs"><span className={cn("dot", paused ? "bg-warn" : "bg-ok")} />{paused ? "Paused" : "Active"}{agent.sendingPaused && !paused && <span className="font-medium text-danger">· Sending paused</span>} · {last ? relativeTime(last) : "No mail"}</div>
        </div>
      </div>
      {agent.description && <p className="mt-2.5 line-clamp-2 t-sub">{agent.description}</p>}
      <div className="mt-3 flex flex-col gap-1">
        {agent.inboxes.slice(0, 3).map((ib) => <div key={ib.id} className="flex min-w-0 items-center gap-1" onClick={(e) => e.preventDefault()}><code className={cn("min-w-0 truncate mono", ib.status === "active" ? "text-ink-2" : "text-faint")}>{ib.address}</code><InboxStatusBadge inbox={ib} /><CopyButton value={ib.address} size="xs" label="Copied" className="opacity-0 group-hover:opacity-100" /></div>)}
        {agent.inboxes.length > 3 ? <span className="t-xs">+{agent.inboxes.length - 3} more</span> : !agent.inboxes.length ? <span className="text-[12.5px] text-warn">No inbox yet</span> : null}
      </div>
      <div className="mt-auto row-b pt-4 t-xs tabular-nums"><span>{agent.inboxes.length} inbox{agent.inboxes.length === 1 ? "" : "es"} · {msgs.toLocaleString()} msg{msgs === 1 ? "" : "s"}</span><span className="row">{agent.sendPolicy !== "auto" && <ShieldCheck className="size-3.5 text-faint" />}{agent.webhookUrl && <span title="Webhook configured"><Webhook className="size-3.5 text-faint" /></span>}</span></div>
    </Link>
  )
}
