import { Link } from "@tanstack/react-router"
import { AlertTriangle, ArrowRight, Check, Inbox, KeyRound, Menu, Minus, Moon, Plus, Sun, X } from "lucide-react"
import { useEffect, useState, type ReactNode } from "react"
import { Button, CodeBlock, CodeTabs, CopyButton, Logo, Modal, useTheme } from "~/components/ui"
import { cn } from "~/lib/utils"
import { formatLimit, PLANS, type Plan } from "~/shared/plans"

export const GITHUB_URL = "https://github.com/nearbycoder/agmx.io"
export const CONTAINER = "mx-auto w-full max-w-6xl px-5 sm:px-8"
const NAV = [["Docs", "/docs"], ["Pricing", "/pricing"], ["For agents", "/skill.md", 1]] as const
const FOOTER = [["Product", [["Pricing", "/pricing"], ["Dashboard", "/app"], ["Sign in", "/login"]]], ["Developers", [["Docs", "/docs"], ["API", "/api/v1/reference", 1], ["OpenAPI", "/api/v1/openapi.json", 1]]], ["Agents", [["skill.md", "/skill.md", 1], ["llms.txt", "/llms.txt", 1], ["GitHub", GITHUB_URL, 1]]]] as const

const GithubIcon = ({ className }: { className?: string }) => <svg viewBox="0 0 24 24" className={cn("size-4", className)} fill="currentColor" aria-hidden><path d="M12 .5C5.65.5.5 5.65.5 12a11.5 11.5 0 0 0 7.86 10.92c.58.1.79-.25.79-.56v-2c-3.2.7-3.87-1.37-3.87-1.37-.53-1.33-1.28-1.69-1.28-1.69-1.05-.72.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.77 2.71 1.26 3.37.96.1-.75.4-1.26.73-1.55-2.55-.29-5.24-1.28-5.24-5.69 0-1.26.45-2.29 1.19-3.1-.12-.29-.52-1.46.11-3.05 0 0 .97-.31 3.17 1.18a11 11 0 0 1 5.77 0c2.2-1.49 3.17-1.18 3.17-1.18.63 1.59.23 2.76.11 3.05.74.81 1.19 1.84 1.19 3.1 0 4.42-2.7 5.39-5.26 5.68.41.36.78 1.06.78 2.14v3.17c0 .31.21.67.8.56A11.5 11.5 0 0 0 23.5 12C23.5 5.65 18.35.5 12 .5Z" /></svg>
const ThemeToggle = ({ className }: { className?: string }) => { const { resolved, setTheme } = useTheme(); return <button type="button" onClick={() => setTheme(resolved === "dark" ? "light" : "dark")} className={cn("ibtn size-[30px]", className)} aria-label="Theme"><Sun className="hidden size-4 dark:block" /><Moon className="size-4 dark:hidden" /></button> }

