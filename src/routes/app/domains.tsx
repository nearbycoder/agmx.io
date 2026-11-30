import { createFileRoute, Link } from "@tanstack/react-router"
import { ArrowUpRight, CheckCircle2, Clock, Globe, Plus, RefreshCw, Trash2 } from "lucide-react"
import { useEffect, useState } from "react"
import { toast } from "sonner"
import { Page, PageHeader } from "~/components/app/shell"
import { DataPanel, DnsRecordTable, FailureNote, Section } from "~/components/dashboard"
import { ActionMenu, Button, ConfirmDialog, EmptyState, Field, FormDialog, Input } from "~/components/ui"
import { apiDel, apiPost, enc, qk, useDomains, useMe, useMut } from "~/lib/api"
import { cn, relativeTime } from "~/lib/utils"
import type { DomainT } from "~/shared/api/domain"

export const Route = createFileRoute("/app/domains")({ head: () => ({ meta: [{ title: "Domains — AGMX" }] }), component: DomainsPage })
const DomainStatus = ({ status }: { status: string }) => <span className="inline-flex items-center gap-1.5 text-[12.5px] text-muted"><span className={cn("dot", status === "verified" ? "bg-ok" : status === "failed" ? "bg-danger" : "bg-warn")} />{status === "verified" ? "Verified" : status === "failed" ? "Failed" : "Waiting for DNS"}</span>

function DomainsPage() {
  const { data: me } = useMe(), { data: domains, isLoading, error, refetch } = useDomains(), [adding, setAdding] = useState(false), [name, setName] = useState("")
  const plan = me?.plan, gated = plan?.customDomains === 0, atLimit = plan && plan.customDomains !== null && (domains?.length ?? 0) >= plan.customDomains
  const add = useMut(() => apiPost<DomainT>("/domains", { name: name.trim() }), { keys: [qk.domains, qk.me], msg: (d) => `${d.name} added`, ok: () => setAdding(false), err: () => {} })
  useEffect(() => { if (!adding) { setName(""); add.reset() } }, [adding])

  return (
    <Page>
      <PageHeader title="Domains" description="Send and receive from your own domain." actions={!gated && <Button onClick={() => setAdding(true)} disabled={Boolean(atLimit)}><Plus /> Add domain</Button>} />
      <div className="stack-lg gap-10">
        <Section title="Shared domain"><div className="card row-resp p-5"><div><code className="font-mono text-[14px] font-medium">{me?.mailDomain ?? "…"}</code><p className="mt-1 t-sub">Available to every account with no DNS setup.</p></div><DomainStatus status="verified" /></div></Section>
        <Section title="Custom domains" description={plan && plan.customDomains !== null && plan.customDomains > 0 ? `${domains?.length ?? 0} of ${plan.customDomains} on your plan` : undefined}>
          {gated ? <div className="card row-resp p-5"><div><h3 className="text-[14px] font-semibold">Custom domains are on Pro and Scale</h3><p className="mt-1 t-sub">Your {plan?.name} plan uses @{me?.mailDomain}.</p></div><Button asChild variant="secondary"><Link to="/pricing">Plans <ArrowUpRight /></Link></Button></div>
            : <DataPanel loading={isLoading} error={error} hasData={Boolean(domains?.length)} onRetry={refetch} what="domains" skeletonClass="h-64" empty={<EmptyState icon={<Globe />} title="No custom domains" description="Add a domain and publish its DNS records." action={<Button onClick={() => setAdding(true)}><Plus /> Add domain</Button>} />}><div className="stack gap-6">{domains?.map((d) => <DomainCard key={d.id} domain={d} />)}</div></DataPanel>}
        </Section>
      </div>
      <FormDialog open={adding} onOpenChange={setAdding} title="Add a domain" description="Registers with Amazon SES and generates DNS records." submitLabel="Add domain" loading={add.isPending} disabled={!name.trim()} onSubmit={() => add.mutate()}>
        <Field label="Domain" htmlFor="dn" hint="Use a subdomain like mail.yourco.com."><Input id="dn" autoFocus placeholder="mail.yourco.com" className="font-mono" value={name} onChange={(e) => setName(e.target.value.toLowerCase())} spellCheck={false} autoComplete="off" /></Field>
        <FailureNote error={add.error} />
      </FormDialog>
    </Page>
  )
}

function DomainCard({ domain }: { domain: DomainT }) {
  const [deleting, setDeleting] = useState(false)
  const verify = useMut(() => apiPost<DomainT>(`/domains/${enc(domain.id)}/verify`), { keys: [qk.domains], ok: (d) => d.status === "verified" ? toast.success(`${d.name} verified`) : toast("Still waiting for DNS") })
  const remove = useMut(() => apiDel(`/domains/${enc(domain.id)}`), { keys: [qk.domains, qk.agents, qk.me], msg: `${domain.name} removed`, ok: () => setDeleting(false) })
  const row = (ok: boolean, t: string, b: string) => <div className="flex items-start gap-2.5 px-5 py-3.5">{ok ? <CheckCircle2 className="mt-0.5 size-4 text-ok" /> : <Clock className="mt-0.5 size-4 text-warn" />}<div><div className="text-[13.5px] font-medium">{t}</div><div className="t-sub">{b}</div></div></div>
  return (
    <div className="card-d">
      <div className="row-b flex-wrap px-5 py-4">
        <div className="row gap-3"><code className="font-mono text-[14px] font-medium">{domain.name}</code><DomainStatus status={domain.status} /></div>
        <div className="row"><span className="hidden t-xs sm:inline">Checked {relativeTime(domain.lastCheckedAt)}</span><Button size="sm" variant="secondary" loading={verify.isPending} onClick={() => verify.mutate()}><RefreshCw /> Check DNS</Button><ActionMenu label={`Actions for ${domain.name}`} items={[{ label: "Remove domain", icon: <Trash2 />, danger: true, onSelect: () => setDeleting(true) }]} /></div>
      </div>
      <div className="grid divide-y divide-line sm:grid-cols-2 sm:divide-x sm:divide-y-0">
        {row(domain.dkimStatus === "SUCCESS", "Sending", domain.dkimStatus === "SUCCESS" ? "DKIM-signed." : "Publish the 3 CNAME records.")}
        {row(domain.mxVerified, "Receiving", domain.mxVerified ? "Routes to AGMX." : "Point MX at Amazon SES.")}
      </div>
      <DnsRecordTable records={domain.records} />
      <ConfirmDialog open={deleting} onOpenChange={setDeleting} title={`Remove ${domain.name}?`} description="Deletes every inbox on this domain and its messages." confirmLabel="Remove" loading={remove.isPending} onConfirm={() => remove.mutate()} />
    </div>
  )
}
