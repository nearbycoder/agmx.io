import { resolveMx } from "node:dns/promises"
import { and, asc, desc, eq, getTableColumns, gt, gte, inArray, sql } from "drizzle-orm"
import type * as D from "~/shared/api/domain"
import { Unauthorized } from "~/shared/api/errors"
import { PLANS, getPlan } from "~/shared/plans"
import { agentSignups, agents, apiKeys, attachments, domains, inboxRules, inboxes, messages, session, storageDeletions, threads, usageDaily, user, webhookDeliveries, type DomainRow, type SignupRow } from "../db/schema"
import { env } from "../env"
import { mailTransport } from "../system-mail"
import { agentsService } from "./Agents"
import { conf, currentDb as db, forb, inv, iso, newId, nf, randomToken, requireAccount, requireAdmin, safeEqual, sha256, sqlClient, thunk, toDomain, toInbox, userCode, useUnique, withTransaction } from "./Db"
import { quotaService, utcDay, utcMonthStart } from "./Quota"
import { storage } from "./Storage"

const adminRows = (uid?: string) => db().select({
  id: user.id, email: user.email, name: user.name, role: user.role, plan: user.plan, createdAt: user.createdAt,
  agents: sql<number>`(select count(*)::int from ${agents} where ${agents.userId} = "user"."id")`,
  inboxes: sql<number>`(select count(*)::int from ${inboxes} where ${inboxes.userId} = "user"."id")`,
  sentThisMonth: sql<number>`(select coalesce(sum(${usageDaily.sent}), 0)::int from ${usageDaily} where ${usageDaily.userId} = "user"."id" and ${usageDaily.day} >= ${utcMonthStart()})`
}).from(user).where(uid ? eq(user.id, uid) : undefined).orderBy(desc(user.createdAt)).limit(500)

