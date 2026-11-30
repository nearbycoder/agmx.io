import { createFileRoute, Link, useNavigate } from "@tanstack/react-router"
import { ArrowLeft, Check, Filter, Inbox as InboxIcon, Pause, Pencil, Play, Plus, RefreshCw, Send, Trash2, Zap } from "lucide-react"
import { useEffect, useState } from "react"
import { toast } from "sonner"
import { Page, useCompose } from "~/components/app/shell"
import { AddressField, ColorPicker, connectSnippets, CopyField, CreateKeyDialog, DataPanel, FailureNote, InboxRulesDialog, InboxStatusBadge, NativeSelect, Notice, origin, QueryError, ReputationSection, Section, SendingPausedNotice, SendingSection, usernameProblem, type AgentColorName } from "~/components/dashboard"
import { ActionMenu, AddonInput, AgentAvatar, Button, CodeTabs, ConfirmDialog, CopyButton, EmptyState, Field, FormDialog, Input, Skeleton, Switch, Textarea } from "~/components/ui"
import { apiDel, ApiFailure, apiPatch, apiPost, enc, qk, useAgent, useApiKeys, useDeliveries, useMe, useMut } from "~/lib/api"
import { cn, relativeTime, useDocumentTitle } from "~/lib/utils"
import type { AgentT, InboxT, WebhookDeliveryT } from "~/shared/api/domain"

export const Route = createFileRoute("/app/agents/$agentId")({ head: () => ({ meta: [{ title: "Agent — AGMX" }] }), component: AgentPage })
const agKeys = (id: string) => [qk.agent(id), qk.agents, qk.inboxes, qk.me]

function AgentPage() {
  const { agentId } = Route.useParams(), { data: agent, isLoading, error, refetch } = useAgent(agentId), [editing, setEditing] = useState(false)
  useDocumentTitle(agent ? `${agent.name} — AGMX` : null)
  const status = useMut((s: "active" | "paused") => apiPatch<AgentT>(`/agents/${enc(agentId)}`, { status: s }), { keys: agKeys(agentId), msg: (a) => `${a.name} ${a.status}` })
  if (error instanceof ApiFailure && error.tag === "NotFound") return <Page><EmptyState icon={<InboxIcon />} title="Agent not found" action={<Button asChild variant="secondary"><Link to="/app/agents"><ArrowLeft /> All agents</Link></Button>} /></Page>
  if (error && !agent) return <Page><QueryError error={error} onRetry={refetch} what="this agent" /></Page>
  if (isLoading || !agent) return <Page><Skeleton className="h-40 max-w-4xl" /></Page>
  const paused = agent.status === "paused"
  return (
    <Page>
      <Link to="/app/agents" className="s-link mb-5 gap-1.5"><ArrowLeft className="size-3.5" /> Agents</Link>
      <div className="row-resp max-w-4xl items-start pb-8">
        <div className="flex min-w-0 items-start gap-4">
          <AgentAvatar name={agent.name} color={agent.color} size="lg" />
          <div className="min-w-0">
            <h1 className="truncate text-[22px] font-semibold">{agent.name}</h1>
            <div className="mt-1 row flex-wrap t-sub"><span className={cn("dot", paused ? "bg-warn" : "bg-ok")} />{paused ? "Paused" : "Active"} · {relativeTime(agent.createdAt)}</div>
            <div className="row t-xs"><code className="truncate font-mono">{agent.id}</code><CopyButton value={agent.id} size="xs" /></div>
            {agent.description && <p className="mt-1.5 text-[13.5px] text-ink-2">{agent.description}</p>}
          </div>
        </div>
        <div className="row shrink-0"><Button variant="secondary" onClick={() => setEditing(true)}><Pencil /> Edit</Button><Button variant="secondary" loading={status.isPending} onClick={() => status.mutate(paused ? "active" : "paused")}>{paused ? <Play /> : <Pause />} {paused ? "Resume" : "Pause"}</Button></div>
      </div>
      <div className="stack-lg max-w-4xl">
        {paused && <Notice tone="warn">Paused: mail is dropped and sending is blocked.</Notice>}
        <SendingPausedNotice agent={agent} />
        <InboxesSection agentId={agent.id} agentName={agent.name} inboxes={agent.inboxes} />
        <SendingSection agentId={agent.id} sendPolicy={agent.sendPolicy} approveAttachments={agent.approveAttachments} />
        <ReputationSection agent={agent} />
        <KeysSection agentId={agent.id} />
        <WebhookSection agentId={agent.id} webhookUrl={agent.webhookUrl} secret={agent.webhookSecret} />
        <Section title="Connect"><CodeTabs tabs={connectSnippets("$AGMX_KEY")} /><p className="t-xs">Or point at <a href={`${origin()}/skill.md`} target="_blank" rel="noreferrer" className="underline">skill.md</a>.</p></Section>
        <DangerZone agentId={agent.id} name={agent.name} />
      </div>
      <EditAgentDialog open={editing} onOpenChange={setEditing} agent={agent} />
    </Page>
  )
}