function MarketingHeader() {
  const [open, setOpen] = useState(false)
  const nav = (cls: string, fn?: () => void) => NAV.map(([l, to, ext]) => ext ? <a key={l} href={to} className={cls}>{l}</a> : <Link key={l} to={to} onClick={fn} className={cls}>{l}</Link>)
  return (
    <header className="sticky top-0 z-40 border-b border-line bg-bg/85 backdrop-blur-xl">
      <div className={cn(CONTAINER, "row-b h-14")}>
        <div className="row gap-6"><Link to="/"><Logo /></Link><nav className="hidden gap-1 md:flex">{nav("s-link rounded-lg px-2.5 py-1.5")}</nav></div>
        <div className="row gap-1"><ThemeToggle className="hidden sm:inline-flex" /><Button asChild variant="ghost" size="sm" className="hidden sm:inline-flex"><Link to="/login">Sign in</Link></Button><Button asChild size="sm"><Link to="/login">Get started</Link></Button><Button variant="ghost" size="icon-sm" className="md:hidden" aria-label="Menu" onClick={() => setOpen(true)}><Menu /></Button></div>
      </div>
      <Modal open={open} onOpenChange={setOpen} overlayClass="md:hidden" className="card fixed inset-x-3 top-3 z-50 p-4 shadow-pop md:hidden">
        <div className="row-b"><Logo /><button type="button" onClick={() => setOpen(false)} className="ibtn" aria-label="Close"><X className="size-4" /></button></div>
        <nav className="mt-4 flex flex-col">{nav("rounded-lg px-3 py-2 text-[15px] font-medium hover:bg-bg-subtle", () => setOpen(false))}</nav>
        <div className="mt-3 row border-t border-line pt-3"><ThemeToggle /><Button asChild className="flex-1"><Link to="/login" onClick={() => setOpen(false)}>Sign in</Link></Button></div>
      </Modal>
    </header>
  )
}
const MarketingFooter = () => (
  <footer className="border-t border-line"><div className={cn(CONTAINER, "py-12")}>
    <div className="grid grid-cols-2 gap-8 md:grid-cols-[1.5fr_repeat(3,1fr)]">
      <div className="col-span-2 md:col-span-1"><Logo /><p className="mt-3 max-w-[17rem] t-sub">Real email inboxes for AI agents. Open source, on Amazon SES.</p></div>
      {FOOTER.map(([t, ls]) => <div key={t}><h4 className="text-[13px] font-medium">{t}</h4><ul className="mt-3 stack-sm">{ls.map(([l, h, ext]) => <li key={l}>{ext ? <a href={h} className="s-link" {...(h.startsWith("http") ? { target: "_blank", rel: "noreferrer" } : {})}>{l}</a> : <Link to={h as "/"} className="s-link">{l}</Link>}</li>)}</ul></div>)}
    </div>
    <div className="mt-10 row-b border-t border-line pt-6 t-xs"><span>© {new Date().getFullYear()} AGMX · MIT</span><div className="row gap-4"><Link to="/terms" className="hover:text-ink">Terms</Link><Link to="/privacy" className="hover:text-ink">Privacy</Link><a href={GITHUB_URL} target="_blank" rel="noreferrer"><GithubIcon /></a></div></div>
  </div></footer>
)
export const MarketingShell = ({ children, className }: { children: ReactNode; className?: string }) => <div className={cn("min-h-screen bg-bg", className)}><MarketingHeader />{children}<MarketingFooter /></div>
export const LegalPage = ({ title, intro, sections, other }: { title: string; intro: ReactNode; sections: Array<[string, string, ReactNode]>; other: { to: "/terms" | "/privacy"; label: string } }) => (
  <MarketingShell><main className={cn(CONTAINER, "max-w-3xl pt-16 pb-24")}><h1 className="text-4xl font-semibold tracking-[-0.035em]">{title}</h1><p className="mt-3 t-sub">Updated Nov 3, 2026 · <Link to={other.to} className="m-link">{other.label}</Link></p><div className="mt-8 text-[16px] leading-[1.7] text-ink-2">{intro}</div>{sections.map(([id, t, b]) => <section key={id} id={id} className="mt-10 scroll-mt-24"><h2 className="text-[20px] font-semibold">{t}</h2><div className="mt-3 stack text-[15px] leading-[1.7] text-ink-2">{b}</div></section>)}</main></MarketingShell>
)
export const List = ({ children }: { children: ReactNode }) => <ul className="stack-sm list-disc pl-5 marker:text-faint">{children}</ul>
export const Mail = ({ address }: { address: string }) => <a href={`mailto:${address}`} className="m-link font-medium">{address}</a>
export const B = ({ children }: { children: ReactNode }) => <strong className="font-medium text-ink">{children}</strong>

