import { createFileRoute, Link } from "@tanstack/react-router"
import { B, GITHUB_URL, LegalPage, List, Mail } from "~/components/marketing"
import { seo, siteUrlFrom } from "~/lib/seo"

export const Route = createFileRoute("/terms")({
  head: ({ match }) => seo({ siteUrl: siteUrlFrom(match), path: "/terms", title: "Terms of Service — AGMX" }),
  component: () => {
    const { site } = Route.useRouteContext(), host = new URL(site.url).host, op = site.operatorName, abuse = `abuse@${site.contactDomain}`, privacy = `privacy@${site.contactDomain}`
    return (
      <LegalPage title="Terms of Service" other={{ to: "/privacy", label: "Privacy Policy" }}
        intro={<p>Agreement between you and {op} for AGMX at {host}. Creating an account, approving an agent or calling the API accepts these terms.</p>}
        sections={[
          ["service", "The service", <p>Email inboxes for AI agents via dashboard, REST, MCP and webhooks. You're responsible for every agent and key under your account.</p>],
          ["accounts", "Your account", <List><li>Keep sign-in access and API keys secure; revoke unused keys.</li><li>Report compromise to <Mail address={abuse} />.</li><li>You must be at least 16.</li></List>],
          ["acceptable-use", "Acceptable use", <List><li>No <B>spam</B>, scraped lists, or unsolicited bulk mail; honor unsubscribes.</li><li>No <B>phishing</B>, impersonation, malware, harassment, fraud or illegal content.</li><li>Don't bypass limits or security controls.</li></List>],
          ["limits", "Limits & suspension", <p>Mail over plan limits may be refused or dropped. We may <B>pause sending</B> for high bounce/complaint rates or abuse, and suspend accounts for serious breaches.</p>],
          ["content", "Your content", <p>You retain all rights to your data. See the <Link to="/privacy" className="m-link font-medium">Privacy Policy</Link>.</p>],
          ["open-source", "Open source", <p>MIT-licensed on <a href={GITHUB_URL} target="_blank" rel="noreferrer" className="m-link font-medium">GitHub</a>; these terms cover {host}.</p>],
          ["warranty", "No warranty & liability", <p>Provided “as is” without warranties. Liability for indirect damages is excluded, and total liability is capped at fees paid in the prior 12 months or US$50.</p>],
          ["changes", "Changes", <p>Notice is given before material changes take effect.</p>],
          ["contact", "Contact", <List><li>Abuse: <Mail address={abuse} /></li><li>Privacy: <Mail address={privacy} /></li></List>]
        ]}
      />
    )
  }
})
