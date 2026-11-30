import { and, count, desc, eq, isNull, sql } from "drizzle-orm"
import type * as D from "~/shared/api/domain"
import { InvalidRequest, QuotaExceeded } from "~/shared/api/errors"
import { isValidEmail, normalizeUsername, RESERVED_USERNAMES, USERNAME_RE } from "~/shared/address"
import { agents, apiKeys, domains, inboxes, inboxRules, user, type AgentRow, type InboxRow, type InboxRuleRow } from "../db/schema"
import { env, isSystemAddress } from "../env"
import { canAccessAgent, conf, currentDb as db, forb, inv, iso, isoN, newId, nf, randomToken, requireAccount, serviceTag, sha256, sqlClient, thunk, toAgent, toInbox, useUnique, withTransaction } from "./Db"
import { quotaService } from "./Quota"

const ADJ = "swift,quiet,bright,clever,brave,lucid,nimble,steady,keen,calm,bold,witty,sunny,cosmic,amber,silver,neon,polar,rapid,zesty".split(",")
const NOUN = "otter,falcon,lynx,heron,fox,badger,orca,raven,gecko,panda,koala,wren,bison,manta,puffin,tapir,ibis,yak,newt,owl".split(",")
const randUser = () => `${ADJ[(Math.random() * 20) | 0]}-${NOUN[(Math.random() * 20) | 0]}-${1000 + ((Math.random() * 9000) | 0)}`
const DOM_RE = /^[a-z0-9.-]+\.[a-z]{2,}$/, lastUsedTouch = new Map<string, number>()

const checkUrl = (url: string | null | undefined, field = "webhookUrl"): string | null | undefined => {
  if (url === undefined || url === null || !url.trim()) return url === undefined ? undefined : null
  try {
    const u = new URL(url.trim()); if (!["https:", "http:"].includes(u.protocol)) throw 0
    if (env.isProduction && u.protocol !== "https:") inv("Webhook URLs must use https.", field)
    return u.toString()
  } catch (e) { if (e instanceof InvalidRequest) throw e; inv("Invalid webhook URL.", field) }
}
const toRule = (r: InboxRuleRow): D.InboxRuleT => ({ id: r.id, inboxId: r.inboxId, position: r.position, field: r.field, value: r.value, action: r.action, target: r.target, enabled: r.enabled, createdAt: iso(r.createdAt) })
const toKey = (r: typeof apiKeys.$inferSelect, agentName: string | null): D.ApiKeyT => ({ id: r.id, name: r.name, prefix: r.prefix, agentId: r.agentId, agentName, scope: r.agentId ? "agent" : "account", lastUsedAt: isoN(r.lastUsedAt), createdAt: iso(r.createdAt) })

const validateRule = (p: D.Principal, r: { field: string; value: string; action: string; target?: string | null }) => {
  const v = r.value.trim().toLowerCase(), target = r.target?.trim() || null
  if (r.field === "sender" && !v.includes("@")) inv("Sender rules need a full address.", "value")
  if (r.field === "domain" && !DOM_RE.test(v.replace(/^@/, ""))) inv("Domain rules need a domain.", "value")
  if ((r.action === "forward" || r.action === "webhook") && p.kind === "agent_key") inv("Requires a human or account key.", "action")
  if (r.action === "label" && !target) inv("Label rules need target.", "target")
  if (r.action === "forward" && !(target && isValidEmail(target))) inv("Forward rules need an email target.", "target")
  if (r.action === "webhook") { if (!target) inv("Webhook rules need a URL target.", "target"); checkUrl(target, "target") }
  return { value: r.field === "domain" ? v.replace(/^@/, "") : r.field === "subject" ? r.value.trim() : v, target: r.action === "label" ? target!.toLowerCase().slice(0, 40) : target }
}

const loadAgents = async (p: D.Principal, agentId?: string) => {
  const scope = p.agentId ?? agentId ?? null
  const rows = scope
    ? await sqlClient`select a.*, coalesce((select json_agg(i order by i.created_at) from inboxes i where i.agent_id = a.id), '[]'::json) as inboxes_json from agents a where a.user_id = ${p.userId} and a.id = ${scope} order by a.created_at desc`
    : await sqlClient`select a.*, coalesce((select json_agg(i order by i.created_at) from inboxes i where i.agent_id = a.id), '[]'::json) as inboxes_json from agents a where a.user_id = ${p.userId} order by a.created_at desc`
  const loaded = rows.map((r: any) => ({ webhookSecret: r.webhook_secret as string, agent: toAgent(r) }))
  const isRole = (a: (typeof loaded)[number]) => a.agent.inboxes.length > 0 && a.agent.inboxes.every((i) => isSystemAddress(i.address))
  return [...loaded.filter((a) => !isRole(a)), ...loaded.filter(isRole)]
}

