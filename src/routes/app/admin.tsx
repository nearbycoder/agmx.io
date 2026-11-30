import { useQuery } from "@tanstack/react-query"
import { createFileRoute } from "@tanstack/react-router"
import { AlertTriangle, ShieldAlert } from "lucide-react"
import { useState } from "react"
import { toast } from "sonner"
import { Page, PageHeader } from "~/components/app/shell"
import { CopyField, DataPanel, KV, NativeSelect, Notice, QueryError, Section } from "~/components/dashboard"
import { ConfirmDialog, EmptyState, Meter, Skeleton } from "~/components/ui"
import { apiGet, apiPatch, enc, qk, useMe, useMut } from "~/lib/api"
import { cn, relativeTime } from "~/lib/utils"
import type { AdminUserT, SystemStatusT } from "~/shared/api/domain"

export const Route = createFileRoute("/app/admin")({ head: () => ({ meta: [{ title: "Operator — AGMX" }] }), component: AdminPage })
const PLAN_NAMES = { free: "Starter", pro: "Pro", scale: "Scale", unlimited: "Unlimited" } as const

function AdminPage() {
  const { data: me, isLoading } = useMe()
  if (isLoading) return <Page><Skeleton className="h-64" /></Page>
  if (me?.user.role !== "admin") return <Page><div className="card"><EmptyState icon={<ShieldAlert />} title="Operators only" /></div></Page>
  return <Page><PageHeader title="Operator" description="Server health, Amazon SES and accounts." /><div className="stack-lg gap-10"><SystemSection /><UsersSection /></div></Page>
}

function SystemSection() {
  const { data: sys, isLoading, error, refetch } = useQuery({ queryKey: qk.system, queryFn: () => apiGet<SystemStatusT>("/admin/system") })
  if (error && !sys) return <div className="card"><QueryError error={error} onRetry={refetch} what="server status" /></div>
  if (isLoading || !sys) return <Skeleton className="h-64" />
  const ses = sys.sesAccount, dot = (ok: boolean | null) => <span className={cn("dot", ok === null ? "bg-faint" : ok ? "bg-ok" : "bg-warn")} />
  return (
    <Section title="System">
      <div className="card-d">
        <KV label="Mail transport"><span className="row">{dot(sys.mailTransport === "ses")}{sys.mailTransport === "ses" ? "Amazon SES" : "Dev log"}</span></KV>
        <KV label="Shared domain"><code className="mono">{sys.mailDomain}</code></KV>
        <KV label="AWS region"><code className="mono">{sys.awsRegion}</code></KV>
        <KV label="SES access">{ses ? <span className="row">{dot(ses.productionAccess)}{ses.productionAccess ? "Production" : `Sandbox (${ses.max24HourSend}/day)`}</span> : "—"}</KV>
        {ses && <div className="stack-sm px-5 py-3 text-[13.5px]"><div className="row-b"><span className="text-muted">SES 24h sends</span><span className="tabular-nums">{ses.sentLast24Hours.toLocaleString()} / {ses.max24HourSend.toLocaleString()}</span></div><Meter value={ses.sentLast24Hours} max={ses.max24HourSend} /></div>}
        <div className="row-resp px-5 py-3"><span className="t-sub">Inbound webhook ({sys.inboundTopics} topics)</span><CopyField value={sys.inboundWebhookUrl} label="Webhook URL" className="w-full sm:max-w-sm" /></div>
        <KV label="Allowed emails"><span className="mono">{sys.allowedEmails.join(", ")}</span></KV>
      </div>
      {sys.sesError && <Notice tone="danger"><AlertTriangle className="mt-0.5 size-4 shrink-0" /> {sys.sesError}</Notice>}
    </Section>
  )
}

function UsersSection() {
  const { data: me } = useMe(), { data: users, isLoading, error, refetch } = useQuery({ queryKey: qk.adminUsers, queryFn: () => apiGet<AdminUserT[]>("/admin/users") })
  const [roleChange, setRoleChange] = useState<{ userId: string; email: string; role: "user" | "admin" } | null>(null)
  const update = useMut((x: { userId: string; plan?: "free" | "pro" | "scale" | "unlimited"; role?: "user" | "admin" }) => apiPatch<AdminUserT>(`/admin/users/${enc(x.userId)}`, { plan: x.plan, role: x.role }), {
    keys: [qk.adminUsers, qk.me],
    ok: (u, x) => { setRoleChange(null); const before = users?.find((y) => y.id === x.userId)?.plan as typeof x.plan; if (x.plan && before && before !== x.plan) toast.success(`${u.email} → ${PLAN_NAMES[x.plan]}`, { action: { label: "Undo", onClick: () => update.mutate({ userId: x.userId, plan: before }) } }); else toast.success(`Updated ${u.email}`) }
  })
  const busy = (id: string) => update.isPending && update.variables?.userId === id
  return (
    <Section title="Accounts" description={users ? `${users.length} accounts` : undefined}>
      <DataPanel loading={isLoading} error={error} hasData={Boolean(users)} onRetry={refetch} what="accounts" skeletonClass="h-32">
        <div className="tbl"><table>
          <thead><tr><th>Account</th><th className="hidden text-right lg:table-cell">Agents</th><th className="hidden text-right lg:table-cell">Inboxes</th><th className="hidden text-right lg:table-cell">Sent</th><th>Plan</th><th>Role</th><th className="hidden xl:table-cell">Joined</th></tr></thead>
          <tbody>{users?.map((u) => {
            const locked = u.id === me?.user.id && u.role === "admin"
            const sel = <NativeSelect disabled={busy(u.id) || locked} aria-label={`Role for ${u.email}`} className="h-[30px] w-28 text-[13px]" value={u.role} onChange={(role) => setRoleChange({ userId: u.id, email: u.email, role: role as "user" | "admin" })}><option value="user">User</option><option value="admin">Operator</option></NativeSelect>
            return (
              <tr key={u.id} className={cn(busy(u.id) && "opacity-60")}>
                <td><div className="font-medium">{u.name || "—"}</div><div className="t-xs break-all">{u.email}</div></td>
                <td className="hidden text-right tabular-nums lg:table-cell">{u.agents}</td>
                <td className="hidden text-right tabular-nums lg:table-cell">{u.inboxes}</td>
                <td className="hidden text-right tabular-nums lg:table-cell">{u.sentThisMonth.toLocaleString()}</td>
                <td><NativeSelect disabled={busy(u.id)} aria-label={`Plan for ${u.email}`} className="h-[30px] w-32 text-[13px]" value={u.plan} onChange={(plan) => update.mutate({ userId: u.id, plan: plan as "free" | "pro" | "scale" | "unlimited" })}><option value="free">Starter</option><option value="pro">Pro</option><option value="scale">Scale</option><option value="unlimited">Unlimited</option></NativeSelect></td>
                <td>{locked ? <span title="Another operator must change your role">{sel}</span> : sel}</td>
                <td className="hidden text-muted xl:table-cell">{relativeTime(u.createdAt)}</td>
              </tr>
            )
          })}</tbody>
        </table></div>
      </DataPanel>
      <ConfirmDialog open={roleChange !== null} onOpenChange={(o) => !o && setRoleChange(null)} title={`Change role for ${roleChange?.email}?`} description="Updates operator privileges." confirmLabel="Confirm" tone={roleChange?.role === "admin" ? "primary" : "danger"} loading={update.isPending} onConfirm={() => roleChange && update.mutate({ userId: roleChange.userId, role: roleChange.role })} />
    </Section>
  )
}
