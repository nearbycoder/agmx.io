import { eq } from "drizzle-orm"
import { buildOpenApiSpec } from "~/shared/api/Api"
import type { Principal } from "~/shared/api/domain"
import { ApiErrorBase, InvalidRequest, Unauthorized } from "~/shared/api/errors"
import { auth } from "../auth"
import { agents as agentsTable } from "../db/schema"
import { clientIpFromHeaders } from "../rate-limit"
import { ensureWorkersStarted } from "../runtime"
import { accountService as acc, domainsService as dom, signupsService as sgn } from "../services/Account"
import { agentsService as agt } from "../services/Agents"
import { currentDb, requireAccount } from "../services/Db"
import { mailService as mail } from "../services/Mail"
import { REPUTATION, reputationService as rep } from "../services/Reputation"
import { contentDisposition, storage } from "../services/Storage"
import { webhooksService as wh } from "../services/Webhooks"
import { installProcessAlerts } from "../system-mail"

installProcessAlerts()
ensureWorkersStarted()

const JH = { "content-type": "application/json" }, HEALTH = '{"ok":true,"version":"1.0.0"}', OK = '{"ok":true}'
let oaBuf: Buffer | null = null
const openApi = () => (oaBuf ??= Buffer.from(JSON.stringify(buildOpenApiSpec()), "utf8"))
const SCALAR = `<!doctype html><html><head><title>AGMX API Reference</title><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><script id="api-reference" data-url="/api/v1/openapi.json"></script><script src="https://cdn.jsdelivr.net/npm/@scalar/api-reference"></script></body></html>`
const j = (d: unknown, status = 200) => new Response(JSON.stringify(d), { status, headers: JH })
const ok = () => new Response(OK, { status: 200, headers: JH })
const bodyOf = async (req: Request): Promise<any> => { const t = await req.text(); if (!t) return {}; try { return JSON.parse(t) } catch { throw new InvalidRequest({ message: "Invalid JSON body." }) } }
const optInt = (v: string | null) => { if (!v) return undefined; const n = Number(v); if (!Number.isInteger(n)) throw new InvalidRequest({ message: `Expected integer, got "${v}".` }); return n }
const idem = (req: Request) => req.headers.get("idempotency-key")?.trim() || undefined

export const sessionPrincipal = async (headers: Headers): Promise<Principal | null> => {
  const s = await auth.api.getSession({ headers }).catch(() => null)
  return s ? { userId: s.user.id, email: s.user.email, role: (s.user as any).role ?? "user", plan: (s.user as any).plan ?? "free", kind: "session", agentId: null, apiKeyId: null } : null
}
export const authenticateRequest = async (req: Request): Promise<Principal> => {
  const raw = /^bearer\s+(.+)$/i.exec(req.headers.get("authorization")?.trim() ?? "")?.[1]?.trim() || req.headers.get("x-api-key")?.trim()
  if (raw) { const p = await agt.authenticate(raw); if (!p) throw new Unauthorized({ message: "Invalid or revoked API key." }); return p }
  return (await sessionPrincipal(req.headers)) ?? (() => { throw new Unauthorized({ message: "Not authenticated." }) })()
}
const repView = async (id: string) => {
  const [s, [r]] = await Promise.all([rep.stats(id), currentDb().select({ at: agentsTable.sendingPausedAt, reason: agentsTable.sendingPausedReason }).from(agentsTable).where(eq(agentsTable.id, id))])
  return { ...s, since: s.since.toISOString(), sendingPaused: r?.at ? { at: r.at.toISOString(), reason: r.reason } : null, thresholds: REPUTATION }
}

