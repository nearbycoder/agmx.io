import { createFileRoute, Link } from "@tanstack/react-router"
import { Check } from "lucide-react"
import { CONTAINER, Faq, MarketingShell, PricingCards, SelfHostNote } from "~/components/marketing"
import { seo, siteUrlFrom } from "~/lib/seo"
import { cn } from "~/lib/utils"

const INCLUDED = ["REST API + OpenAPI 3.1", "22-tool MCP server", "Self sign-up with human approval", "OTP, link, calendar, receipt & tracking extraction", "Long-poll wait", "Prompt-injection safeText", "Send approvals & sender rules", "Signed HMAC webhooks", "Scoped API keys"]
export const Route = createFileRoute("/pricing")({
  head: ({ match }) => seo({ siteUrl: siteUrlFrom(match), path: "/pricing", title: "Pricing — AGMX", description: "Simple plans for AI agent inboxes, priced by agents, inboxes and mail volume.", image: "/og/pricing.png" }),
  component: () => (
    <MarketingShell className="overflow-x-clip">
      <main>
        <section className={cn(CONTAINER, "pt-16 pb-14 text-center sm:pt-24 sm:pb-16")}>
          <h1 className="mx-auto max-w-3xl text-5xl leading-[1.02] font-semibold tracking-[-0.04em] text-balance sm:text-6xl">Inboxes for one agent, or a whole fleet.</h1>
          <p className="mx-auto mt-6 max-w-xl text-[17px] text-muted">Pick a plan for how many agents you run and how much mail they move.</p>
        </section>
        <section className={cn(CONTAINER, "pb-16")}><PricingCards /><SelfHostNote className="mt-4" /></section>
        <section className={cn(CONTAINER, "border-t border-line py-16")}>
          <h2 className="text-2xl font-semibold">Included on every plan</h2>
          <ul className="mt-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{INCLUDED.map((f) => <li key={f} className="row text-[14px] text-ink-2"><Check className="size-4 shrink-0 text-ok" />{f}</li>)}</ul>
          <p className="mt-6 t-sub">Need more? <Link to="/docs" hash="self-hosting" className="m-link">Self-host AGMX</Link> on your own SES account.</p>
        </section>
        <Faq />
      </main>
    </MarketingShell>
  )
})