const resolveDomain = async (userId: string, requested?: string) => {
  const domain = (requested ?? env.mailDomain).trim().toLowerCase()
  if (domain === env.mailDomain) return { domain, domainId: null as string | null }
  if (domain === env.operatorDomain) {
    if ((await db().select({ role: user.role }).from(user).where(eq(user.id, userId)).limit(1))[0]?.role !== "admin") inv(`Only operators can use ${domain}.`, "domain")
    return { domain, domainId: null as string | null }
  }
  const [row] = await db().select().from(domains).where(and(eq(domains.name, domain), eq(domains.userId, userId))).limit(1)
  if (!row) inv(`Domain ${domain} not connected.`, "domain")
  if (row!.status !== "verified") inv(`Domain ${domain} not verified.`, "domain")
  return { domain, domainId: row!.id as string | null }
}

const requireAgent = async (p: D.Principal, id: string): Promise<AgentRow> => {
  if (!canAccessAgent(p, id)) nf("agent")
  return (await db().select().from(agents).where(and(eq(agents.id, id), eq(agents.userId, p.userId))).limit(1))[0] ?? nf("agent")
}
const requireInbox = async (p: D.Principal, idOrAddr: string): Promise<InboxRow> => {
  const k = idOrAddr.trim().toLowerCase()
  const [r] = await db().select().from(inboxes).where(and(eq(inboxes.userId, p.userId), k.includes("@") ? eq(inboxes.address, k) : eq(inboxes.id, idOrAddr.trim()))).limit(1)
  if (!r || !canAccessAgent(p, r.agentId)) nf("inbox")
  return r!
}
const requireRule = async (p: D.Principal, id: string) => {
  const r = (await db().select().from(inboxRules).where(and(eq(inboxRules.id, id), eq(inboxRules.userId, p.userId))).limit(1))[0] ?? nf("rule")
  await requireInbox(p, r.inboxId); return r
}
const mintKey = async (userId: string, agentId: string | null, name: string) => {
  const key = `agmx_${agentId ? "agt" : "acc"}_${randomToken(40)}`, id = newId("key")
  const [row] = await db().insert(apiKeys).values({ id, userId, agentId, name, prefix: `${key.slice(0, 13)}…${key.slice(-4)}`, keyHash: sha256(key) }).returning()
  return { id, key, row: row! }
}
const createInboxForUser = async (userId: string, i: D.CreateInboxPayloadT & { agentId: string }): Promise<InboxRow> => {
  const temp = i.expiresIn !== undefined
  if (temp) {
    if (!Number.isInteger(i.expiresIn) || i.expiresIn! < 60 || i.expiresIn! > 7 * 86_400) inv("expiresIn must be 60s–7d.", "expiresIn")
    const [r] = await db().select({ n: count() }).from(inboxes).where(and(eq(inboxes.agentId, i.agentId), sql`${inboxes.expiresAt} is not null and ${inboxes.expiresAt} > now()`))
    if ((r?.n ?? 0) >= 10) throw new QuotaExceeded({ limit: "inboxes_per_agent", max: 10, used: r?.n ?? 0, message: "Max 10 active temporary inboxes." })
  } else await quotaService.checkInboxes(userId, i.agentId)
  if (i.maxMessages !== undefined && (!Number.isInteger(i.maxMessages) || i.maxMessages < 1 || i.maxMessages > 10_000)) inv("maxMessages must be 1–10000.", "maxMessages")
  const acceptFrom = (i.acceptFrom ?? []).map((v) => v.trim().toLowerCase()).filter(Boolean)
  for (const s of acceptFrom) if (!s.includes("@") && !DOM_RE.test(s.replace(/^@/, ""))) inv(`Invalid acceptFrom "${s}".`, "acceptFrom")
  const { domain, domainId } = await resolveDomain(userId, i.domain), explicit = Boolean(i.username?.trim())
  for (let n = 0; n < 5; n++) {
    const localPart = explicit ? normalizeUsername(i.username!) : temp ? `tmp-${randUser()}` : randUser()
    if (!USERNAME_RE.test(localPart) || localPart.includes("+")) inv("Invalid username.", "username")
    if (domain === env.mailDomain && (RESERVED_USERNAMES.has(localPart) || localPart.length < 3)) inv(localPart.length < 3 ? "Min 3 chars." : `"${localPart}" is reserved.`, "username")
    const address = `${localPart}@${domain}`
    const ins = await useUnique((d) => d.insert(inboxes).values({ id: newId("inb"), userId, agentId: i.agentId, domainId, localPart, domain, address, displayName: i.displayName ?? null, expiresAt: temp ? new Date(Date.now() + i.expiresIn! * 1000) : null, maxMessages: i.maxMessages ?? null }).returning())
    if (!ins) { if (!explicit) continue; conf(`${address} is taken.`) }
    const inbox = ins![0]!
    if (acceptFrom.length) await db().insert(inboxRules).values(acceptFrom.map((s, position) => ({ id: newId("rul"), userId, inboxId: inbox.id, position, field: s.includes("@") ? ("sender" as const) : ("domain" as const), value: s.replace(/^@/, ""), action: "allow" as const })))
    return inbox
  }
  return conf("Could not allocate unique username.")
}