export const accountService = {
  async me(p: D.Principal): Promise<D.MeT> {
    const uid = p.userId, aid = p.agentId, day = utcDay(), month = utcMonthStart()
    const [row] = await sqlClient`
      select u.email, u.name, u.role, u.plan, u.image, u.created_at,
        (select count(*)::int from agents where user_id = ${uid} and (${aid}::text is null or id = ${aid})) as agents_count,
        (select count(*)::int from domains where user_id = ${uid}) as domains_count,
        ib.inboxes_count, ib.messages_stored, ud.sent_today, ud.sent_this_month, ud.received_this_month, ud.dropped_this_month
      from "user" u
      cross join lateral (select count(*) filter (where ${aid}::text is null or agent_id = ${aid})::int as inboxes_count, coalesce(sum(message_count), 0)::int as messages_stored from inboxes where user_id = ${uid}) ib
      cross join lateral (select coalesce(sum(sent) filter (where day = ${day}), 0)::int as sent_today, coalesce(sum(sent), 0)::int as sent_this_month, coalesce(sum(received), 0)::int as received_this_month, coalesce(sum(dropped), 0)::int as dropped_this_month from usage_daily where user_id = ${uid} and day >= ${month}) ud
      where u.id = ${uid} limit 1`
    const { id, name, priceMonthly, maxAgents, inboxesPerAgent, monthlySends, dailySends, monthlyReceives, maxInboundMb, customDomains, retentionDays, maxMessageMb } = getPlan(row?.plan)
    return {
      user: { id: uid, email: row?.email ?? p.email, name: row?.name ?? "", role: row?.role ?? "user", image: row?.image ?? null, createdAt: iso(row?.created_at ?? new Date()) },
      auth: { kind: p.kind, agentId: aid },
      plan: { id, name, priceMonthly, maxAgents, inboxesPerAgent, monthlySends, dailySends, monthlyReceives, maxInboundMb, customDomains, retentionDays, maxMessageMb },
      usage: { agents: row?.agents_count ?? 0, inboxes: row?.inboxes_count ?? 0, domains: row?.domains_count ?? 0, sentToday: row?.sent_today ?? 0, sentThisMonth: row?.sent_this_month ?? 0, receivedThisMonth: row?.received_this_month ?? 0, droppedThisMonth: row?.dropped_this_month ?? 0, messagesStored: row?.messages_stored ?? 0 },
      mailDomain: env.mailDomain, operatorDomain: row?.role === "admin" && p.kind !== "agent_key" ? env.operatorDomain : null, sendingEnabled: mailTransport.name === "ses", devTools: env.devInbound
    }
  },
  async usage(p: D.Principal, days: number): Promise<D.UsageSeriesT> {
    const span = Math.min(Math.max(days, 1), 365), start = new Date(Date.now() - (span - 1) * 86_400_000)
    const byDay = new Map((await db().select().from(usageDaily).where(and(eq(usageDaily.userId, p.userId), gte(usageDaily.day, start.toISOString().slice(0, 10))))).map((r) => [r.day, r]))
    return { days: Array.from({ length: span }, (_, i) => { const day = new Date(start.getTime() + i * 86_400_000).toISOString().slice(0, 10), r = byDay.get(day); return { day, sent: r?.sent ?? 0, received: r?.received ?? 0 } }) }
  },
  adminUsers: async (p: D.Principal): Promise<D.AdminUserT[]> => { requireAdmin(p); return (await adminRows()).map((r) => ({ ...r, createdAt: iso(r.createdAt) })) },
  async adminUpdateUser(p: D.Principal, uid: string, patch: D.UpdateAdminUserPayloadT): Promise<D.AdminUserT> {
    requireAdmin(p)
    if (patch.role === "user" && uid === p.userId) forb("Can't remove your own operator role.")
    const set: Partial<typeof user.$inferInsert> = {}; if (patch.plan) set.plan = patch.plan; if (patch.role) set.role = patch.role
    if (Object.keys(set).length) await db().update(user).set(set).where(eq(user.id, uid))
    const [row] = await adminRows(uid); if (!row) nf("user")
    return { ...row!, createdAt: iso(row!.createdAt) }
  },
  async system(p: D.Principal): Promise<D.SystemStatusT> {
    requireAdmin(p); let sesAccount: D.SystemStatusT["sesAccount"] = null, sesError: string | null = null
    try { sesAccount = await mailTransport.account() } catch (e) { sesError = e instanceof Error ? e.message : String(e) }
    return { mailTransport: mailTransport.name, mailDomain: env.mailDomain, awsRegion: env.aws.region, sesConfigured: mailTransport.name === "ses", inboundWebhookUrl: `${env.appUrl}/api/inbound/ses`, inboundTopics: env.aws.inboundTopicArns.length, production: env.isProduction, allowedEmails: env.allowedEmails.length ? env.allowedEmails : ["* (open sign-ups)"], sesAccount, sesError }
  },
  async exportData(p: D.Principal) {
    requireAccount(p, "export account data"); const uid = p.userId, d = db()
    const { webhookSecret: _s, ...aC } = getTableColumns(agents), { keyHash: _h, ...kC } = getTableColumns(apiKeys), { content: _c, storageKey: _k, ...atC } = getTableColumns(attachments), { searchText: _st, ...mC } = getTableColumns(messages)
    const [pr, ag, ib, rl, dm, ky, th, ms, at, us] = await Promise.all([
      d.select({ id: user.id, email: user.email, name: user.name, role: user.role, plan: user.plan, createdAt: user.createdAt }).from(user).where(eq(user.id, uid)),
      d.select(aC).from(agents).where(eq(agents.userId, uid)).orderBy(asc(agents.createdAt)), d.select().from(inboxes).where(eq(inboxes.userId, uid)).orderBy(asc(inboxes.createdAt)),
      d.select().from(inboxRules).where(eq(inboxRules.userId, uid)).orderBy(asc(inboxRules.inboxId), asc(inboxRules.position)), d.select().from(domains).where(eq(domains.userId, uid)).orderBy(asc(domains.createdAt)),
      d.select(kC).from(apiKeys).where(eq(apiKeys.userId, uid)).orderBy(asc(apiKeys.createdAt)), d.select().from(threads).where(eq(threads.userId, uid)).orderBy(asc(threads.createdAt)),
      d.select(mC).from(messages).where(eq(messages.userId, uid)).orderBy(asc(messages.createdAt)), d.select(atC).from(attachments).where(eq(attachments.userId, uid)).orderBy(asc(attachments.createdAt)),
      d.select().from(usageDaily).where(eq(usageDaily.userId, uid)).orderBy(asc(usageDaily.day))
    ])
    return { format: "agmx-export" as const, version: 1 as const, exportedAt: new Date().toISOString(), profile: pr[0] ?? { id: uid, email: p.email }, agents: ag, inboxes: ib, rules: rl, domains: dm, apiKeys: ky, threads: th, messages: ms, attachments: at, usage: us }
  },
  async deleteAccount(p: D.Principal, confirm: string) {
    if (p.kind !== "session") forb("Only a signed-in human can delete an account.")
    const [row] = await db().select({ email: user.email }).from(user).where(eq(user.id, p.userId)); if (!row) forb("Account not found.")
    if (confirm.trim().toLowerCase() !== row!.email.toLowerCase()) inv("Type your account email to confirm.", "confirm")
    for (const dom of await db().select({ name: domains.name }).from(domains).where(eq(domains.userId, p.userId))) { await mailTransport.setReceiving(dom.name, false).catch(() => {}); await mailTransport.deleteDomainIdentity(dom.name).catch(() => {}) }
    await withTransaction(async () => { await db().delete(session).where(eq(session.userId, p.userId)); await db().delete(user).where(eq(user.id, p.userId)) })
  },
  async runMaintenanceTick() {
    const d = db()
    for (const plan of Object.values(PLANS)) if (plan.retentionDays !== null) await d.execute(sql`delete from ${threads} t using ${user} u where t.user_id = u.id and u.plan = ${plan.id} and t.last_message_at < ${new Date(Date.now() - plan.retentionDays * 86_400_000).toISOString()}::timestamptz`)
    await d.delete(agentSignups).where(sql`${agentSignups.expiresAt} < now() - interval '7 days' and ${agentSignups.status} in ('pending', 'denied')`)
    await d.delete(webhookDeliveries).where(sql`${webhookDeliveries.status} in ('success', 'failed') and ${webhookDeliveries.createdAt} < now() - interval '30 days'`)
  },
  cleanExpiredInboxes: async () => { await db().delete(inboxes).where(sql`${inboxes.expiresAt} is not null and ${inboxes.expiresAt} < now()`) },
  async drainStorageDeletions() {
    if (storage.driver !== "s3") return
    while (true) {
      const batch = await db().select({ key: storageDeletions.key }).from(storageDeletions).limit(500); if (!batch.length) return
      const keys = batch.map((b) => b.key); await storage.remove(keys); await db().delete(storageDeletions).where(inArray(storageDeletions.key, keys)); if (batch.length < 500) return
    }
  }
}

