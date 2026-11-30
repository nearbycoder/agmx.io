import { useMutation, useQueryClient } from "@tanstack/react-query"
import { createFileRoute, Link } from "@tanstack/react-router"
import { Check, Clock, Paperclip, ShieldCheck, ShieldQuestion, X } from "lucide-react"
import { useEffect, useMemo, useState } from "react"
import { toast } from "sonner"
import { Page, PageHeader } from "~/components/app/shell"
import { DataPanel, dk, useApprovals } from "~/components/dashboard"
import { formatWhen } from "~/components/mail/list"
import { AgentAvatar, Button, EmptyState, Field, FormDialog, Textarea } from "~/components/ui"
import { apiPost, enc, errorMessage, useAgents } from "~/lib/api"
import { cn, formatBytes, fullDate, relativeTime } from "~/lib/utils"
import { formatAddress } from "~/shared/address"
import type { AgentT, MessageT } from "~/shared/api/domain"

export const Route = createFileRoute("/app/approvals")({ head: () => ({ meta: [{ title: "Approvals — AGMX" }] }), component: ApprovalsPage })

function ApprovalsPage() {
  const { data, isLoading, error, refetch } = useApprovals(), { data: agents } = useAgents(), qc = useQueryClient()
  const [rejecting, setRejecting] = useState<MessageT | null>(null), [reason, setReason] = useState("")
  useEffect(() => { if (rejecting) setReason("") }, [rejecting])
  const agentByIb = useMemo(() => { const m = new Map<string, AgentT>(); for (const a of agents ?? []) for (const i of a.inboxes) m.set(i.id, a); return m }, [agents])
  const opt = async (id: string) => { await qc.cancelQueries({ queryKey: dk.approvals }); const prev = qc.getQueryData<MessageT[]>(dk.approvals); qc.setQueryData<MessageT[]>(dk.approvals, (l) => l?.filter((m) => m.id !== id)); return { prev } }
  const decide = useMutation({
    mutationFn: (x: { m: MessageT; reject?: string }) => x.reject !== undefined ? apiPost<MessageT>(`/approvals/${enc(x.m.id)}/reject`, { reason: x.reject.trim() || undefined }) : apiPost<MessageT>(`/approvals/${enc(x.m.id)}/approve`),
    onMutate: (x) => { if (x.reject !== undefined) setRejecting(null); return opt(x.m.id) },
    onSuccess: (s, x) => toast.success(x.reject !== undefined ? "Rejected" : s.status === "scheduled" ? "Approved" : "Approved and sent"),
    onError: (e, _, c) => { if (c?.prev) qc.setQueryData(dk.approvals, c.prev); toast.error(errorMessage(e)) },
    onSettled: () => { for (const k of [dk.approvals, ["messages"], ["thread"]]) void qc.invalidateQueries({ queryKey: k }) }
  })

  return (
    <Page>
      <PageHeader title="Approvals" description="Outgoing agent mail held by send policy until you approve it." />
      <DataPanel loading={isLoading} error={error} hasData={Boolean(data?.length)} onRetry={refetch} what="approvals" skeletonClass="h-44"
        empty={<EmptyState icon={<ShieldCheck />} title="Nothing waiting" description="Configure a send policy under an agent's Sending section." action={<Button asChild variant="secondary" size="sm"><Link to="/app/agents">Go to agents</Link></Button>} />}>
        <div className="stack">{data?.map((m) => <ApprovalItem key={m.id} message={m} agent={agentByIb.get(m.inboxId) ?? null} busy={decide.isPending && decide.variables?.m.id === m.id} onApprove={() => decide.mutate({ m })} onReject={() => setRejecting(m)} />)}</div>
      </DataPanel>
      <FormDialog open={rejecting !== null} onOpenChange={(o) => !o && setRejecting(null)} title="Reject this message?" description="The agent gets a message.rejected webhook." submitLabel={<><X /> Reject</>} submitVariant="danger" onSubmit={() => rejecting && decide.mutate({ m: rejecting, reject: reason })}>
        <Field label="Reason" htmlFor="rr"><Textarea id="rr" autoFocus className="min-h-20" maxLength={500} placeholder="Optional" value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
      </FormDialog>
    </Page>
  )
}

function ApprovalItem({ message: m, agent, busy, onApprove, onReject }: { message: MessageT; agent: AgentT | null; busy: boolean; onApprove: () => void; onReject: () => void }) {
  const [exp, setExp] = useState(false), later = m.sendAt !== null && new Date(m.sendAt).getTime() > Date.now()
  const body = (m.safeText ?? m.text ?? m.snippet ?? "").trim(), long = body.length > 420 || body.split("\n").length > 8
  const recips = ([["To", m.to], ["Cc", m.cc], ["Bcc", m.bcc]] as const).filter(([, l]) => l.length)
  return (
    <div className="card-d animate-fade-in">
      <div className="row-resp items-start px-5 py-4">
        <div className="flex min-w-0 items-start gap-3">
          <AgentAvatar name={agent?.name ?? m.from.address} color={agent?.color ?? "slate"} />
          <div className="min-w-0 text-[13px]"><div className="flex flex-wrap gap-x-2"><span className="font-medium">{agent?.name ?? m.from.address}</span><code className="truncate t-xs font-mono">{m.from.address}</code></div><div className="mt-0.5 row gap-1.5 t-xs"><Clock className="size-3" /><span title={fullDate(m.createdAt)}>Held {relativeTime(m.createdAt)}</span>{m.sendAt && <> · {later ? `Scheduled ${formatWhen(m.sendAt)}` : `Due ${formatWhen(m.sendAt)}`}</>}</div></div>
        </div>
        <div className="row shrink-0"><Button variant="secondary" size="sm" disabled={busy} onClick={onReject}><X /> Reject</Button><Button size="sm" loading={busy} onClick={onApprove}><Check /> {later ? "Approve" : "Approve & send"}</Button></div>
      </div>
      {m.heldReason && <div className="row bg-warn-soft/50 px-5 py-2 text-[12.5px] text-ink-2"><ShieldQuestion className="size-3.5 shrink-0 text-warn" />{m.heldReason}</div>}
      <div className="stack gap-3 px-5 py-4">
        <dl className="grid grid-cols-[36px_1fr] gap-x-3 gap-y-1 text-[13px]">{recips.map(([l, list]) => <div key={l} className="contents"><dt className="text-muted">{l}</dt><dd className="break-words text-ink-2">{list.map(formatAddress).join(", ")}</dd></div>)}</dl>
        <h3 className="text-[15px] font-semibold">{m.subject || "(no subject)"}</h3>
        {body ? <div><p className={cn("max-w-[72ch] text-[13.5px] leading-relaxed whitespace-pre-wrap text-ink-2", !exp && long && "line-clamp-6")}>{body}</p>{long && <button onClick={() => setExp((v) => !v)} className="mt-1 t-xs hover:text-ink">{exp ? "Show less" : "Show more"}</button>}</div> : <p className="t-sub">No text body.</p>}
        {m.attachments.length > 0 && <div className="flex flex-wrap gap-2">{m.attachments.map((a) => <a key={a.id} href={a.downloadUrl} target="_blank" rel="noreferrer" className="chip h-7 bg-bg-subtle/50 text-[12.5px] text-ink-2"><Paperclip className="size-3.5 text-muted" />{a.filename} <span className="text-muted">{formatBytes(a.size)}</span></a>)}</div>}
      </div>
    </div>
  )
}