export const agentsService = {
  requireAgent, requireInbox, mintKey,
  list: async (p: D.Principal) => (await loadAgents(p)).map((r) => r.agent),
  get: async (p: D.Principal, id: string): Promise<D.AgentWithSecretT> => { if (!canAccessAgent(p, id)) nf("agent"); const hit = (await loadAgents(p, id))[0] ?? nf("agent"); return { ...hit.agent, webhookSecret: hit.webhookSecret } },
  async createForUser(userId: string, i: D.CreateAgentPayloadT, opts?: { createInbox?: boolean }) {
    await quotaService.checkAgents(userId); const webhookUrl = checkUrl(i.webhookUrl)
    return withTransaction(async () => {
      const [agent] = await db().insert(agents).values({ id: newId("agt"), userId, name: i.name.trim(), description: i.description?.trim() || null, color: i.color ?? "lime", webhookUrl: webhookUrl ?? null, webhookSecret: `whsec_${randomToken(32)}`, sendPolicy: i.sendPolicy ?? "auto", approveAttachments: i.approveAttachments ?? false }).returning()
      const inbox = opts?.createInbox || i.username !== undefined || i.domain !== undefined || i.createApiKey ? await createInboxForUser(userId, { agentId: agent!.id, username: i.username, domain: i.domain, displayName: i.name }) : null
      return { agent: agent!, inbox }
    })
  },
  async create(p: D.Principal, i: D.CreateAgentPayloadT): Promise<D.CreateAgentResultT> {
    requireAccount(p, "create agents"); const { agent, inbox } = await agentsService.createForUser(p.userId, i)
    return { agent: toAgent(agent, inbox ? [toInbox(inbox)] : []), apiKey: i.createApiKey ? (await mintKey(p.userId, agent.id, `${agent.name} key`)).key : null }
  },
  async update(p: D.Principal, id: string, i: D.UpdateAgentPayloadT): Promise<D.AgentT> {
    const cur = await requireAgent(p, id)
    if (p.kind === "agent_key" && (i.sendPolicy !== undefined || i.approveAttachments !== undefined)) forb("Agent can't change send policy.")
    if (p.kind === "agent_key" && i.status === "active" && cur.status !== "active") forb("Only a human can resume a paused agent.")
    const webhookUrl = checkUrl(i.webhookUrl), patch: Partial<typeof agents.$inferInsert> = {}
    for (const k of ["sendPolicy", "approveAttachments", "color", "status"] as const) if (i[k] !== undefined) (patch as any)[k] = i[k]
    if (i.name !== undefined) patch.name = i.name.trim()
    if (i.description !== undefined) patch.description = i.description?.trim() || null
    if (webhookUrl !== undefined) patch.webhookUrl = webhookUrl
    if (Object.keys(patch).length) await db().update(agents).set(patch).where(eq(agents.id, id))
    const { webhookSecret: _, ...agent } = await agentsService.get(p, id); return agent
  },
  async remove(p: D.Principal, id: string) { requireAccount(p, "delete agents"); await requireAgent(p, id); await db().delete(agents).where(eq(agents.id, id)) },
  async rotateWebhookSecret(p: D.Principal, id: string) { await requireAgent(p, id); await db().update(agents).set({ webhookSecret: `whsec_${randomToken(32)}` }).where(eq(agents.id, id)); return agentsService.get(p, id) },
  async listInboxes(p: D.Principal, agentId?: string) { const s = p.agentId ?? agentId; return (await db().select().from(inboxes).where(and(eq(inboxes.userId, p.userId), s ? eq(inboxes.agentId, s) : undefined)).orderBy(inboxes.createdAt)).map(toInbox) },
  getInbox: async (p: D.Principal, id: string) => toInbox(await requireInbox(p, id)),
  async createInbox(p: D.Principal, i: D.CreateInboxPayloadT) { const agentId = p.agentId ?? i.agentId; if (!agentId) inv("agentId is required.", "agentId"); await requireAgent(p, agentId!); return toInbox(await createInboxForUser(p.userId, { ...i, agentId: agentId! })) },
  async updateInbox(p: D.Principal, id: string, i: D.UpdateInboxPayloadT) {
    const r = await requireInbox(p, id)
    if (p.kind === "agent_key" && i.status === "active" && r.status !== "active") forb("Only a human can reopen this inbox.")
    const patch: Partial<typeof inboxes.$inferInsert> = {}
    if (i.displayName !== undefined) patch.displayName = i.displayName?.trim() || null
    if (i.status !== undefined) patch.status = i.status
    return toInbox(Object.keys(patch).length ? (await db().update(inboxes).set(patch).where(eq(inboxes.id, r.id)).returning())[0]! : r)
  },
  async removeInbox(p: D.Principal, id: string) { const r = await requireInbox(p, id); await db().delete(inboxes).where(eq(inboxes.id, r.id)) },
  async listKeys(p: D.Principal) { requireAccount(p, "manage API keys"); return (await db().select({ key: apiKeys, agentName: agents.name }).from(apiKeys).leftJoin(agents, eq(agents.id, apiKeys.agentId)).where(and(eq(apiKeys.userId, p.userId), isNull(apiKeys.revokedAt))).orderBy(desc(apiKeys.createdAt))).map((r) => toKey(r.key, r.agentName)) },
  async createKey(p: D.Principal, i: D.CreateApiKeyPayloadT): Promise<D.CreatedApiKeyT> { requireAccount(p, "manage API keys"); const a = i.agentId ? await requireAgent(p, i.agentId) : null; const { key, row } = await mintKey(p.userId, a?.id ?? null, i.name.trim()); return { apiKey: toKey(row, a?.name ?? null), key } },
  async revokeKey(p: D.Principal, id: string) { requireAccount(p, "manage API keys"); if (!(await db().update(apiKeys).set({ revokedAt: new Date() }).where(and(eq(apiKeys.id, id), eq(apiKeys.userId, p.userId), isNull(apiKeys.revokedAt))).returning({ id: apiKeys.id })).length) nf("api_key", "API key") },
  async listRules(p: D.Principal, inboxId: string) { const ib = await requireInbox(p, inboxId); return (await db().select().from(inboxRules).where(eq(inboxRules.inboxId, ib.id)).orderBy(inboxRules.position, inboxRules.createdAt)).map(toRule) },
  async createRule(p: D.Principal, inboxId: string, i: D.CreateRulePayloadT) {
    const ib = await requireInbox(p, inboxId), [ex] = await db().select({ n: count() }).from(inboxRules).where(eq(inboxRules.inboxId, ib.id))
    if ((ex?.n ?? 0) >= 50) inv("Max 50 rules per inbox.")
    const clean = validateRule(p, i)
    return toRule((await db().insert(inboxRules).values({ id: newId("rul"), userId: ib.userId, inboxId: ib.id, position: i.position ?? ex?.n ?? 0, field: i.field, value: clean.value, action: i.action, target: clean.target, enabled: i.enabled ?? true }).returning())[0]!)
  },
  async updateRule(p: D.Principal, id: string, i: D.UpdateRulePayloadT) {
    const cur = await requireRule(p, id), m = { field: i.field ?? cur.field, value: i.value ?? cur.value, action: i.action ?? cur.action, target: i.target !== undefined ? i.target : cur.target }, clean = validateRule(p, m)
    return toRule((await db().update(inboxRules).set({ field: m.field, value: clean.value, action: m.action, target: clean.target, ...(i.position !== undefined ? { position: i.position } : {}), ...(i.enabled !== undefined ? { enabled: i.enabled } : {}) }).where(eq(inboxRules.id, id)).returning())[0]!)
  },
  async deleteRule(p: D.Principal, id: string) { await requireRule(p, id); await db().delete(inboxRules).where(eq(inboxRules.id, id)) },
  async authenticate(key: string): Promise<D.Principal | null> {
    if (!key.startsWith("agmx_")) return null
    const [r] = await sqlClient<{ id: string; user_id: string; agent_id: string | null; last_used_at: Date | null; email: string; role: string; plan: string }[]>`select k.id, k.user_id, k.agent_id, k.last_used_at, u.email, u.role, u.plan from api_keys k join "user" u on u.id = k.user_id where k.key_hash = ${sha256(key)} and k.revoked_at is null limit 1`
    if (!r) return null
    const now = Date.now(), touched = lastUsedTouch.get(r.id) ?? (r.last_used_at?.getTime() ?? 0)
    if (now - touched > 60_000) { lastUsedTouch.set(r.id, now); if (lastUsedTouch.size > 10_000) lastUsedTouch.clear(); void sqlClient`update api_keys set last_used_at = now() where id = ${r.id}`.catch(() => {}) }
    return { userId: r.user_id, email: r.email, role: r.role, plan: r.plan, kind: r.agent_id ? "agent_key" : "account_key", agentId: r.agent_id, apiKeyId: r.id }
  }
}
export const Agents = serviceTag("agmx/services/Agents", { mintKey: (u: string, a: string | null, n: string) => thunk(() => mintKey(u, a, n)), authenticate: (k: string) => thunk(() => agentsService.authenticate(k)) })