const dispatch = async (req: Request): Promise<Response> => {
  const m = req.method, url = req.url, qi = url.indexOf("?"), raw = qi < 0 ? url : url.slice(0, qi)
  const i = raw.indexOf("/api/v1"), sub = i >= 0 ? raw.slice(i + 7) : raw, path = sub.length > 1 && sub.endsWith("/") ? sub.slice(0, -1) : sub
  const sp = qi < 0 ? null : new URLSearchParams(url.slice(qi + 1)), q = (k: string) => sp?.get(k) ?? undefined, qn = (k: string) => optInt(sp?.get(k) ?? null), b = () => bodyOf(req)

  if (m === "GET") {
    if (path === "/health") return new Response(HEALTH, { status: 200, headers: JH })
    if (path === "/openapi.json") return new Response(openApi() as unknown as BodyInit, { status: 200, headers: JH })
    if (path === "/reference") return new Response(SCALAR, { status: 200, headers: { "content-type": "text/html; charset=utf-8" } })
    if (path.startsWith("/signup/")) { const id = decodeURIComponent(path.slice(8)); if (!id.includes("/")) return j(await sgn.poll(id, sp?.get("token") ?? "")) }
  }
  if (m === "POST" && path === "/signup") { const ip = clientIpFromHeaders((n) => req.headers.get(n)); return j(await sgn.start(await b(), { ip: ip !== "unknown" ? ip : null, userAgent: req.headers.get("user-agent") })) }

  const p = await authenticateRequest(req), s = path.split("/").filter(Boolean).map(decodeURIComponent), [r0, r1, r2, r3] = s, len = s.length
  switch (`${m}:${r0}:${len}${r2 ? `:${r2}` : ""}${r3 ? `:${r3}` : ""}`) {
    case "GET:me:1": return j(await acc.me(p))
    case "GET:usage:1": return j(await acc.usage(p, qn("days") ?? 30))
    case "GET:account:2": if (r1 === "export") { const d = await acc.exportData(p); return new Response(JSON.stringify(d, null, 2), { status: 200, headers: { ...JH, "content-disposition": `attachment; filename="agmx-export-${d.exportedAt.slice(0, 10)}.json"`, "cache-control": "no-store" } }) }; break
    case "DELETE:account:1": { await acc.deleteAccount(p, String((await b()).confirm ?? "")); const h = new Headers({ ...JH, "cache-control": "no-store" }); for (const n of ["agmx.session_token", "agmx.session_data", "agmx.dont_remember"]) { h.append("set-cookie", `${n}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax`); h.append("set-cookie", `__Secure-${n}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax`) }; return new Response(OK, { status: 200, headers: h }) }
    case "GET:agents:1": return j(await agt.list(p))
    case "POST:agents:1": return j(await agt.create(p, await b()))
    case "GET:agents:2": return j(await agt.get(p, r1!))
    case "PATCH:agents:2": return j(await agt.update(p, r1!, await b()))
    case "DELETE:agents:2": await agt.remove(p, r1!); return ok()
    case "POST:agents:3:webhook-secret": return j(await agt.rotateWebhookSecret(p, r1!))
    case "POST:agents:3:webhook-test": return j(await wh.test(p, r1!))
    case "GET:agents:3:webhook-deliveries": return j(await wh.list(p, r1!))
    case "GET:agents:3:reputation": await agt.get(p, r1!); return j(await repView(r1!))
    case "POST:agents:4:sending:pause": await agt.get(p, r1!); await rep.pause(r1!, (await b()).reason?.trim() || `Paused by ${p.kind === "agent_key" ? "agent" : p.email || "human"}.`, "human"); return j(await repView(r1!))
    case "POST:agents:4:sending:resume": await agt.get(p, r1!); requireAccount(p, "resume sending"); await rep.resume(r1!); return j(await repView(r1!))
    case "GET:inboxes:1": return j(await agt.listInboxes(p, q("agentId")))
    case "POST:inboxes:1": return j(await agt.createInbox(p, await b()))
    case "GET:inboxes:2": return j(await agt.getInbox(p, r1!))
    case "PATCH:inboxes:2": return j(await agt.updateInbox(p, r1!, await b()))
    case "DELETE:inboxes:2": await agt.removeInbox(p, r1!); return ok()
    case "GET:inboxes:3:rules": return j(await agt.listRules(p, r1!))
    case "POST:inboxes:3:rules": return j(await agt.createRule(p, r1!, await b()))
    case "PATCH:rules:2": return j(await agt.updateRule(p, r1!, await b()))
    case "DELETE:rules:2": await agt.deleteRule(p, r1!); return ok()
    case "GET:messages:1": return j(await mail.list(p, { inboxId: q("inboxId"), agentId: q("agentId"), threadId: q("threadId"), direction: q("direction") as any, folder: q("folder") as any, unread: q("unread") as any, q: q("q"), since: q("since"), limit: qn("limit"), cursor: q("cursor") }))
    case "POST:messages:1": return j(await mail.send(p, await b(), idem(req)))
    case "GET:messages:2": return r1 === "wait" ? j(await mail.wait(p, { inboxId: q("inboxId"), since: q("since"), timeout: qn("timeout"), from: q("from"), subject: q("subject") })) : j(await mail.get(p, r1!, q("markRead") === "true"))
    case "PATCH:messages:2": return j(await mail.update(p, r1!, await b()))
    case "DELETE:messages:2": await mail.remove(p, r1!); return ok()
    case "POST:messages:3:cancel": return j(await mail.cancelScheduled(p, r1!))
    case "POST:messages:3:reply": return j(await mail.reply(p, r1!, await b(), idem(req)))
    case "POST:messages:3:forward": return j(await mail.forward(p, r1!, await b(), idem(req)))
    case "GET:threads:1": return j(await mail.listThreads(p, { inboxId: q("inboxId"), agentId: q("agentId"), limit: qn("limit"), cursor: q("cursor") }))
    case "GET:threads:2": return j(await mail.getThread(p, r1!))
    case "GET:drafts:1": return j(await mail.list(p, { inboxId: q("inboxId"), limit: qn("limit"), cursor: q("cursor"), folder: "drafts" }))
    case "POST:drafts:1": return j(await mail.createDraft(p, await b()))
    case "PATCH:drafts:2": return j(await mail.updateDraft(p, r1!, await b()))
    case "DELETE:drafts:2": await mail.deleteDraft(p, r1!); return ok()
    case "POST:drafts:3:send": return j(await mail.sendDraft(p, r1!, (await b()).sendAt))
    case "GET:approvals:1": return j(await mail.listApprovals(p))
    case "POST:approvals:3:approve": return j(await mail.approve(p, r1!))
    case "POST:approvals:3:reject": return j(await mail.reject(p, r1!, (await b()).reason))
    case "GET:domains:1": return j(await dom.list(p))
    case "POST:domains:1": return j(await dom.create(p, String((await b()).name ?? "")))
    case "GET:domains:2": return j(await dom.get(p, r1!))
    case "DELETE:domains:2": await dom.remove(p, r1!); return ok()
    case "POST:domains:3:verify": return j(await dom.verify(p, r1!))
    case "GET:api-keys:1": return j(await agt.listKeys(p))
    case "POST:api-keys:1": return j(await agt.createKey(p, await b()))
    case "DELETE:api-keys:2": await agt.revokeKey(p, r1!); return ok()
    case "GET:signup-requests:1": return j(await sgn.list(p))
    case "GET:signup-requests:2": return j(await sgn.get(p, r1!))
    case "POST:signup-requests:3:approve": return j(await sgn.approve(p, r1!, await b()))
    case "POST:signup-requests:3:deny": await sgn.deny(p, r1!); return ok()
    case "GET:admin:2": if (r1 === "users") return j(await acc.adminUsers(p)); if (r1 === "system") return j(await acc.system(p)); break
    default:
      if (m === "GET" && r0 === "messages" && len === 4 && r2 === "attachments") {
        const f = await mail.attachment(p, r1!, r3!), safe = /^(image\/(png|jpe?g|gif|webp|avif)|application\/pdf|text\/plain)$/i.test(f.contentType), inline = safe && q("inline") === "1"
        if (f.storageKey) return new Response(null, { status: 302, headers: { location: await storage.signedUrl(f.storageKey, { filename: f.filename, contentType: safe ? f.contentType : "application/octet-stream", inline }), "cache-control": "private, max-age=60" } })
        return new Response(new Uint8Array(f.content ?? Buffer.alloc(0)), { status: 200, headers: { "content-type": safe ? f.contentType : "application/octet-stream", "content-disposition": contentDisposition(f.filename, inline), "cache-control": "private, max-age=3600", "x-content-type-options": "nosniff", ...(f.contentType.toLowerCase() === "application/pdf" ? {} : { "content-security-policy": "default-src 'none'; img-src 'self' data:; sandbox" }) } })
      }
      if (m === "PATCH" && r0 === "admin" && r1 === "users" && len === 3) return j(await acc.adminUpdateUser(p, r2!, await b()))
  }
  return j({ _tag: "NotFound", message: "Route not found.", resource: "route" }, 404)
}

export const handleApiRequest = async (req: Request): Promise<Response> => {
  try { return await dispatch(req) }
  catch (e) { if (e instanceof ApiErrorBase) return j(e.toJSON(), e.status); console.error("Unhandled API error:", e); return j({ _tag: "InternalError", message: "Internal server error." }, 500) }
}
export const apiHandler = { handler: handleApiRequest }
