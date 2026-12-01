import { eq, sql } from "drizzle-orm"
import { QuotaExceeded, type QuotaLimit } from "~/shared/api/errors"
import { getPlan, type Plan } from "~/shared/plans"
import { agents, domains, inboxes, usageDaily, user } from "../db/schema"
import { currentDb, sqlClient } from "./Db"

export const utcDay = (d = new Date()) => d.toISOString().slice(0, 10)
export const utcMonthStart = (d = new Date()) => `${d.toISOString().slice(0, 7)}-01`

const over = (limit: QuotaLimit, max: number, used: number, message: string) => new QuotaExceeded({ limit, max, used, message })
const checkCount = async (userId: string, countExpr: ReturnType<typeof sql<number>>, limit: QuotaLimit, pick: (p: Plan) => number | null, msg: (p: Plan, max: number) => string) => {
  const [r] = await currentDb().select({ plan: user.plan, n: countExpr }).from(user).where(eq(user.id, userId)).limit(1)
  const p = getPlan(r?.plan), max = pick(p), used = r?.n ?? 0
  if (max !== null && used >= max) throw over(limit, max, used, msg(p, max))
}
const messageSizeError = (bytes: number, plan: string | null | undefined) => {
  const p = getPlan(plan), max = p.maxMessageMb * 1048576
  return bytes > max ? over("message_size", max, bytes, `Messages on the ${p.name} plan can be at most ${p.maxMessageMb} MB.`) : null
}

export const quotaService = {
  checkAgents: (uid: string) => checkCount(uid, sql<number>`(select count(*)::int from ${agents} where ${agents.userId} = ${uid})`, "agents", (p) => p.maxAgents, (p, m) => `The ${p.name} plan allows ${m} agents. Upgrade to add more.`),
  checkInboxes: (uid: string, aid: string) => checkCount(uid, sql<number>`(select count(*)::int from ${inboxes} where ${inboxes.agentId} = ${aid} and ${inboxes.expiresAt} is null)`, "inboxes_per_agent", (p) => p.inboxesPerAgent, (p, m) => `The ${p.name} plan allows ${m} inbox${m === 1 ? "" : "es"} per agent.`),
  checkDomains: (uid: string) => checkCount(uid, sql<number>`(select count(*)::int from ${domains} where ${domains.userId} = ${uid})`, "custom_domains", (p) => p.customDomains, (p, m) => m === 0 ? `Custom domains are not included in the ${p.name} plan.` : `The ${p.name} plan allows ${m} custom domains.`),
  messageSizeError,
  async checkMessageSize(uid: string, bytes: number) {
    const e = messageSizeError(bytes, (await currentDb().select({ plan: user.plan }).from(user).where(eq(user.id, uid)).limit(1))[0]?.plan)
    if (e) throw e
  },
  async sendLimitError(userId: string, plan: string, day: string, recipients: number) {
    // A concurrent reservation may have filled the quota while this request waited for the daily row.
    // Read committed usage after the rejection so the API reports the limit that was reached.
    const [usage] = await sqlClient<Array<{ today: number; month: number }>>`
      select coalesce(sum(sent) filter (where day = ${day}::date), 0)::int as today, coalesce(sum(sent), 0)::int as month
      from usage_daily where user_id = ${userId} and day between ${day.slice(0, 7) + "-01"}::date and ${day}::date`
    const p = getPlan(plan)
    if (p.dailySends !== null && (usage.today + recipients > p.dailySends || p.monthlySends === null))
      return over("daily_sends", p.dailySends, usage.today, `Daily send limit reached (${p.dailySends.toLocaleString()} on ${p.name}). Resets at 00:00 UTC.`)
    return over("monthly_sends", p.monthlySends!, usage.month, `Monthly send limit reached (${p.monthlySends!.toLocaleString()} on ${p.name}).`)
  },
  admitInbound(bytes: number, plan: string, receivedThisMonth: number): { ok: true } | { ok: false; reason: string } {
    const p = getPlan(plan)
    if (bytes > p.maxInboundMb * 1048576) return { ok: false, reason: `message exceeds ${p.maxInboundMb} MB (${p.name})` }
    if (p.monthlyReceives !== null && receivedThisMonth >= p.monthlyReceives) return { ok: false, reason: `monthly receive limit reached (${p.monthlyReceives.toLocaleString()} on ${p.name})` }
    return { ok: true }
  },
  /** Adds to today's count of received or dropped mail. Await it, or put it in a batch with what it counts. */
  count: (userId: string, col: "received" | "dropped", n = 1) =>
    currentDb().insert(usageDaily).values({ userId, day: utcDay(), [col]: n }).onConflictDoUpdate({
      target: [usageDaily.userId, usageDaily.day],
      set: col === "received" ? { received: sql`${usageDaily.received} + ${n}` } : { dropped: sql`${usageDaily.dropped} + ${n}` }
    })
}