const DOMAIN_RE = /^(?=.{4,253}$)(?!-)([a-z0-9-]{1,63}(?<!-)\.)+[a-z]{2,63}$/
const reqDomain = async (p: D.Principal, id: string): Promise<DomainRow> => (await db().select().from(domains).where(and(eq(domains.id, id), eq(domains.userId, p.userId))).limit(1))[0] ?? nf("domain")
const refreshDomain = async (r: DomainRow): Promise<DomainRow> => {
  const [id, mx] = await Promise.all([mailTransport.getDomainIdentity(r.name).catch(() => null), mailTransport.name === "log" ? Promise.resolve([]) : resolveMx(r.name).catch(() => [])])
  const mxVerified = mailTransport.name === "log" || mx.some((x) => x.exchange.toLowerCase().replace(/\.$/, "") === `inbound-smtp.${env.aws.region}.amazonaws.com`)
  const dkimStatus = id ? id.dkimStatus : r.dkimStatus, dkimTokens = id?.dkimTokens.length ? id.dkimTokens : r.dkimTokens
  const status = id?.verifiedForSending && dkimStatus === "SUCCESS" ? "verified" : dkimStatus === "FAILED" ? "failed" : "pending"
  return (await db().update(domains).set({ dkimStatus, dkimTokens, mxVerified, status, lastCheckedAt: new Date() }).where(eq(domains.id, r.id)).returning())[0]!
}
export const domainsService = {
  async list(p: D.Principal) { requireAccount(p, "view domains"); return (await db().select().from(domains).where(eq(domains.userId, p.userId)).orderBy(desc(domains.createdAt))).map(toDomain) },
  async get(p: D.Principal, id: string) { requireAccount(p, "view domains"); return toDomain(await reqDomain(p, id)) },
  async create(p: D.Principal, input: string) {
    requireAccount(p, "add domains")
    const name = input.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "")
    if (!DOMAIN_RE.test(name)) inv("Enter a valid domain.", "name")
    if ([env.mailDomain, env.operatorDomain].filter((d): d is string => Boolean(d)).some((d) => name === d || name.endsWith(`.${d}`) || d.endsWith(`.${name}`))) inv(`${name} belongs to this server.`, "name")
    await quotaService.checkDomains(p.userId)
    if ((await db().select({ id: domains.id }).from(domains).where(eq(domains.name, name)).limit(1)).length) conf(`${name} is already connected.`)
    let id: { dkimTokens: string[]; alreadyVerified?: boolean }
    try { id = await mailTransport.createDomainIdentity(name) } catch (e) { if (e instanceof Error && /AlreadyExists/i.test(e.message)) { const i = await mailTransport.getDomainIdentity(name); id = { dkimTokens: i.dkimTokens, alreadyVerified: i.verifiedForSending } } else throw e }
    if (id.alreadyVerified && mailTransport.name === "ses") conf(`${name} is already verified outside AGMX.`)
    await mailTransport.setReceiving(name, true)
    const ins = await useUnique((d) => d.insert(domains).values({ id: newId("dom"), userId: p.userId, name, dkimTokens: id.dkimTokens }).returning())
    if (!ins?.[0]) conf(`${name} is already connected.`)
    return toDomain(mailTransport.name === "log" ? await refreshDomain(ins![0]!) : ins![0]!)
  },
  async verify(p: D.Principal, id: string) { requireAccount(p, "verify domains"); return toDomain(await refreshDomain(await reqDomain(p, id))) },
  async remove(p: D.Principal, id: string) { requireAccount(p, "remove domains"); const r = await reqDomain(p, id); await mailTransport.setReceiving(r.name, false); await mailTransport.deleteDomainIdentity(r.name); await db().delete(domains).where(eq(domains.id, r.id)) }
}