const METHODS = { GET: "bg-info-soft text-info", POST: "bg-ok-soft text-ok", PATCH: "bg-warn-soft text-warn", DELETE: "bg-danger-soft text-danger" } as const
export const Endpoint = ({ method, path, auth = true }: { method: keyof typeof METHODS; path: string; auth?: boolean }) => <div className="not-prose my-3 row rounded-lg border border-line bg-surface px-3 py-2"><span className={cn("rounded px-1.5 py-0.5 font-mono text-[11px] font-semibold", METHODS[method])}>{method}</span><code className="min-w-0 flex-1 truncate !border-0 !bg-transparent !p-0 font-mono text-[13px]">{path}</code>{!auth && <span className="t-xs">no auth</span>}<CopyButton value={path} size="xs" /></div>
export const Callout = ({ title, children }: { title?: ReactNode; children: ReactNode }) => <div className="not-prose my-4 flex gap-3 rounded-xl border border-warn/25 bg-warn-soft px-4 py-3 text-[13.5px] text-ink-2"><AlertTriangle className="mt-0.5 size-4 shrink-0 text-warn" /><div className="min-w-0">{title && <div className="font-semibold text-ink">{title}</div>}{children}</div></div>
export const DocTable = ({ head, rows }: { head: Array<ReactNode>; rows: Array<Array<ReactNode>> }) => <div className="not-prose tbl my-4"><table><thead><tr>{head.map((h, i) => <th key={i}>{h}</th>)}</tr></thead><tbody>{rows.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j}>{c}</td>)}</tr>)}</tbody></table></div>

const DEMO = [`$ curl -X POST agmx.io/api/v1/signup -d '{"name":"Scout"}'`, `→ 200 · userCode "KQ7M-3XPA"`, `✓ approved · scout@bot.agmx.io`, `$ curl agmx.io/api/v1/messages/wait?timeout=60`, `✉ noreply@github.com · 1.8s`, `  extracted.codes = ["482913"]`]
export function HeroDemo() {
  const [step, setStep] = useState(1)
  useEffect(() => { if (matchMedia("(prefers-reduced-motion: reduce)").matches) return setStep(DEMO.length); const t = setInterval(() => setStep((s) => (s >= DEMO.length ? 1 : s + 1)), 1300); return () => clearInterval(t) }, [])
  const ok = step >= 5
  return (
    <div className="relative mx-auto w-full max-w-[540px] lg:max-w-none">
      <div className="code-box"><pre className="min-h-[210px] p-5 font-mono text-[12.5px] leading-[1.8] whitespace-pre-wrap">{DEMO.slice(0, step).map((l, i) => <div key={i} className={l.startsWith("$") || l.startsWith("✓") ? "text-accent" : l.startsWith("✉") ? "text-[#61afef]" : "text-white/60"}>{l}</div>)}</pre></div>
      <div className="card relative z-10 mx-3 -mt-6 p-3 shadow-pop lg:absolute lg:right-0 lg:-bottom-10 lg:mt-0 lg:w-[74%]">
        <div className="row-b t-xs"><span className="row font-mono text-ink-2"><Inbox className="size-3.5" /> scout@bot.agmx.io</span><span className="row"><span className={cn("dot", ok ? "bg-accent" : "bg-line-strong")} />{ok ? "1 new · DKIM" : "Waiting…"}</span></div>
        {ok ? <div className="mt-2 row-b rounded-lg border border-line bg-surface-2 px-3 py-2 text-[12.5px]"><div className="min-w-0"><div className="font-semibold">GitHub — Verify device</div><div className="truncate text-muted">noreply@github.com</div></div><span className="row shrink-0 rounded bg-accent-soft px-2 py-0.5 font-mono font-semibold text-accent-ink"><KeyRound className="size-3" /> 482913</span></div> : <div className="mt-2 h-11 rounded-lg bg-surface-2 skeleton" />}
      </div>
    </div>
  )
}
const Sec = ({ id, children, className, divider = true }: { id?: string; children: ReactNode; className?: string; divider?: boolean }) => <section id={id} className={cn("scroll-mt-14", divider && "border-t border-line")}><div className={cn(CONTAINER, "py-20", className)}>{children}</div></section>
const Head = ({ title, description }: { title: ReactNode; description?: ReactNode }) => <div className="max-w-2xl"><h2 className="text-3xl font-semibold tracking-[-0.03em] sm:text-4xl">{title}</h2>{description && <p className="mt-3 text-[16px] text-muted">{description}</p>}</div>
export const SkillPrompt = ({ className }: { className?: string }) => { const p = "Read agmx.io/skill.md and set up your own inbox."; return <div className={cn("row max-w-full rounded-lg border border-line bg-surface py-1 pr-1 pl-3.5", className)}><span className="shrink-0 t-sub">Tell your agent</span><code className="min-w-0 flex-1 truncate mono">{p}</code><CopyButton value={p} label="Copied" /></div> }

