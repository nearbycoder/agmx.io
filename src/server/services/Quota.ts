import { and, eq, sql } from "drizzle-orm"
import { QuotaExceeded, type QuotaLimit } from "~/shared/api/errors"
import { getPlan, type Plan } from "~/shared/plans"
import { agents, domains, inboxes, usageDaily, user } from "../db/schema"
import { currentDb, serviceTag, thunk } from "./Db"

export const utcDay = (d = new Date()) => d.toISOString().slice(0, 10)
export const utcMonthStart = (d = new Date()) => `${d.toISOString().slice(0, 7)}-01`

const over = (limit: QuotaLimit, max: number, used: number, message: string): never => { throw new QuotaExceeded({ limit, max, used, message }) }
const bumpUsage = (userId: string, col: "received" | "dropped", n: number) =>
  currentDb().insert(usageDaily).values({ userId, day: utcDay(), [col]: n }).onConflictDoUpdate({
    target: [usageDaily.userId, usageDaily.day],
    set: col === "received" ? { received: sql`${usageDaily.received} + ${n}` } : { dropped: sql`${usageDaily.dropped} + ${n}` }
  })
const checkCount = async (userId: string, countExpr: ReturnType<typeof sql<number>>, limit: QuotaLimit, pick: (p: Plan) => number | null, msg: (p: Plan, max: number) => string) => {
  const [r] = await currentDb().select({ plan: user.plan, n: countExpr }).from(user).where(eq(user.id, userId)).limit(1)
  const p = getPlan(r?.plan), max = pick(p), used = r?.n ?? 0
  if (max !== null && used >= max) over(limit, max, used, msg(p, max))
}

export const quotaService = {
  checkAgents: (uid: string) => checkCount(uid, sql<number>`(select count(*)::int from ${agents} where ${agents.userId} = ${uid})`, "agents", (p) => p.maxAgents, (p, m) => `The ${p.name} plan allows ${m} agents. Upgrade to add more.`),
  checkInboxes: (uid: string, aid: string) => checkCount(uid, sql<number>`(select count(*)::int from ${inboxes} where ${inboxes.agentId} = ${aid} and ${inboxes.expiresAt} is null)`, "inboxes_per_agent", (p) => p.inboxesPerAgent, (p, m) => `The ${p.name} plan allows ${m} inbox${m === 1 ? "" : "es"} per agent.`),
  checkDomains: (uid: string) => checkCount(uid, sql<number>`(select count(*)::int from ${domains} where ${domains.userId} = ${uid})`, "custom_domains", (p) => p.customDomains, (p, m) => m === 0 ? `Custom domains are not included in the ${p.name} plan.` : `The ${p.name} plan allows ${m} custom domains.`),
  async checkMessageSize(uid: string, bytes: number, knownPlan?: string) {
    const p = getPlan(knownPlan ?? (await currentDb().select({ plan: user.plan }).from(user).where(eq(user.id, uid)).limit(1))[0]?.plan), max = p.maxMessageMb * 1048576
    if (bytes > max) over("message_size", max, bytes, `Messages on the ${p.name} plan can be at most ${p.maxMessageMb} MB.`)
  },
  async reserveSends(userId: string, recipients: number) {
    const d = currentDb(), day = utcDay(), month = utcMonthStart()
    const [r] = await d.select({
      plan: user.plan,
      sentToday: sql<number>`coalesce((select sum(case when day = ${day} then sent else 0 end)::int from ${usageDaily} where user_id = ${userId} and day >= ${month}), 0)`,
      sentThisMonth: sql<number>`coalesce((select sum(sent)::int from ${usageDaily} where user_id = ${userId} and day >= ${month}), 0)`,
      _lock: sql<unknown>`pg_advisory_xact_lock(hashtext(${`sends:${userId}`}))`
    }).from(user).where(eq(user.id, userId)).limit(1)
    const p = getPlan(r?.plan), today = r?.sentToday ?? 0, mo = r?.sentThisMonth ?? 0
    if (p.dailySends !== null && today + recipients > p.dailySends) over("daily_sends", p.dailySends, today, `Daily send limit reached (${p.dailySends.toLocaleString()} on ${p.name}). Resets at 00:00 UTC.`)
    if (p.monthlySends !== null && mo + recipients > p.monthlySends) over("monthly_sends", p.monthlySends, mo, `Monthly send limit reached (${p.monthlySends.toLocaleString()} on ${p.name}).`)
    await d.insert(usageDaily).values({ userId, day, sent: recipients }).onConflictDoUpdate({ target: [usageDaily.userId, usageDaily.day], set: { sent: sql`${usageDaily.sent} + ${recipients}` } })
  },
  refundSends: async (uid: string, n: number) => { await currentDb().update(usageDaily).set({ sent: sql`greatest(${usageDaily.sent} - ${n}, 0)` }).where(and(eq(usageDaily.userId, uid), eq(usageDaily.day, utcDay()))) },
  async admitInbound(uid: string, bytes: number, known?: { plan: string; receivedThisMonth: number }): Promise<{ ok: true } | { ok: false; reason: string }> {
    const k = known ?? await currentDb().select({ plan: user.plan, receivedThisMonth: sql<number>`coalesce((select sum(received)::int from ${usageDaily} where user_id = ${uid} and day >= ${utcMonthStart()}), 0)` }).from(user).where(eq(user.id, uid)).limit(1).then((r) => r[0])
    const p = getPlan(k?.plan)
    if (bytes > p.maxInboundMb * 1048576) return { ok: false, reason: `message exceeds ${p.maxInboundMb} MB (${p.name})` }
    if (p.monthlyReceives !== null && (k?.receivedThisMonth ?? 0) >= p.monthlyReceives) return { ok: false, reason: `monthly receive limit reached (${p.monthlyReceives.toLocaleString()} on ${p.name})` }
    return { ok: true }
  },
  recordDropped: (uid: string, n: number) => bumpUsage(uid, "dropped", n).then(() => {}),
  recordReceived: (uid: string, n: number) => bumpUsage(uid, "received", n).then(() => {})
}

export const Quota = serviceTag("agmx/services/Quota", { admitInbound: (uid: string, bytes: number) => thunk(() => quotaService.admitInbound(uid, bytes)) })
