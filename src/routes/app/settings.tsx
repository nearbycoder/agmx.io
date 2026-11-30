import { createFileRoute, Link } from "@tanstack/react-router"
import { ArrowUpRight, Download, LogOut, Monitor, Moon, Sun, Trash2 } from "lucide-react"
import { useState } from "react"
import { toast } from "sonner"
import { Page, PageHeader } from "~/components/app/shell"
import { CopyField, KV, origin, Section } from "~/components/dashboard"
import { Button, Field, FormDialog, Input, Meter, Skeleton, useTheme } from "~/components/ui"
import { apiDel, authClient, errorMessage, signOutAndLeave, useAgents, useMe } from "~/lib/api"
import { cn, initials } from "~/lib/utils"

export const Route = createFileRoute("/app/settings")({ head: () => ({ meta: [{ title: "Settings — AGMX" }] }), component: SettingsPage })

function SettingsPage() {
  const { data: me } = useMe(), { data: agents } = useAgents(), { theme, setTheme } = useTheme()
  const [busy, setBusy] = useState<"" | "out" | "exp" | "del">(""), [delOpen, setDelOpen] = useState(false), [confirm, setConfirm] = useState("")
  const maxIb = Math.max(0, ...(agents ?? []).map((a) => a.inboxes.length)), email = me?.user.email ?? null, matches = Boolean(email && confirm.trim().toLowerCase() === email.toLowerCase())

  const downloadExport = async () => {
    setBusy("exp")
    try {
      const res = await fetch("/api/v1/account/export", { credentials: "same-origin" })
      if (!res.ok) throw new Error((await res.json().catch(() => null))?.message ?? "Export failed")
      const url = URL.createObjectURL(await res.blob())
      Object.assign(document.createElement("a"), { href: url, download: res.headers.get("content-disposition")?.match(/filename="([^"]+)"/)?.[1] ?? "agmx-export.json" }).click()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
    } catch (e) { toast.error(errorMessage(e)) } finally { setBusy("") }
  }
  const deleteAccount = async () => {
    if (!matches) return; setBusy("del")
    try { await apiDel("/account", { confirm: confirm.trim() }); await authClient.signOut().catch(() => {}); location.href = "/" }
    catch (e) { toast.error(errorMessage(e)); setBusy("") }
  }
  const usageRows = me ? [["Agents", me.usage.agents, me.plan.maxAgents], ["Inboxes / agent", maxIb, me.plan.inboxesPerAgent], ["Sends today", me.usage.sentToday, me.plan.dailySends], ["Sends (mo)", me.usage.sentThisMonth, me.plan.monthlySends], ["Received (mo)", me.usage.receivedThisMonth, me.plan.monthlyReceives], ["Custom domains", me.usage.domains, me.plan.customDomains]] as const : []

  return (
    <Page>
      <PageHeader title="Settings" description="Account, plan and preferences." />
      <div className="stack-lg max-w-3xl gap-10">
        <Section title="Profile">
          <div className="card row gap-4 p-5">
            {me ? <>
              <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-ink text-[14px] font-semibold text-bg">{initials(me.user.name || me.user.email)}</span>
              <div className="min-w-0 flex-1"><div className="row"><span className="truncate font-semibold">{me.user.name || "Unnamed"}</span>{me.user.role === "admin" && <span className="rounded border border-line px-1.5 text-[11px] text-muted">Operator</span>}</div><div className="truncate t-sub">{me.user.email}</div></div>
            </> : <Skeleton className="h-10 w-full" />}
          </div>
        </Section>
        <Section title="Plan & usage" description={me?.plan.name} action={<Link to="/pricing" className="s-link">Plans <ArrowUpRight className="size-3.5" /></Link>}>
          {me ? <div className="card-d">
            {usageRows.map(([l, used, max]) => <div key={l} className="flex min-h-11 items-center gap-4 px-5 py-2 text-[13.5px]"><span className="flex-1 text-muted">{l}</span>{max ? <Meter value={used} max={max} className="hidden w-24 sm:block" /> : null}<span className="w-32 text-right tabular-nums">{max === 0 && !used ? "—" : `${used.toLocaleString()} ${max === null ? "· ∞" : `/ ${max.toLocaleString()}`}`}</span></div>)}
            <KV label="Retention">{me.plan.retentionDays === null ? "Forever" : `${me.plan.retentionDays}d`}</KV>
            <KV label="Max message">{me.plan.maxMessageMb} MB out · {me.plan.maxInboundMb} MB in</KV>
          </div> : <Skeleton className="h-56" />}
        </Section>
        <Section title="Appearance">
          <div className="grid grid-cols-3 gap-3">{([["light", "Light", Sun], ["dark", "Dark", Moon], ["system", "System", Monitor]] as const).map(([v, l, I]) => <button key={v} onClick={() => setTheme(v)} aria-pressed={theme === v} className={cn("card row justify-center py-3 text-[13.5px] font-medium", theme === v ? "border-ink ring-1 ring-ink" : "text-muted hover:text-ink")}><I className="size-4" /> {l}</button>)}</div>
        </Section>
        <Section title="Endpoints">
          <div className="card-d">
            {[["REST", `${origin()}/api/v1`], ["MCP", `${origin()}/mcp`], ["OpenAPI", `${origin()}/api/v1/openapi.json`], ["skill.md", `${origin()}/skill.md`]].map(([l, v]) => <div key={l} className="row-resp px-5 py-3"><span className="t-sub">{l}</span><CopyField value={v!} label={l} className="w-full sm:max-w-sm" /></div>)}
            <KV label="Shared domain"><code className="mono">{me?.mailDomain ?? "…"}</code></KV>
            <KV label="Sending">{me ? (me.sendingEnabled ? "Amazon SES" : "Dev log") : "…"}</KV>
          </div>
        </Section>
        <Section title="Session & data">
          <div className="card-d">
            <div className="row-resp px-5 py-4"><div><div className="text-[13.5px] font-medium">Sign out</div><p className="t-sub">API keys keep working.</p></div><Button variant="secondary" loading={busy === "out"} onClick={async () => { setBusy("out"); if (!(await signOutAndLeave())) { setBusy(""); toast.error("Failed") } }}><LogOut /> Sign out</Button></div>
            <div className="row-resp px-5 py-4"><div><div className="text-[13.5px] font-medium">Export data</div><p className="t-sub">Download JSON archive.</p></div><Button variant="secondary" loading={busy === "exp"} onClick={downloadExport}><Download /> Export</Button></div>
            <div className="row-resp px-5 py-4"><div><div className="text-[13.5px] font-medium text-danger">Delete account</div><p className="t-sub">Permanently deletes everything.</p></div><Button variant="secondary" className="text-danger" disabled={!email} onClick={() => setDelOpen(true)}><Trash2 /> Delete</Button></div>
          </div>
          {email && <FormDialog open={delOpen} onOpenChange={(o) => { if (busy !== "del") { if (!o) setConfirm(""); setDelOpen(o) } }} title="Delete your account?" description="Cannot be undone." submitLabel="Delete account" submitVariant="danger" loading={busy === "del"} disabled={!matches} onSubmit={() => void deleteAccount()}><Field label={<>Type <span className="mono">{email}</span> to confirm</>} htmlFor="cd"><Input id="cd" autoComplete="off" spellCheck={false} value={confirm} onChange={(e) => setConfirm(e.target.value)} placeholder={email} /></Field></FormDialog>}
        </Section>
      </div>
    </Page>
  )
}