export const HowItWorks = () => <Sec id="how"><Head title="From sign-up to first email in three steps." /><ol className="mt-10 grid gap-8 md:grid-cols-3">{[["Agent requests inbox", "POST /api/v1/signup returns an approval URL and code."], ["You approve it", "Review the agent and pick its address."], ["Send & receive", "Collects a scoped key for REST or MCP."]].map(([t, b], i) => <li key={t} className="border-t border-line pt-5"><span className="t-sub">Step {i + 1}</span><h3 className="mt-1.5 text-[16px] font-semibold">{t}</h3><p className="mt-1.5 text-[14px] text-muted">{b}</p></li>)}</ol></Sec>
const SAMPLES = [{ label: "curl", code: `curl https://agmx.io/api/v1/messages -H "Authorization: Bearer $AGMX_API_KEY" -d '{"to":"a@example.com","subject":"Hi","text":"Hello"}'` }, { label: "TS", code: `const { message } = await fetch("https://agmx.io/api/v1/messages/wait?timeout=60", { headers: { Authorization: \`Bearer \${key}\` } }).then((r) => r.json())` }, { label: "MCP", code: `{"mcpServers":{"agmx":{"type":"http","url":"https://agmx.io/mcp","headers":{"Authorization":"Bearer agmx_agt_…"}}}}` }]
export const Features = () => (
  <Sec id="features"><Head title="Built for software that reads email." />
    <div className="mt-10 grid items-center gap-8 lg:grid-cols-2"><CodeBlock title="GET /api/v1/messages/msg_01…" code={`{"extracted":{"codes":["482913"],"links":[{"kind":"verify","url":"https://github.com/…"}]}}`} /><CodeTabs tabs={SAMPLES} /></div>
    <div className="mt-10 grid gap-6 border-t border-line pt-10 sm:grid-cols-2 lg:grid-cols-3">{[["Codes & links", "OTPs, links, calendar, receipts, tracking and PDF text."], ["Prompt-injection defense", "Hidden HTML & Unicode stripped into safeText."], ["Send approvals", "Hold first-contact or all sends for review."], ["Temporary inboxes", "Throwaway addresses with TTL and allow-lists."], ["Sender rules", "Allow, block, label, forward and webhook rules."], ["Custom domains", "MX & DKIM for your own domain."]].map(([t, b]) => <div key={t}><h3 className="text-[14px] font-semibold">{t}</h3><p className="mt-1 t-sub">{b}</p></div>)}</div>
  </Sec>
)
const pRows = (p: Plan) => [["Agents", formatLimit(p.maxAgents)], ["Inboxes / agent", formatLimit(p.inboxesPerAgent)], ["Sends / mo", formatLimit(p.monthlySends)], ["Sends / day", formatLimit(p.dailySends)], ["Received / mo", formatLimit(p.monthlyReceives)], ["Custom domains", p.customDomains === 0 ? "—" : formatLimit(p.customDomains)], ["Retention", p.retentionDays === null ? "Forever" : `${p.retentionDays}d`]]
export const PricingCards = ({ compact }: { compact?: boolean }) => <div className="grid gap-4 lg:grid-cols-3">{Object.values(PLANS).filter((p) => !p.hidden).map((p) => <div key={p.id} className={cn("card flex flex-col p-6", p.highlight && "border-ink/80")}><div className="row"><h3 className="text-[15px] font-semibold">{p.name}</h3>{p.highlight && <span className="rounded bg-ink px-1.5 py-0.5 text-[11px] font-medium text-bg">Popular</span>}</div><p className="mt-1 t-sub">{p.tagline}</p><div className="mt-5 flex items-baseline gap-1.5"><span className="text-[40px] leading-none font-semibold tracking-[-0.04em] tabular-nums">${p.priceMonthly}</span><span className="t-sub">/ mo</span></div><Button asChild variant={p.highlight ? "primary" : "secondary"} className="mt-5 w-full"><Link to="/login">{p.priceMonthly === 0 ? "Start free" : `Request ${p.name}`}</Link></Button><div className="mt-5 flex-1 border-t border-line pt-5">{compact ? <ul className="stack-sm">{p.features.map((f) => <li key={f} className="row text-[13.5px] text-ink-2"><Check className="size-4 shrink-0 text-muted" />{f}</li>)}</ul> : <dl className="stack-sm">{pRows(p).map(([k, v]) => <div key={k} className="row-b text-[13.5px]"><dt className="text-muted">{k}</dt><dd className="font-medium tabular-nums">{v}</dd></div>)}</dl>}</div></div>)}</div>
export const SelfHostNote = ({ className }: { className?: string }) => <div className={cn("card row-resp px-6 py-5", className)}><div className="row gap-3"><GithubIcon className="size-5 shrink-0 text-muted" /><div><div className="text-[14px] font-semibold">Self-host for free</div><p className="t-sub">MIT licensed. Run on your own Amazon SES account.</p></div></div><Button asChild variant="secondary"><a href={GITHUB_URL} target="_blank" rel="noreferrer">GitHub</a></Button></div>
export const PricingPreview = () => <Sec id="pricing"><div className="row-resp items-end"><Head title="Priced by agents, not seats." /><Button asChild variant="secondary"><Link to="/pricing">Compare plans <ArrowRight /></Link></Button></div><div className="mt-8"><PricingCards compact /></div><SelfHostNote className="mt-4" /></Sec>
export const FAQS = [{ q: "Are these real email addresses?", a: "Yes — @bot.agmx.io or custom domains on Amazon SES with DKIM." }, { q: "How does self sign-up work?", a: "POST /api/v1/signup returns an approval link/code; poll for the one-time API key." }, { q: "How do agents get OTP codes?", a: "GET /api/v1/messages/wait returns extracted.codes and extracted.links." }, { q: "How are agents protected from prompt injection?", a: "Hidden HTML/Unicode is stripped into safeText, paired with allow-lists and send approvals." }, { q: "MCP or HTTP?", a: "Either — /mcp wraps the same services and limits as REST." }]
export function Faq({ divider = true }: { divider?: boolean }) { const [o, setO] = useState<number | null>(null); return <Sec id="faq" divider={divider}><div className="grid gap-10 lg:grid-cols-[1fr_1.6fr]"><Head title="Questions" description={<>Read <Link to="/docs" className="m-link">docs</Link> or <a href="/skill.md" className="m-link">skill.md</a>.</>} /><div className="divide-y divide-line border-y border-line">{FAQS.map((x, i) => <div key={x.q}><button type="button" onClick={() => setO(o === i ? null : i)} className="row-b w-full py-4 text-left text-[15px] font-medium" aria-expanded={o === i}>{x.q}{o === i ? <Minus className="size-4 text-muted" /> : <Plus className="size-4 text-muted" />}</button>{o === i && <p className="pb-4 text-[14px] text-muted">{x.a}</p>}</div>)}</div></div></Sec> }
export const FinalCta = () => <Sec className="flex flex-col items-center text-center"><h2 className="max-w-2xl text-4xl font-semibold tracking-[-0.035em] sm:text-5xl">Give your agent an inbox today.</h2><div className="mt-8 flex flex-col gap-3 sm:flex-row"><Button asChild size="lg"><Link to="/login">Get started free</Link></Button><Button asChild size="lg" variant="secondary"><Link to="/docs">Read docs</Link></Button></div><SkillPrompt className="mt-8 w-full max-w-[34rem]" /></Sec>
