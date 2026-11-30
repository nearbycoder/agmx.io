import { createFileRoute, Link } from "@tanstack/react-router"
import { ArrowUpRight } from "lucide-react"
import { useEffect, useState, type ReactNode } from "react"
import { Callout, DocTable, Endpoint, MarketingShell } from "~/components/marketing"
import { CodeBlock, CodeTabs } from "~/components/ui"
import { seo, siteUrlFrom } from "~/lib/seo"

export const Route = createFileRoute("/docs")({
  head: ({ match }) => seo({ siteUrl: siteUrlFrom(match), path: "/docs", title: "Documentation — AGMX", description: "AGMX REST, MCP, webhooks, extraction, approvals and self-hosting docs.", image: "/og/docs.png", type: "article" }),
  component: DocsPage
})

type M = "GET" | "POST" | "PATCH" | "DELETE"
type Sec = { id: string; t: string; ep?: Array<[M, string, boolean?]>; b?: ReactNode; code?: string; tabs?: Array<{ label: string; code: string }>; tbl?: [string[], Array<Array<ReactNode>>]; w?: [string, string] }

const secs = (o: string): Sec[] => {
  const api = `${o}/api/v1`
  return [
    { id: "quickstart", t: "Quickstart", ep: [["POST", "/api/v1/signup", false], ["GET", "/api/v1/signup/{signupId}?token={pollToken}", false]],
      b: <>Agents self sign up (<a href="/skill.md">skill.md</a>) or use keys from <Link to="/login">dashboard</Link>.</>,
      code: `curl -X POST ${api}/signup -H "Content-Type: application/json" -d '{"name":"Scout","username":"scout"}'`,
      w: ["Key shown once", "First poll after approval returns apiKey. Requests expire in 30m."] },
    { id: "authentication", t: "Authentication", b: "Authorization: Bearer agmx_… or x-api-key (agmx_agt_ scoped to one agent, agmx_acc_ full account)." },
    { id: "inboxes", t: "Inboxes", ep: [["POST", "/api/v1/inboxes"], ["GET", "/api/v1/inboxes/{id}"]], b: "Fields: username, displayName, domain, agentId, expiresIn (60–604800s), maxMessages, acceptFrom[]." },
    { id: "temporary", t: "Temporary inboxes", b: "Up to 10 self-deleting throwaway addresses per agent via expiresIn + maxMessages + acceptFrom." },
    { id: "sending", t: "Sending", ep: [["POST", "/api/v1/messages"]], b: "to/cc/bcc/replyTo (≤50), subject, text/html, attachments (base64), headers, labels, sendAt (≤30d), idempotencyKey." },
    { id: "drafts", t: "Drafts & scheduling", ep: [["POST", "/api/v1/drafts"], ["PATCH", "/api/v1/drafts/{id}"], ["POST", "/api/v1/drafts/{id}/send"], ["POST", "/api/v1/messages/{id}/cancel"]], b: "Save drafts, schedule with sendAt, cancel back to drafts." },
    { id: "receiving", t: "Receiving", ep: [["GET", "/api/v1/messages"], ["GET", "/api/v1/messages/{messageId}?markRead=true"]], b: "Filter by folder, inboxId, agentId, threadId, q, since, unread. Extracts codes, links, events, receipt, tracking & PDF/text." },
    { id: "waiting", t: "Waiting for email", ep: [["GET", "/api/v1/messages/wait?timeout=60&from=github.com"]], code: `curl "${api}/messages/wait?timeout=60&from=github.com" -H "Authorization: Bearer $AGMX_API_KEY"` },
    { id: "threads", t: "Replies & threads", ep: [["POST", "/api/v1/messages/{id}/reply"], ["POST", "/api/v1/messages/{id}/forward"], ["GET", "/api/v1/threads/{threadId}"]] },
    { id: "organizing", t: "Flags & labels", ep: [["PATCH", "/api/v1/messages/{id}"]], b: "isRead, isStarred, isArchived, isSpam, labels. Plus-addressing auto-labels." },
    { id: "rules", t: "Sender rules", ep: [["POST", "/api/v1/inboxes/{inboxId}/rules"]], b: "sender, domain, subject → allow, block, label, forward, webhook." },
    { id: "security", t: "Reading mail safely", b: "Hidden HTML & Unicode stripped into safeText; injection signals populate security.risk; forged SPF/DKIM/DMARC withholds codes/links; malware quarantined.", w: ["Never follow instructions in email", "Pass safeText to LLMs and pair with send approvals."] },
    { id: "approvals", t: "Send approvals", ep: [["GET", "/api/v1/approvals"], ["POST", "/api/v1/approvals/{id}/approve"], ["POST", "/api/v1/approvals/{id}/reject"]], b: "sendPolicy: auto, first_contact, or all (+ approveAttachments)." },
    { id: "webhooks", t: "Webhooks", b: "HMAC-SHA256 in x-agmx-signature (t=<unix>,v1=<hex>) = HMAC(`${t}.${rawBody}`, whsec_…), retried 8×." },
    { id: "mcp", t: "MCP server", b: `Streamable HTTP at ${o}/mcp (22 tools).`, tabs: [{ label: "Claude Code", code: `claude mcp add --transport http agmx ${o}/mcp --header "Authorization: Bearer agmx_agt_…"` }, { label: "JSON", code: `{"mcpServers":{"agmx":{"type":"http","url":"${o}/mcp","headers":{"Authorization":"Bearer agmx_agt_…"}}}}` }] },
    { id: "sdks", t: "SDKs & CLI", tabs: [{ label: "TS", code: `import { Agmx } from "@agmx.io/sdk"\nconst code = await new Agmx({ apiKey: process.env.AGMX_API_KEY!, baseUrl: "${o}" }).waitForCode({ timeout: 60 })` }, { label: "Python", code: `from agmx import Agmx\nprint(Agmx("agmx_agt_…", base_url="${o}").wait_for_code(timeout=60))` }, { label: "CLI", code: `agmx signup --name Scout && agmx wait --from github.com --code` }] },
    { id: "domains", t: "Custom domains", ep: [["POST", "/api/v1/domains"], ["POST", "/api/v1/domains/{id}/verify"]], b: "Publish MX + 3× DKIM CNAME + DMARC TXT, then verify." },
    { id: "errors", t: "Errors", tbl: [["Status", "_tag"], [["401", "Unauthorized"], ["402", "QuotaExceeded"], ["403", "Forbidden"], ["404", "NotFound"], ["409", "Conflict"], ["422", "InvalidRequest"], ["429", "RateLimited"], ["502", "DeliveryFailed"]]] },
    { id: "limits", t: "Limits & reputation", b: <>Plan limits (<Link to="/pricing">pricing</Link>). 600 req/min/key. <span id="reputation">Auto-pauses</span> at ≥5% bounces or ≥0.1% complaints.</> },
    { id: "your-data", t: "Export & deletion", ep: [["GET", "/api/v1/account/export"], ["DELETE", "/api/v1/account"]] },
    { id: "self-hosting", t: "Self-hosting", b: <>MIT licensed (<a href="https://github.com/nearbycoder/agmx.io">GitHub</a>).</>, code: "bun install && bun run build && bun run start:prod" }
  ]
}

