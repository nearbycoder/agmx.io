import { and, eq, sql } from "drizzle-orm"
import { agents, user, type AgentRow } from "../db/schema"
import { env } from "../env"
import { buttonEmail, sendSystemEmail } from "../system-mail"
import { currentDb } from "./Db"
import { webhooksService } from "./Webhooks"

export const REPUTATION = { windowDays: 30, minBounces: 5, bounceRate: 0.05, minComplaints: 2, complaintRate: 0.001 } as const
export interface ReputationStats { since: Date; sent: number; bounced: number; complained: number; bounceRate: number; complaintRate: number }

export const pauseReason = (s: Pick<ReputationStats, "sent" | "bounced" | "complained">): string | null => {
  if (!s.sent) return null
  const pct = (n: number) => `${(n * 100).toFixed(n < 0.01 ? 2 : 1)}%`
  if (s.complained >= REPUTATION.minComplaints && s.complained / s.sent >= REPUTATION.complaintRate)
    return `${s.complained} spam complaints in ${s.sent} sends (${pct(s.complained / s.sent)}). Recipients are marking this agent's mail as spam.`
  if (s.bounced >= REPUTATION.minBounces && s.bounced / s.sent >= REPUTATION.bounceRate)
    return `${s.bounced} hard bounces in ${s.sent} sends (${pct(s.bounced / s.sent)}). This agent is mailing addresses that don't exist.`
  return null
}

export const reputationService = {
  async stats(agent: Pick<AgentRow, "id" | "reputationSince">): Promise<ReputationStats> {
    const win = new Date(Date.now() - REPUTATION.windowDays * 86_400_000), since = agent.reputationSince && agent.reputationSince > win ? agent.reputationSince : win
    // The index covers delivery counts. Only bounced messages need their error text checked.
    const inWindow = sql`m.inbox_id = i.id and m.direction = 'outbound'
      and m.provider_message_id is not null and m.created_at >= ${since.toISOString()}::timestamptz`
    const [r] = await currentDb().execute<{ sent: number; bounced: number; complained: number }>(sql`
      select sum(deliveries.sent)::int as sent, sum(hard.bounced)::int as bounced,
             sum(deliveries.complained)::int as complained
      from inboxes i
      cross join lateral (
        select count(*) as sent, count(*) filter (where m.status = 'complained') as complained
        from messages m where ${inWindow} and m.status in ('sent', 'delivered', 'bounced', 'complained')
      ) deliveries
      cross join lateral (
        select count(*) as bounced from messages m
        where ${inWindow} and m.status = 'bounced' and m.error like 'Permanent/%'
      ) hard
      where i.agent_id = ${agent.id}
    `)
    const sent = r?.sent ?? 0, bounced = r?.bounced ?? 0, complained = r?.complained ?? 0
    return { since, sent, bounced, complained, bounceRate: sent ? bounced / sent : 0, complaintRate: sent ? complained / sent : 0 }
  },

  async pause(agentId: string, reason: string, by: "system" | "human") {
    const d = currentDb(), [r] = await d.update(agents).set({ sendingPausedAt: new Date(), sendingPausedReason: reason.slice(0, 500), updatedAt: new Date() }).where(and(eq(agents.id, agentId), sql`${agents.sendingPausedAt} is null`)).returning({ name: agents.name, webhookUrl: agents.webhookUrl, userId: agents.userId })
    if (!r) return
    await webhooksService.enqueue(agentId, "agent.sending_paused", { agentId, reason, by }, undefined, { url: r.webhookUrl, userId: r.userId })
    if (by === "system") {
      const [o] = await d.select({ email: user.email }).from(user).where(eq(user.id, r.userId)).limit(1)
      if (o) await sendSystemEmail({ to: o.email, subject: `Sending paused for ${r.name}`, ...buttonEmail({ heading: `We paused sending for ${r.name}`, body: `${reason} Outgoing mail is paused until you resume it on the agent page.`, cta: "Review agent", url: `${env.appUrl}/app/agents/${agentId}`, footer: "Sent because you own this agent on AGMX." }) }).catch(() => {})
    }
  },
  async evaluate(agentId: string) {
    const [a] = await currentDb().select({ id: agents.id, pausedAt: agents.sendingPausedAt, reputationSince: agents.reputationSince }).from(agents).where(eq(agents.id, agentId))
    if (!a || a.pausedAt) return { paused: Boolean(a?.pausedAt) }
    const reason = pauseReason(await reputationService.stats(a))
    if (!reason) return { paused: false }
    await reputationService.pause(agentId, reason, "system"); return { paused: true }
  },
  async resume(agentId: string) {
    const [r] = await currentDb().update(agents).set({ sendingPausedAt: null, sendingPausedReason: null, reputationSince: new Date(), updatedAt: new Date() }).where(and(eq(agents.id, agentId), sql`${agents.sendingPausedAt} is not null`)).returning({ webhookUrl: agents.webhookUrl, userId: agents.userId })
    if (r) await webhooksService.enqueue(agentId, "agent.sending_resumed", { agentId }, undefined, { url: r.webhookUrl, userId: r.userId })
  }
}