function EditAgentDialog({ open, onOpenChange, agent }: { open: boolean; onOpenChange: (o: boolean) => void; agent: { id: string; name: string; description: string | null; color: string } }) {
  const [name, setName] = useState(agent.name), [desc, setDesc] = useState(agent.description ?? ""), [color, setColor] = useState<AgentColorName>(agent.color as AgentColorName)
  useEffect(() => { if (open) { setName(agent.name); setDesc(agent.description ?? ""); setColor(agent.color as AgentColorName) } }, [open])
  const mut = useMut(() => apiPatch<AgentT>(`/agents/${enc(agent.id)}`, { name: name.trim(), description: desc.trim() || null, color }), { keys: agKeys(agent.id), msg: "Updated", ok: () => onOpenChange(false), err: () => {} })
  return <FormDialog open={open} onOpenChange={onOpenChange} title="Edit agent" submitLabel="Save" loading={mut.isPending} disabled={!name.trim()} onSubmit={() => mut.mutate()}><Field label="Name" htmlFor="en"><Input id="en" maxLength={80} value={name} onChange={(e) => setName(e.target.value)} /></Field><Field label="Description" htmlFor="ed"><Textarea id="ed" className="min-h-20" maxLength={500} value={desc} onChange={(e) => setDesc(e.target.value)} /></Field><ColorPicker value={color} onChange={setColor} /><FailureNote error={mut.error} /></FormDialog>
}

