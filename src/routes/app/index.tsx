import { useQuery } from "@tanstack/react-query"
import { createFileRoute, Link } from "@tanstack/react-router"
import { ArrowRight, Inbox, Paperclip, Plus, Send } from "lucide-react"
import { useState } from "react"
import { Page, PageHeader } from "~/components/app/shell"
import { ApprovalsCallout, CopyField, CreateAgentDialog, DataPanel, origin, QueryError, Section, SendingPausedCallout, SignupCallout, UsageChart } from "~/components/dashboard"
import { UNSENT } from "~/components/mail/list"
import { AgentAvatar, Button, Meter, SenderAvatar, Skeleton } from "~/components/ui"
import { apiGet, useAgents, useMe, useUsage } from "~/lib/api"
import { cn, mailTime } from "~/lib/utils"
import type { MessagePageT } from "~/shared/api/domain"

export const Route = createFileRoute("/app/")({ head: () => ({ meta: [{ title: "Overview — AGMX" }] }), component: OverviewPage })

function OverviewPage() {
  const { user } = Route.useRouteContext(), { data: me, isLoading: meLoading } = useMe(), { data: agents, isLoading: agLoad, error: agErr, refetch: refAg } = useAgents(), { data: usage, error: uErr, refetch: refU } = useUsage(14), [createOpen, setCreateOpen] = useState(false)
  const recent = useQuery({ queryKey: ["messages", { overview: true }], queryFn: () => apiGet<MessagePageT>("/messages", { limit: 14 }), select: (p) => ({ ...p, messages: p.messages.filter((m) => !UNSENT.has(m.status)).slice(0, 6) }) })
  const name = (user.name || user.email).split(/[\s@]/)[0], plan = me?.plan
  const stats = [
    ["Agents", me?.usage.agents ?? 0, plan ? (plan.maxAgents === null ? "Unlimited" : `of ${plan.maxAgents}`) : undefined, me?.usage.agents, plan?.maxAgents],
    ["Sent (mo)", (me?.usage.sentThisMonth ?? 0).toLocaleString(), me ? `${me.usage.sentToday} today` : undefined, me?.usage.sentThisMonth, plan?.monthlySends],
    ["Received (mo)", (me?.usage.receivedThisMonth ?? 0).toLocaleString(), me?.usage.droppedThisMonth ? `${me.usage.droppedThisMonth} dropped` : plan?.monthlyReceives ? `of ${plan.monthlyReceives.toLocaleString()}` : "Unlimited", me?.usage.receivedThisMonth, plan?.monthlyReceives],
    ["Stored", (me?.usage.messagesStored ?? 0).toLocaleString(), plan ? (plan.retentionDays === null ? "Kept forever" : `${plan.retentionDays}d retention`) : undefined]
  ] as const

  return (
    <Page>
      <PageHeader title={`Hello, ${name}`} description={me ? `${me.usage.inboxes} inboxes · ${me.usage.agents} agents · ${me.plan.name}` : "Your agents' mail."}
        actions={<><Button asChild variant="secondary"><Link to="/app/mail"><Inbox /> Mail</Link></Button><Button onClick={() => setCreateOpen(true)}><Plus /> New agent</Button></>} />
      <div className="stack-lg">
        <SendingPausedCallout agents={agents} /><ApprovalsCallout /><SignupCallout />
        <div className="card grid grid-cols-2 overflow-hidden lg:grid-cols-4">{stats.map(([l, v, c, u, m], i) => <div key={l} className={cn("flex min-w-0 flex-col gap-1 p-5", i % 2 === 1 && "border-l border-line", i >= 2 && "border-t border-line lg:border-t-0", i === 2 && "lg:border-l")}><span className="t-sub">{l}</span>{meLoading ? <Skeleton className="mt-1 h-7 w-16" /> : <span className="text-2xl font-semibold tabular-nums">{v}</span>}<div className="mt-auto stack-sm pt-1">{c && <span className="truncate t-xs">{c}</span>}{m != null && u !== undefined && <Meter value={u} max={m} />}</div></div>)}</div>
        <div className="grid gap-8 lg:grid-cols-[minmax(0,1.65fr)_minmax(0,1fr)]">
          <div className="min-w-0 stack-lg">
            <Section title="Activity" action={<span className="t-xs">14d · UTC</span>}>
              <div className="card p-5">{usage ? <UsageChart days={usage.days} /> : uErr ? <QueryError error={uErr} onRetry={refU} what="activity" className="h-[220px] py-0" /> : <Skeleton className="h-[220px]" />}</div>
            </Section>
            <Section title="Recent mail" action={<Link to="/app/mail" className="s-link">Open mail <ArrowRight className="size-3.5" /></Link>}>
              <DataPanel loading={recent.isLoading} error={recent.error} hasData={Boolean(recent.data?.messages.length)} onRetry={() => recent.refetch()} what="recent mail" empty={<div className="p-8 text-center t-sub">No mail yet.</div>}>
                <div className="card-d">{recent.data?.messages.map((m) => {
                  const cp = m.direction === "inbound" ? m.from : (m.to[0] ?? m.from), unread = !m.isRead && m.direction === "inbound"
                  return (
                    <Link key={m.id} to="/app/mail" search={{ t: m.threadId, inbox: m.inboxId }} className="row-h m-row">
                      <SenderAvatar name={cp.name} address={cp.address} />
                      <div className="min-w-0 flex-1">
                        <div className="row">{m.direction === "outbound" && <Send className="size-3 text-faint" />}<span className={cn("truncate text-[13.5px]", unread ? "font-semibold" : "font-medium text-ink-2")}>{m.direction === "outbound" ? `To ${cp.name || cp.address}` : cp.name || cp.address}</span>{m.attachmentCount > 0 && <Paperclip className="size-3 text-faint" />}</div>
                        <div className="truncate t-sub">{m.subject || "(no subject)"}{m.snippet && ` — ${m.snippet}`}</div>
                      </div>
                      {m.extracted.codes[0] && <span className="hidden rounded bg-accent-soft px-1.5 font-mono text-[12px] font-medium text-accent-ink sm:inline">{m.extracted.codes[0]}</span>}
                      <span className="w-14 shrink-0 text-right t-xs tabular-nums">{mailTime(m.createdAt)}</span>
                    </Link>
                  )
                })}</div>
              </DataPanel>
            </Section>
          </div>
          <div className="min-w-0 stack-lg">
            <Section title="Agents" action={<Link to="/app/agents" className="s-link">All <ArrowRight className="size-3.5" /></Link>}>
              <DataPanel loading={agLoad} error={agErr} hasData={Boolean(agents?.length)} onRetry={refAg} what="agents" empty={<div className="p-8 text-center t-sub">No agents yet.</div>}>
                <div className="card-d">{agents?.slice(0, 6).map((a) => {
                  const unread = a.inboxes.reduce((s, i) => s + i.unreadCount, 0)
                  return (
                    <Link key={a.id} to="/app/agents/$agentId" params={{ agentId: a.id }} className="row-h m-row">
                      <AgentAvatar name={a.name} color={a.color} />
                      <div className="min-w-0 flex-1"><div className="row"><span className="truncate text-[13.5px] font-medium">{a.name}</span>{a.status === "paused" ? <span className="text-[12px] text-warn">Paused</span> : a.sendingPaused ? <span className="text-[12px] text-danger">Sending paused</span> : null}</div><div className="truncate t-xs font-mono">{a.inboxes[0]?.address ?? "No inbox"}</div></div>
                      {unread > 0 && <span className="row t-xs font-medium text-ink tabular-nums"><span className="dot bg-accent" />{unread}</span>}
                    </Link>
                  )
                })}</div>
              </DataPanel>
            </Section>
            <Section title="Connect">
              <div className="stack-sm">
                <CopyField value={`${origin()}/mcp`} label="MCP URL" display={<><span className="mr-2 font-sans text-muted">MCP</span>{origin()}/mcp</>} />
                <CopyField value={`Read ${origin()}/skill.md and set up your own inbox.`} label="Agent prompt" />
                <Link to="/docs" className="s-link">Read the docs <ArrowRight className="size-3.5" /></Link>
              </div>
            </Section>
          </div>
        </div>
      </div>
      <CreateAgentDialog open={createOpen} onOpenChange={setCreateOpen} />
    </Page>
  )
}
