import { createFileRoute, Link } from "@tanstack/react-router"
import { KeyRound, Plus, Trash2 } from "lucide-react"
import { useState } from "react"
import { Page, PageHeader } from "~/components/app/shell"
import { CreateKeyDialog, DataPanel } from "~/components/dashboard"
import { ActionMenu, AgentAvatar, Button, ConfirmDialog, EmptyState } from "~/components/ui"
import { apiDel, enc, qk, useAgents, useApiKeys, useMut } from "~/lib/api"
import { fullDate, relativeTime } from "~/lib/utils"

export const Route = createFileRoute("/app/keys")({
  validateSearch: (s: Record<string, unknown>): { new?: boolean } => ({ new: s.new === true || s.new === "true" ? true : undefined }),
  head: () => ({ meta: [{ title: "API keys — AGMX" }] }),
  component: KeysPage
})

function KeysPage() {
  const { data: keys, isLoading, error, refetch } = useApiKeys(), { data: agents } = useAgents()
  const search = Route.useSearch(), navigate = Route.useNavigate(), creating = Boolean(search.new), setCreating = (v: boolean) => void navigate({ search: v ? { new: true } : {}, replace: true })
  const [revoking, setRevoking] = useState<{ id: string; name: string } | null>(null)
  const revoke = useMut((id: string) => apiDel(`/api-keys/${enc(id)}`), { keys: [qk.keys], msg: "Key revoked", ok: () => setRevoking(null) })
  const colorFor = (id: string | null) => agents?.find((a) => a.id === id)?.color ?? "slate"

  return (
    <Page>
      <PageHeader title="API keys" description="Account keys (agmx_acc_…) manage everything; agent keys (agmx_agt_…) are scoped to one agent." actions={<Button onClick={() => setCreating(true)}><Plus /> New key</Button>} />
      <DataPanel loading={isLoading} error={error} hasData={Boolean(keys?.length)} onRetry={refetch} what="API keys" skeletonClass="h-48" empty={<EmptyState icon={<KeyRound />} title="No API keys" description="Create a key for REST or MCP." action={<Button onClick={() => setCreating(true)}><Plus /> New key</Button>} />}>
        <div className="tbl"><table>
          <thead><tr><th>Name</th><th className="hidden sm:table-cell">Key</th><th className="hidden md:table-cell">Access</th><th className="hidden lg:table-cell">Last used</th><th className="hidden lg:table-cell">Created</th><th className="w-12" /></tr></thead>
          <tbody>{keys?.map((k) => (
            <tr key={k.id}>
              <td><div className="font-medium">{k.name}</div><div className="t-xs md:hidden">{k.scope === "agent" ? k.agentName : "Full account"} · {k.lastUsedAt ? relativeTime(k.lastUsedAt) : "never"}</div></td>
              <td className="hidden sm:table-cell"><code className="mono text-muted">{k.prefix}</code></td>
              <td className="hidden md:table-cell">{k.scope === "agent" && k.agentId ? <Link to="/app/agents/$agentId" params={{ agentId: k.agentId }} className="row hover:underline"><AgentAvatar name={k.agentName ?? "?"} color={colorFor(k.agentId)} size="xs" />{k.agentName}</Link> : "Full account"}</td>
              <td className="hidden text-muted lg:table-cell">{k.lastUsedAt ? relativeTime(k.lastUsedAt) : "Never"}</td>
              <td className="hidden text-muted lg:table-cell" title={fullDate(k.createdAt)}>{relativeTime(k.createdAt)}</td>
              <td className="text-right"><ActionMenu label={`Actions for ${k.name}`} items={[{ label: "Revoke key", icon: <Trash2 />, danger: true, onSelect: () => setRevoking({ id: k.id, name: k.name }) }]} /></td>
            </tr>
          ))}</tbody>
        </table></div>
      </DataPanel>
      <CreateKeyDialog open={creating} onOpenChange={setCreating} />
      <ConfirmDialog open={revoking !== null} onOpenChange={(o) => !o && setRevoking(null)} title={`Revoke “${revoking?.name}”?`} description="Stops working immediately." confirmLabel="Revoke" loading={revoke.isPending} onConfirm={() => revoking && revoke.mutate(revoking.id)} />
    </Page>
  )
}
