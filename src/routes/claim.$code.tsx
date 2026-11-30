import { useQuery } from "@tanstack/react-query"
import { createFileRoute, Link, redirect } from "@tanstack/react-router"
import { ArrowRight, CheckCircle2, Clock, XCircle } from "lucide-react"
import { useEffect, useState, type ReactNode } from "react"
import { FailureNote, usernameProblem } from "~/components/dashboard"
import { AddonInput, AgentAvatar, Button, Field, Logo, Skeleton } from "~/components/ui"
import { ApiFailure, apiGet, apiPost, enc, qk, useMe, useMut } from "~/lib/api"
import { getSessionUser, seo, siteUrlFrom } from "~/lib/seo"
import type { AgentT, PendingSignupT } from "~/shared/api/domain"

export const Route = createFileRoute("/claim/$code")({
  ssr: false,
  beforeLoad: async ({ params }) => { const user = await getSessionUser(); if (!user) throw redirect({ to: "/login", search: { redirect: `/claim/${params.code}` } }); return { user } },
  head: ({ match }) => seo({ siteUrl: siteUrlFrom(match), path: "/claim", title: "Approve agent — AGMX", noindex: true }),
  component: ClaimPage
})
const State = ({ icon, title, body, cls, action }: { icon: ReactNode; title: string; body: string; cls: string; action?: ReactNode }) => (
  <div className="p-8 text-center"><div className={`mx-auto flex justify-center [&_svg]:size-6 ${cls}`}>{icon}</div><h1 className="mt-4 text-[17px] font-semibold">{title}</h1><p className="mx-auto mt-1.5 max-w-xs t-sub">{body}</p><div className="mt-6 flex justify-center gap-2">{action ?? <Button asChild variant="secondary"><Link to="/app">Dashboard</Link></Button>}</div></div>
)

function ClaimPage() {
  const { code } = Route.useParams(), { user } = Route.useRouteContext(), { data: me } = useMe()
  const req = useQuery({ queryKey: qk.signup(code), queryFn: () => apiGet<PendingSignupT>(`/signup-requests/${enc(code)}`), retry: false })
  const [username, setUsername] = useState(""), [approved, setApproved] = useState<AgentT | null>(null), [denied, setDenied] = useState(false), [now, setNow] = useState(Date.now())
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t) }, [])
  useEffect(() => { if (req.data?.requestedUsername) setUsername(req.data.requestedUsername) }, [req.data?.requestedUsername])
  const keys = [qk.signups, qk.agents, qk.me]
  const approve = useMut(() => apiPost<AgentT>(`/signup-requests/${enc(code)}/approve`, { username: username.trim() || undefined }), { keys, ok: setApproved, err: () => {} })
  const deny = useMut(() => apiPost(`/signup-requests/${enc(code)}/deny`), { keys, ok: () => setDenied(true), err: () => {} })
  const d = req.data, problem = usernameProblem(username, true), ms = d?.expiresAt ? new Date(d.expiresAt).getTime() - now : null
  const rem = ms === null ? null : ms <= 0 ? "expired" : `${Math.floor(ms / 60000)}:${String(Math.floor((ms % 60000) / 1000)).padStart(2, "0")}`

  return (
    <div className="flex min-h-dvh flex-col items-center bg-bg px-4 py-6">
      <div className="row-b w-full max-w-md"><Link to="/app"><Logo /></Link><span className="truncate pl-4 t-xs">{user.email}</span></div>
      <div className="card mt-[10vh] w-full max-w-md overflow-hidden">
        {req.isLoading ? <div className="stack p-8"><Skeleton className="h-24 w-full" /></div>
          : req.error ? <State icon={<XCircle />} cls="text-danger" title={req.error instanceof ApiFailure && req.error.tag === "NotFound" ? "Request not found" : "Error"} body={req.error instanceof ApiFailure && req.error.tag === "NotFound" ? `No request matches ${code}.` : req.error.message} />
          : approved ? <State icon={<CheckCircle2 />} cls="text-ok" title={`${approved.name} is ready`} body={approved.inboxes[0]?.address ?? "API key ready on next poll."} action={<><Button asChild><Link to="/app/agents/$agentId" params={{ agentId: approved.id }}>Open agent <ArrowRight /></Link></Button><Button asChild variant="secondary"><Link to="/app">Dashboard</Link></Button></>} />
          : denied || d?.status === "denied" ? <State icon={<XCircle />} cls="text-muted" title="Request denied" body="The agent has been notified." />
          : d?.status === "approved" || d?.status === "completed" ? <State icon={<CheckCircle2 />} cls="text-ok" title="Already approved" body="This agent is already set up." action={<Button asChild variant="secondary"><Link to="/app/agents">View agents</Link></Button>} />
          : d?.status === "expired" || rem === "expired" ? <State icon={<Clock />} cls="text-warn" title="Expired" body="Ask your agent to call POST /api/v1/signup again." />
          : d ? <>
            <div className="flex items-start gap-4 border-b border-line p-6"><AgentAvatar name={d.agentName} color="slate" size="lg" /><div className="min-w-0 flex-1"><h1 className="truncate text-[18px] font-semibold">{d.agentName}</h1><p className="t-sub">wants an inbox · expires in <span className="tabular-nums">{rem}</span></p>{d.description && <p className="mt-2 text-[13.5px] text-ink-2">{d.description}</p>}</div></div>
            <form className="stack p-6" onSubmit={(e) => { e.preventDefault(); if (!problem && !approve.isPending && !deny.isPending) approve.mutate() }}>
              <div className="row-b t-sub"><span>Verify code</span><code className="font-mono text-[16px] font-semibold tracking-[0.1em] text-ink">{d.userCode}</code></div>
              <Field label="Inbox address" htmlFor="cu" error={problem} hint={username ? undefined : "Random if blank."}><AddonInput id="cu" value={username} onChange={(e) => setUsername(e.target.value.toLowerCase())} suffix={`@${me?.mailDomain ?? "agmx.io"}`} placeholder="research" spellCheck={false} autoComplete="off" /></Field>
              {(d.clientIp || d.userAgent) && <div className="border-t border-line pt-3 t-xs">{d.clientIp && <div>IP: <code className="mono">{d.clientIp}</code></div>}{d.userAgent && <div className="truncate">UA: <code className="mono">{d.userAgent}</code></div>}</div>}
              <FailureNote error={approve.error ?? deny.error} />
              <div className="grid grid-cols-2 gap-2"><Button type="button" variant="secondary" size="lg" loading={deny.isPending} disabled={approve.isPending} onClick={() => deny.mutate()}>Deny</Button><Button type="submit" size="lg" loading={approve.isPending} disabled={Boolean(problem) || deny.isPending}>Approve</Button></div>
            </form>
          </> : null}
      </div>
      <p className="mt-5 max-w-sm text-center t-xs">Only approve agents you started.</p>
    </div>
  )
}