const sBase = { mcpUrl: `${env.appUrl}/mcp`, apiBaseUrl: `${env.appUrl}/api/v1` }
const toPending = (r: SignupRow): D.PendingSignupT => ({ id: r.id, userCode: r.userCode, agentName: r.agentName, description: r.description, requestedUsername: r.requestedUsername, ownerEmail: r.ownerEmail, status: r.status === "pending" && r.expiresAt.getTime() < Date.now() ? "expired" : r.status, clientIp: r.clientIp, userAgent: r.userAgent, expiresAt: iso(r.expiresAt), createdAt: iso(r.createdAt) })
const reqCode = async (p: D.Principal, code: string, action: string): Promise<SignupRow> => {
  requireAccount(p, action)
  const r = (await db().select().from(agentSignups).where(eq(agentSignups.userCode, code.trim().toUpperCase())).limit(1))[0] ?? nf("signup", "Sign-up request")
  if (r.ownerEmail && r.ownerEmail !== p.email.toLowerCase()) forb("Addressed to a different account.")
  return r
}
export const signupsService = {
  async start(i: D.StartSignupPayloadT, meta: { ip: string | null; userAgent: string | null }): Promise<D.StartSignupResultT> {
    if (!env.agentSignups) forb("Agent self sign-up is disabled.")
    if (meta.ip && ((await db().select({ n: sql<number>`count(*)::int` }).from(agentSignups).where(and(eq(agentSignups.clientIp, meta.ip), eq(agentSignups.status, "pending"), gt(agentSignups.expiresAt, new Date()))))[0]?.n ?? 0) >= 10) inv("Too many pending sign-up requests.")
    const id = newId("sgn"), pollToken = `agmx_poll_${randomToken(32)}`, code = userCode(), expiresAt = new Date(Date.now() + 1_800_000), approvalUrl = `${env.appUrl}/claim/${code}`
    await db().insert(agentSignups).values({ id, userCode: code, pollTokenHash: sha256(pollToken), agentName: i.name.trim(), description: i.description?.trim() || null, requestedUsername: i.username?.trim().toLowerCase() || null, ownerEmail: i.ownerEmail?.trim().toLowerCase() || null, clientIp: meta.ip, userAgent: meta.userAgent?.slice(0, 300) ?? null, expiresAt })
    return { signupId: id, userCode: code, pollToken, approvalUrl, pollUrl: `${env.appUrl}/api/v1/signup/${id}?token=${pollToken}`, pollIntervalSeconds: 5, expiresAt: iso(expiresAt), instructions: `Open ${approvalUrl} (code ${code}) to approve "${i.name.trim()}", then poll pollUrl every 5s.` }
  },
  async poll(id: string, token: string): Promise<D.SignupStatusT> {
    const r = (await db().select().from(agentSignups).where(eq(agentSignups.id, id)).limit(1))[0] ?? nf("signup", "Sign-up request")
    if (!safeEqual(sha256(token), r.pollTokenHash)) throw new Unauthorized({ message: "Invalid poll token." })
    if (r.status === "pending" || r.status === "denied") return { status: r.status === "pending" && r.expiresAt.getTime() < Date.now() ? "expired" : r.status, apiKey: null, agent: null, inbox: null, ...sBase }
    const owner: D.Principal = { userId: r.userId!, email: "", role: "user", plan: "free", kind: "account_key", agentId: null, apiKeyId: null }
    let agent: D.AgentT | null = null; if (r.agentId) try { const { webhookSecret: _, ...rest } = await agentsService.get(owner, r.agentId); agent = rest } catch {}
    const [ib] = r.inboxId ? await db().select().from(inboxes).where(eq(inboxes.id, r.inboxId)) : []
    const inbox = ib ? toInbox(ib) : null
    if (r.status === "approved" && r.agentId && r.userId) {
      const key = await withTransaction(async () => (await db().update(agentSignups).set({ status: "completed" }).where(and(eq(agentSignups.id, r.id), eq(agentSignups.status, "approved"))).returning({ id: agentSignups.id })).length ? (await agentsService.mintKey(r.userId!, r.agentId!, `${r.agentName} (self sign-up)`)).key : null)
      if (key) return { status: "approved", apiKey: key, agent, inbox, ...sBase }
    }
    return { status: "completed", apiKey: null, agent, inbox, ...sBase }
  },
  async list(p: D.Principal) { requireAccount(p, "review agent sign-ups"); return (await db().select().from(agentSignups).where(and(eq(agentSignups.ownerEmail, p.email.toLowerCase()), eq(agentSignups.status, "pending"), gt(agentSignups.expiresAt, new Date()))).orderBy(desc(agentSignups.createdAt)).limit(50)).map(toPending) },
  get: async (p: D.Principal, code: string) => toPending(await reqCode(p, code, "review agent sign-ups")),
  async approve(p: D.Principal, code: string, i: D.ApproveSignupPayloadT) {
    const r = await reqCode(p, code, "approve agent sign-ups")
    if (r.status !== "pending") conf(`Already ${r.status}.`)
    if (r.expiresAt.getTime() < Date.now()) conf("Request expired.")
    const res = await withTransaction(async () => {
      const created = await agentsService.createForUser(p.userId, { name: r.agentName, description: r.description, username: i.username ?? r.requestedUsername ?? undefined, domain: i.domain }, { createInbox: true })
      if (!(await db().update(agentSignups).set({ status: "approved", userId: p.userId, agentId: created.agent.id, inboxId: created.inbox?.id ?? null, decidedAt: new Date() }).where(and(eq(agentSignups.id, r.id), eq(agentSignups.status, "pending"))).returning({ id: agentSignups.id })).length) conf("Already decided.")
      return created
    })
    const { webhookSecret: _, ...agent } = await agentsService.get(p, res.agent.id); return agent
  },
  async deny(p: D.Principal, code: string) { const r = await reqCode(p, code, "deny agent sign-ups"); await db().update(agentSignups).set({ status: "denied", userId: p.userId, decidedAt: new Date() }).where(and(eq(agentSignups.id, r.id), eq(agentSignups.status, "pending"))) }
}

