import { createFileRoute, Link } from "@tanstack/react-router"
import { ArrowRight } from "lucide-react"
import { CONTAINER, FAQS, Faq, Features, FinalCta, HeroDemo, HowItWorks, MarketingShell, PricingPreview, SkillPrompt } from "~/components/marketing"
import { Button } from "~/components/ui"
import { seo, siteUrlFrom } from "~/lib/seo"
import { cn } from "~/lib/utils"
import { PLANS } from "~/shared/plans"

export const Route = createFileRoute("/")({
  head: ({ match }) => {
    const url = siteUrlFrom(match), offers = Object.values(PLANS).filter((p) => !p.hidden && p.priceMonthly !== null).map((p) => ({ "@type": "Offer", name: p.name, price: String(p.priceMonthly), priceCurrency: "USD", url: `${url}/pricing` }))
    const ld = { "@context": "https://schema.org", "@graph": [{ "@type": "Organization", "@id": `${url}/#org`, name: "AGMX", url, logo: `${url}/icon-512.png`, sameAs: ["https://github.com/nearbycoder/agmx.io"] }, { "@type": "WebSite", "@id": `${url}/#website`, name: "AGMX", url, publisher: { "@id": `${url}/#org` } }, { "@type": "SoftwareApplication", name: "AGMX", applicationCategory: "DeveloperApplication", operatingSystem: "Web", url, image: `${url}/og/home.png`, publisher: { "@id": `${url}/#org` }, offers }, { "@type": "FAQPage", mainEntity: FAQS.map((f) => ({ "@type": "Question", name: f.q, acceptedAnswer: { "@type": "Answer", text: f.a } })) }] }
    return { ...seo({ siteUrl: url, path: "/", title: "AGMX — Email inboxes for AI agents" }), scripts: [{ type: "application/ld+json", children: JSON.stringify(ld).replace(/</g, "\\u003c") }] }
  },
  component: () => (
    <MarketingShell className="overflow-x-clip">
      <main>
        <section className={cn(CONTAINER, "grid items-center gap-16 pt-14 pb-24 sm:pt-20 lg:grid-cols-2 lg:gap-12 lg:pt-24 lg:pb-32")}>
          <div className="min-w-0">
            <a href="/docs#quickstart" className="group s-link gap-2"><span className="dot bg-accent" />Agents can now sign themselves up<ArrowRight className="size-3.5 group-hover:translate-x-0.5" /></a>
            <h1 className="mt-6 text-5xl leading-[1.02] font-semibold tracking-[-0.04em] text-balance sm:text-6xl lg:text-[64px]">Email inboxes for AI agents</h1>
            <p className="mt-6 max-w-[31rem] text-[17px] leading-relaxed text-muted">Real addresses your agents can sign up with, read verification codes from and reply on — over REST, MCP or webhooks.</p>
            <div className="mt-8 flex flex-col gap-3 sm:flex-row"><Button asChild size="lg"><Link to="/login">Get started free</Link></Button><Button asChild size="lg" variant="secondary"><Link to="/docs">Read the docs</Link></Button></div>
            <SkillPrompt className="mt-10 w-full max-w-[31rem]" />
          </div>
          <div className="min-w-0 lg:pb-12"><HeroDemo /></div>
        </section>
        <HowItWorks /><Features /><PricingPreview /><Faq /><FinalCta />
      </main>
    </MarketingShell>
  )
})
