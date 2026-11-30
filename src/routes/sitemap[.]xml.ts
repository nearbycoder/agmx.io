import { createFileRoute } from "@tanstack/react-router"
import { env } from "~/server/env"

const PAGES = [["/", "1.0", "weekly"], ["/pricing", "0.8", "monthly"], ["/docs", "0.9", "weekly"], ["/skill.md", "0.6", "weekly"], ["/llms.txt", "0.4", "monthly"], ["/api/v1/reference", "0.5", "weekly"], ["/terms", "0.3", "yearly"], ["/privacy", "0.3", "yearly"]] as const
export const Route = createFileRoute("/sitemap.xml")({
  server: { handlers: { GET: () => {
    const d = new Date().toISOString().slice(0, 10)
    return new Response(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${PAGES.map(([p, pr, cf]) => `  <url><loc>${env.appUrl}${p}</loc><lastmod>${d}</lastmod><changefreq>${cf}</changefreq><priority>${pr}</priority></url>`).join("\n")}\n</urlset>\n`, { headers: { "content-type": "application/xml; charset=utf-8", "cache-control": "public, max-age=3600" } })
  } } }
})