function InboxesSection({ agentId, agentName, inboxes }: { agentId: string; agentName: string; inboxes: ReadonlyArray<InboxT> }) {
  const [adding, setAdding] = useState(false), [deleting, setDeleting] = useState<InboxT | null>(null), [rulesFor, setRulesFor] = useState<InboxT | null>(null)
  const compose = useCompose(), navigate = useNavigate(), { data: me } = useMe(), keys = agKeys(agentId)
  const update = useMut((x: { id: string; status: "active" | "paused" }) => apiPatch<InboxT>(`/inboxes/${enc(x.id)}`, { status: x.status }), { keys, msg: (i) => `${i.address} ${i.status}` })
  const remove = useMut((id: string) => apiDel(`/inboxes/${enc(id)}`), { keys, msg: "Deleted", ok: () => setDeleting(null) })
  return (
    <Section title="Inboxes" action={<Button size="sm" variant="secondary" onClick={() => setAdding(true)}><Plus /> Add inbox</Button>}>
      {!inboxes.length ? <div className="card"><EmptyState icon={<InboxIcon />} title="No inbox yet" action={<Button size="sm" onClick={() => setAdding(true)}><Plus /> Add inbox</Button>} /></div> : (
        <div className="card-d">{inboxes.map((ib) => (
          <div key={ib.id} className="m-row">
            <div className="min-w-0 flex-1">
              <div className="row gap-1"><code className="truncate font-mono text-[13.5px]">{ib.address}</code><CopyButton value={ib.address} size="xs" /><InboxStatusBadge inbox={ib} /></div>
              <div className="mt-0.5 t-xs tabular-nums">{ib.messageCount} msgs{ib.unreadCount ? ` · ${ib.unreadCount} unread` : ""}{ib.lastMessageAt ? ` · ${relativeTime(ib.lastMessageAt)}` : ""}</div>
            </div>
            <Button asChild size="sm" variant="ghost" className="hidden sm:inline-flex"><Link to="/app/mail" search={{ inbox: ib.id }}>Mail</Link></Button>
            <ActionMenu items={[
              { label: "Send", icon: <Send />, onSelect: () => compose.open({ from: ib.address, subject: `Hello from ${agentName}` }) },
              { label: "Mail", icon: <InboxIcon />, onSelect: () => void navigate({ to: "/app/mail", search: { inbox: ib.id } }) },
              { label: "Rules", icon: <Filter />, onSelect: () => setRulesFor(ib) },
              me?.devTools && { label: "Simulate incoming", icon: <Zap />, onSelect: async () => { const r = await fetch("/api/dev/inbound", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ from: "AGMX Test <test@example.com>", to: ib.address, subject: "Code", text: `Code: ${Math.floor(100000 + Math.random() * 900000)}` }) }); r.ok ? toast.success("Delivered") : toast.error("Dev only") } },
              ib.status !== "closed" && { label: ib.status === "active" ? "Pause" : "Resume", icon: ib.status === "active" ? <Pause /> : <Play />, sep: true, onSelect: () => update.mutate({ id: ib.id, status: ib.status === "active" ? "paused" : "active" }) },
              { label: "Delete", icon: <Trash2 />, danger: true, onSelect: () => setDeleting(ib) }
            ]} />
          </div>
        ))}</div>
      )}
      <AddInboxDialog open={adding} onOpenChange={setAdding} agentId={agentId} />
      <InboxRulesDialog inbox={rulesFor} onOpenChange={(o) => !o && setRulesFor(null)} />
      <ConfirmDialog open={deleting !== null} onOpenChange={(o) => !o && setDeleting(null)} title={`Delete ${deleting?.address}?`} description="Permanently deletes inbox and messages." confirmLabel="Delete" loading={remove.isPending} onConfirm={() => deleting && remove.mutate(deleting.id)} />
    </Section>
  )
}

const INIT_IB = { username: "", domain: "", displayName: "", temporary: false, lifetime: "86400", maxMessages: "", acceptFrom: "" }
function AddInboxDialog({ open, onOpenChange, agentId }: { open: boolean; onOpenChange: (o: boolean) => void; agentId: string }) {
  const { data: me } = useMe(), md = me?.mailDomain ?? "agmx.io", [f, setF] = useState(INIT_IB)
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((s) => ({ ...s, [k]: v }))
  const mut = useMut(() => apiPost<InboxT>("/inboxes", { agentId, username: f.username.trim() || undefined, domain: f.domain || undefined, displayName: f.displayName.trim() || null, expiresIn: f.temporary ? Number(f.lifetime) : undefined, maxMessages: f.maxMessages.trim() ? Number(f.maxMessages) : undefined, acceptFrom: f.acceptFrom.split(/[\s,]+/).filter(Boolean) }), { keys: agKeys(agentId), msg: (ib) => `${ib.address} ready`, ok: () => onOpenChange(false), err: () => {} })
  useEffect(() => { if (!open) { setF(INIT_IB); mut.reset() } }, [open])
  return (
    <FormDialog open={open} onOpenChange={onOpenChange} title="Add inbox" submitLabel={<><Plus /> Create</>} loading={mut.isPending} disabled={Boolean(usernameProblem(f.username, (f.domain || md) === md))} onSubmit={() => mut.mutate()}>
      <AddressField id="iu" autoFocus username={f.username} onUsername={(v) => set("username", v)} domain={f.domain} onDomain={(v) => set("domain", v)} placeholder="billing-bot" hint="Random if blank." />
      <Field label="Display name" htmlFor="id"><Input id="id" placeholder="Optional" value={f.displayName} onChange={(e) => set("displayName", e.target.value)} /></Field>
      <label htmlFor="it" className="row-b cursor-pointer text-[13.5px] font-medium">Temporary<Switch id="it" checked={f.temporary} onCheckedChange={(v) => set("temporary", v)} /></label>
      {f.temporary && <div className="grid gap-3 sm:grid-cols-2"><NativeSelect value={f.lifetime} onChange={(v) => set("lifetime", v)} aria-label="TTL"><option value="3600">1 hour</option><option value="86400">1 day</option><option value="604800">7 days</option></NativeSelect><AddonInput inputMode="numeric" placeholder="Max msgs" value={f.maxMessages} onChange={(e) => set("maxMessages", e.target.value.replace(/[^0-9]/g, ""))} suffix="msgs" /></div>}
      <Field label="Allow-list" htmlFor="ia"><Input id="ia" placeholder="github.com, noreply@stripe.com" value={f.acceptFrom} onChange={(e) => set("acceptFrom", e.target.value)} spellCheck={false} /></Field>
      <FailureNote error={mut.error} />
    </FormDialog>
  )
}

