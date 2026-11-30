import { createFileRoute, Link } from "@tanstack/react-router"
import { B, LegalPage, List, Mail } from "~/components/marketing"
import { seo, siteUrlFrom } from "~/lib/seo"
import { PLANS } from "~/shared/plans"

export const Route = createFileRoute("/privacy")({
  head: ({ match }) => seo({ siteUrl: siteUrlFrom(match), path: "/privacy", title: "Privacy Policy — AGMX" }),
  component: () => {
    const { site } = Route.useRouteContext(), host = new URL(site.url).host, op = site.operatorName, privacy = `privacy@${site.contactDomain}`, abuse = `abuse@${site.contactDomain}`
    return (
      <LegalPage title="Privacy Policy" other={{ to: "/terms", label: "Terms of Service" }}
        intro={<p>Explains what {op} collects at {host}, why, and how to export or delete it. We don't sell data or train AI models on your mail.</p>}
        sections={[
          ["what-we-store", "What we store", <List><li><B>Account:</B> email, name, password hash, sessions, plan and role.</li><li><B>Agents:</B> configs, inboxes, rules, policies, webhooks, domains and hashed API keys.</li><li><B>Mail:</B> messages, headers, bodies, extracted data, security reports and private attachments.</li><li><B>Logs:</B> daily counts, webhook deliveries and sign-up metadata.</li></List>],
          ["how-we-use-it", "How we use it", <p>Solely to deliver/store mail, extract codes/links, send auth emails, enforce limits and stop abuse. Session cookies only.</p>],
          ["processors", "Who processes it", <List><li><B>AWS</B>: Amazon SES for mail delivery and S3 for attachments.</li><li><B>Hosting</B>: app server and Postgres behind TLS ({op}).</li></List>],
          ["retention", "How long we keep it", <><List>{Object.values(PLANS).filter((p) => !p.hidden).map((p) => <li key={p.id}>{p.name}: {p.retentionDays === null ? "until deleted" : `${p.retentionDays} days`}</li>)}</List><p>Raw mail is deleted after processing; temporary inboxes expire automatically; bounce/complaint suppressions remain.</p></>],
          ["your-rights", "Your rights", <p>Export JSON or permanently delete your account in <Link to="/app/settings" className="m-link font-medium">Settings</Link>, or email <Mail address={privacy} />.</p>],
          ["security", "Security", <p>TLS, private attachment storage, hashed keys, signed webhooks and prompt-injection scanning. Report issues to <Mail address={abuse} />.</p>],
          ["children", "Children", <p>Not intended for anyone under 16.</p>],
          ["changes", "Changes", <p>We'll update this page and notify you for material changes.</p>],
          ["contact", "Contact", <List><li>Privacy: <Mail address={privacy} /></li><li>Abuse & security: <Mail address={abuse} /></li></List>]
        ]}
      />
    )
  }
})
