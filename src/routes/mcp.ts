import { createFileRoute } from "@tanstack/react-router"

const cors = { "access-control-allow-origin": "*", "access-control-allow-methods": "POST, GET, OPTIONS, DELETE", "access-control-allow-headers": "authorization, content-type, mcp-protocol-version, mcp-session-id, x-api-key", "access-control-expose-headers": "mcp-session-id" }
const err = (id: unknown, code: number, message: string, status = 200, extra?: Record<string, string>) => Response.json({ jsonrpc: "2.0", id, error: { code, message } }, { status, headers: extra ? { ...cors, ...extra } : cors })

export const Route = createFileRoute("/mcp")({
  server: {
    handlers: {
      OPTIONS: () => new Response(null, { status: 204, headers: cors }),
      DELETE: () => new Response(null, { status: 204, headers: cors }),
      GET: () => Response.json({ message: "AGMX MCP endpoint. POST JSON-RPC here with Authorization: Bearer agmx_…" }, { status: 405, headers: { ...cors, allow: "POST" } }),
      POST: async ({ request }) => {
        const [{ agentsService }, { handleRpcAsync }, limits] = await Promise.all([import("~/server/services/Agents"), import("~/server/mcp"), import("~/server/rate-limit")])
        const blocked = limits.badAuthLockout(request, cors) ?? limits.checkRequest(request, { headers: cors })
        if (blocked) return blocked
        const key = (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "").trim() || request.headers.get("x-api-key")?.trim() || new URL(request.url).searchParams.get("key") || ""
        const principal = key ? await agentsService.authenticate(key) : null
        if (!principal) return (key && limits.recordBadAuth(request, cors)) || err(null, -32001, "Unauthorized: send Authorization: Bearer agmx_…", 401, { "www-authenticate": 'Bearer realm="agmx"' })
        let body: unknown
        try { body = await request.json() } catch { return err(null, -32700, "Parse error", 400) }
        const batch = Array.isArray(body), items: unknown[] = Array.isArray(body) ? body : [body]
        if (!items.length || items.length > 20) return err(null, -32600, "Send 1–20 JSON-RPC messages per call.", 400)
        const out: unknown[] = []
        for (const m of items) {
          if (typeof m !== "object" || m === null || Array.isArray(m) || typeof (m as { method?: unknown }).method !== "string") {
            if (typeof m === "object" && m !== null && ("result" in m || "error" in m)) continue
            out.push({ jsonrpc: "2.0", id: typeof m === "object" && m !== null && "id" in m ? ((m as { id?: unknown }).id ?? null) : null, error: { code: -32600, message: "Invalid JSON-RPC object." } })
            continue
          }
          const r = await handleRpcAsync(principal, m as Parameters<typeof handleRpcAsync>[1])
          if (r !== null) out.push(r)
        }
        return out.length ? Response.json(batch ? out : out[0], { headers: cors }) : new Response(null, { status: 202, headers: cors })
      }
    }
  }
})