function WebhookSection({ agentId, webhookUrl, secret }: { agentId: string; webhookUrl: string | null; secret: string }) {
  const [url, setUrl] = useState(webhookUrl ?? ""), [rotating, setRotating] = useState(false), { data: deliveries, isLoading, error: delErr, refetch } = useDeliveries(agentId)
  useEffect(() => setUrl(webhookUrl ?? ""), [webhookUrl])
  const dirty = (url.trim() || null) !== webhookUrl, keys = agKeys(agentId)
  const save = useMut(() => apiPatch<AgentT>(`/agents/${enc(agentId)}`, { webhookUrl: url.trim() || null }), { keys, msg: "Saved" })
  const test = useMut(() => apiPost<WebhookDeliveryT>(`/agents/${enc(agentId)}/webhook-test`), { keys: [qk.deliveries(agentId)], ok: (d) => d.status === "success" ? toast.success(`HTTP ${d.responseStatus}`) : toast.error(d.lastError ?? "Failed") })
  const rotate = useMut(() => apiPost(`/agents/${enc(agentId)}/webhook-secret`), { keys, msg: "Rotated", ok: () => setRotating(false) })
  return (
    <Section title="Webhook" description="HMAC-SHA256 JSON events.">
      <div className="card-d">
        <form className="flex flex-col gap-2 p-5 sm:flex-row" onSubmit={(e) => { e.preventDefault(); save.mutate() }}>
          <Input type="url" placeholder="https://example.com/hooks/agmx" value={url} onChange={(e) => setUrl(e.target.value)} aria-label="Webhook URL" className="sm:flex-1" />
          <div className="row"><Button type="submit" variant={dirty ? "primary" : "secondary"} disabled={!dirty} loading={save.isPending}>Save</Button><Button type="button" variant="secondary" disabled={!webhookUrl || dirty} loading={test.isPending} onClick={() => test.mutate()}><Zap /> Test</Button></div>
        </form>
        <div className="stack-sm p-5"><div className="row-b text-[13px]"><span className="font-medium text-ink-2">Signing secret</span><button onClick={() => setRotating(true)} className="s-link"><RefreshCw className="size-3" /> Rotate</button></div><CopyField value={secret} masked={`whsec_${"•".repeat(24)}`} label="Secret" /></div>
      </div>
      <DataPanel loading={isLoading} error={delErr} hasData={Boolean(deliveries?.length)} onRetry={refetch} what="deliveries" skeletonClass="h-20">
        {deliveries?.length ? <div className="tbl max-h-72"><table><thead><tr><th>Event</th><th>Result</th><th className="text-right">When</th></tr></thead><tbody>{deliveries.map((d) => <tr key={d.id}><td><span className="row"><span className={cn("dot", d.status === "success" ? "bg-ok" : d.status === "failed" ? "bg-danger" : "bg-warn")} /><code className="mono">{d.event}</code></span></td><td className="truncate text-muted">{d.status === "success" ? `HTTP ${d.responseStatus ?? 200}` : (d.lastError ?? d.status)}</td><td className="text-right text-muted">{relativeTime(d.createdAt)}</td></tr>)}</tbody></table></div> : null}
      </DataPanel>
      <ConfirmDialog open={rotating} onOpenChange={setRotating} title="Rotate secret?" description="Stops working immediately." confirmLabel="Rotate" loading={rotate.isPending} onConfirm={() => rotate.mutate()} />
    </Section>
  )
}

