import { and, eq, gte, inArray, isNotNull, sql } from "drizzle-orm"
import { agents, inboxes, messages, user } from "../db/schema"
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
  async stats(agentId: string): Promise<ReputationStats> {
    const d = currentDb(), [a] = await d.select({ since: agents.reputationSince }).from(agents).where(eq(agents.id, agentId))
    const win = new Date(Date.now() - REPUTATION.windowDays * 86_400_000), since = a?.since && a.since > win ? a.since : win
    const [r] = await d.select({
      sent: sql<number>`count(*)::int`,
      bounced: sql<number>`count(*) filter (where ${messages.status} = 'bounced' and ${messages.error} like 'Permanent/%')::int`,
      complained: sql<number>`count(*) filter (where ${messages.status} = 'complained')::int`
    }).from(messages).innerJoin(inboxes, eq(inboxes.id, messages.inboxId)).where(and(
      eq(inboxes.agentId, agentId), eq(messages.direction, "outbound"), isNotNull(messages.providerMessageId),
      inArray(messages.status, ["sent", "delivered", "bounced", "complained"]), gte(messages.createdAt, since)
    ))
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
    const [a] = await currentDb().select({ pausedAt: agents.sendingPausedAt }).from(agents).where(eq(agents.id, agentId))
    if (!a || a.pausedAt) return { paused: Boolean(a?.pausedAt) }
    const reason = pauseReason(await reputationService.stats(agentId))
    if (!reason) return { paused: false }
    await reputationService.pause(agentId, reason, "system"); return { paused: true }
  },
  async resume(agentId: string) {
    const [r] = await currentDb().update(agents).set({ sendingPausedAt: null, sendingPausedReason: null, reputationSince: new Date(), updatedAt: new Date() }).where(and(eq(agents.id, agentId), sql`${agents.sendingPausedAt} is not null`)).returning({ webhookUrl: agents.webhookUrl, userId: agents.userId })
    if (r) await webhooksService.enqueue(agentId, "agent.sending_resumed", { agentId }, undefined, { url: r.webhookUrl, userId: r.userId })
  }
}
