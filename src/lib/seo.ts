import { createServerFn } from "@tanstack/react-start"

export interface SiteConfig { url: string; mailDomain: string; operatorName: string; contactDomain: string }
export interface SessionUser { id: string; email: string; name: string; role: string; plan: string; image: string | null }

export const getSiteConfig = createServerFn({ method: "GET" }).handler(async (): Promise<SiteConfig> => {
  const { env } = await import("~/server/env")
  return { url: env.appUrl, mailDomain: env.mailDomain, operatorName: env.operatorName, contactDomain: env.contactDomain }
})
let cached: SiteConfig | undefined
export const loadSiteConfig = async () => (cached ??= await getSiteConfig())

export const getSessionUser = createServerFn({ method: "GET" }).handler(async (): Promise<SessionUser | null> => {
  const [{ getRequest }, { auth }] = await Promise.all([import("@tanstack/react-start/server"), import("~/server/auth")])
  const s = await auth.api.getSession({ headers: getRequest().headers }).catch(() => null)
  if (!s) return null
  const u = s.user as typeof s.user & { role?: string; plan?: string }
  return { id: u.id, email: u.email, name: u.name, role: u.role ?? "user", plan: u.plan ?? "free", image: u.image ?? null }
})

export const DEFAULT_DESCRIPTION = "Real email inboxes for AI agents. Agents sign themselves up, read verification codes, send and reply — over REST, MCP or webhooks."
export interface SeoInput { siteUrl: string; path: string; title: string; description?: string; image?: string; type?: "website" | "article"; noindex?: boolean }
export const seo = ({ siteUrl, path, title, description = DEFAULT_DESCRIPTION, image = "/og/home.png", type = "website", noindex }: SeoInput) => {
  const url = `${siteUrl}${path}`, imageUrl = `${siteUrl}${image}`
  return {
    meta: [
      { title }, { name: "description", content: description }, { name: "robots", content: noindex ? "noindex, nofollow" : "index, follow, max-image-preview:large" },
      { property: "og:type", content: type }, { property: "og:site_name", content: "AGMX" }, { property: "og:url", content: url },
      { property: "og:title", content: title }, { property: "og:description", content: description }, { property: "og:image", content: imageUrl },
      { name: "twitter:card", content: "summary_large_image" }, { name: "twitter:title", content: title }, { name: "twitter:description", content: description }, { name: "twitter:image", content: imageUrl }
    ],
    links: noindex ? [] : [{ rel: "canonical", href: url }]
  }
}
export const siteUrlFrom = (match: { context: unknown }) => ((match.context as { site?: { url: string } }).site?.url ?? "https://agmx.io").replace(/\/$/, "")