function KeysSection({ agentId }: { agentId: string }) {
  const { data: keys, isLoading, error, refetch } = useApiKeys(), [creating, setCreating] = useState(false), [revoking, setRevoking] = useState<{ id: string; name: string } | null>(null)
  const list = keys?.filter((k) => k.agentId === agentId) ?? []
  const revoke = useMut((id: string) => apiDel(`/api-keys/${enc(id)}`), { keys: [qk.keys], msg: "Revoked", ok: () => setRevoking(null) })
  return (
    <Section title="API keys" action={<Button size="sm" variant="secondary" onClick={() => setCreating(true)}><Plus /> New key</Button>}>
      <DataPanel loading={isLoading} error={error} hasData={list.length > 0} onRetry={refetch} what="keys" skeletonClass="h-16" empty={<div className="p-6 text-center t-sub">No keys yet.</div>}>
        <div className="card-d">{list.map((k) => <div key={k.id} className="m-row"><div className="min-w-0 flex-1"><div className="truncate text-[13.5px] font-medium">{k.name}</div><div className="t-xs"><code className="font-mono">{k.prefix}</code> · {k.lastUsedAt ? relativeTime(k.lastUsedAt) : "Never"}</div></div><ActionMenu items={[{ label: "Revoke", icon: <Trash2 />, danger: true, onSelect: () => setRevoking({ id: k.id, name: k.name }) }]} /></div>)}</div>
      </DataPanel>
      <CreateKeyDialog open={creating} onOpenChange={setCreating} agentId={agentId} />
      <ConfirmDialog open={revoking !== null} onOpenChange={(o) => !o && setRevoking(null)} title={`Revoke “${revoking?.name}”?`} description="Stops working immediately." confirmLabel="Revoke" loading={revoke.isPending} onConfirm={() => revoking && revoke.mutate(revoking.id)} />
    </Section>
  )
}

function DangerZone({ agentId, name }: { agentId: string; name: string }) {
  const navigate = useNavigate(), [open, setOpen] = useState(false), [confirm, setConfirm] = useState("")
  const remove = useMut(() => apiDel(`/agents/${enc(agentId)}`), { keys: [qk.agents, qk.keys, qk.me], msg: `${name} deleted`, ok: () => void navigate({ to: "/app/agents" }) })
  return (
    <Section title="Delete agent">
      <div className="card row-resp border-danger/25 p-5"><p className="t-sub">Permanently deletes this agent, inboxes, mail and keys.</p><Button variant="secondary" size="sm" className="text-danger" onClick={() => setOpen(true)}><Trash2 /> Delete</Button></div>
      <FormDialog open={open} onOpenChange={(o) => { setOpen(o); if (!o) setConfirm("") }} title={`Delete ${name}?`} description="Cannot be undone." submitLabel={<>{confirm === name ? <Check /> : <Trash2 />} Delete</>} submitVariant="danger" loading={remove.isPending} disabled={confirm !== name} onSubmit={() => remove.mutate()}>
        <Field label={<>Type <code className="font-mono">{name}</code> to confirm</>} htmlFor="cd"><Input id="cd" autoFocus autoComplete="off" value={confirm} onChange={(e) => setConfirm(e.target.value)} /></Field>
      </FormDialog>
    </Section>
  )
}