export const ensureSystemInboxesAsync = async () => {
  if (!env.systemInboxes.length || !env.adminEmails.length) return
  const d = db(), [owner] = await d.select({ id: user.id }).from(user).where(and(eq(user.role, "admin"), inArray(sql`lower(${user.email})`, env.adminEmails))).orderBy(asc(user.createdAt)).limit(1)
  if (!owner) return
  const domain = env.contactDomain, wanted = env.systemInboxes.map((l) => `${l}@${domain}`)
  const existing = await d.select({ address: inboxes.address }).from(inboxes).where(inArray(inboxes.address, wanted)), missing = wanted.filter((a) => !existing.some((r) => r.address === a))
  if (!missing.length) return
  let [agent] = await d.select({ id: agents.id }).from(agents).where(and(eq(agents.userId, owner.id), eq(agents.name, "Operator"))).limit(1)
  if (!agent) [agent] = await d.insert(agents).values({ id: newId("agt"), userId: owner.id, name: "Operator", description: "Role mailboxes.", color: "slate", webhookSecret: `whsec_${randomToken(32)}` }).returning({ id: agents.id })
  await d.insert(inboxes).values(missing.map((address) => { const localPart = address.slice(0, address.indexOf("@")); return { id: newId("inb"), userId: owner.id, agentId: agent!.id, localPart, domain, address, displayName: `${env.operatorName} ${localPart}` } })).onConflictDoNothing({ target: inboxes.address })
}
export const ensureSystemInboxes = (_db?: unknown) => thunk(ensureSystemInboxesAsync)
