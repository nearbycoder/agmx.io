import { createFileRoute } from "@tanstack/react-router"
import { env } from "~/server/env"

export const Route = createFileRoute("/robots.txt")({
  server: { handlers: { GET: () => new Response(`User-agent: *\nAllow: /\nDisallow: /app\nDisallow: /claim/\nDisallow: /login\nDisallow: /api/\nAllow: /api/v1/openapi.json\nAllow: /api/v1/reference\n\nSitemap: ${env.appUrl}/sitemap.xml\n`, { headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "public, max-age=3600" } }) } }
})
