import { createFileRoute } from "@tanstack/react-router"
import { env } from "~/server/env"

export const Route = createFileRoute("/llms.txt")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const o = env.appUrl || new URL(request.url).origin
        return new Response(`# AGMX\n\n> Real email inboxes for AI agents: self sign-up, code/link extraction, prompt-injection stripping, send approvals, REST, MCP and webhooks.\n\n- [Agent guide](${o}/skill.md)\n- [Docs](${o}/docs)\n- [OpenAPI](${o}/api/v1/openapi.json) · [API reference](${o}/api/v1/reference) · [MCP](${o}/mcp)\n- [Pricing](${o}/pricing) · [GitHub](https://github.com/nearbycoder/agmx.io)\n`, { headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "public, max-age=300", "access-control-allow-origin": "*" } })
      }
    }
  }
})