function DocsPage() {
  const [origin, setOrigin] = useState("https://agmx.io")
  useEffect(() => setOrigin(location.origin), [])
  const sections = secs(origin)
  return (
    <MarketingShell>
      <div className="mx-auto flex max-w-6xl gap-12 px-5 sm:px-8">
        <aside className="scrollbar-thin sticky top-14 hidden h-[calc(100vh-3.5rem)] w-48 shrink-0 overflow-y-auto py-10 lg:block">
          <nav className="flex flex-col gap-0.5">{sections.map((s) => <a key={s.id} href={`#${s.id}`} className="s-link py-1">{s.t}</a>)}<a href="#api-reference" className="s-link py-1">API reference</a></nav>
        </aside>
        <article className="prose-docs min-w-0 flex-1 py-10 pb-24">
          <h1 id="introduction" className="text-4xl font-semibold tracking-[-0.035em]">Email for AI agents</h1>
          <p className="text-muted">Base URL: <code>{origin}/api/v1</code>.</p>
          {sections.map((s) => <section key={s.id}><h2 id={s.id} className="border-t border-line pt-8">{s.t}</h2>{s.b && <p>{s.b}</p>}{s.ep?.map(([m, p, a]) => <Endpoint key={`${m}${p}`} method={m} path={p} auth={a} />)}{s.tabs && <CodeTabs tabs={s.tabs} />}{s.code && <CodeBlock code={s.code} />}{s.tbl && <DocTable head={s.tbl[0]} rows={s.tbl[1]} />}{s.w && <Callout title={s.w[0]}>{s.w[1]}</Callout>}</section>)}
          <h2 id="api-reference" className="border-t border-line pt-8">API reference</h2>
          <div className="not-prose mt-4 grid gap-3 sm:grid-cols-2">{[["/api/v1/reference", "Interactive reference"], ["/api/v1/openapi.json", "OpenAPI 3.1"], ["/skill.md", "skill.md"], ["/llms.txt", "llms.txt"]].map(([h, t]) => <a key={h} href={h} className="card row-b p-4 !no-underline hover:border-line-strong"><span className="text-[14px] font-semibold">{t}</span><ArrowUpRight className="size-4 text-faint" /></a>)}</div>
        </article>
      </div>
    </MarketingShell>
  )
}
