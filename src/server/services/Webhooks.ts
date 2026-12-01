import { createHmac } from "node:crypto"
import { lookup } from "node:dns/promises"
import { isIP } from "node:net"
import { and, desc, eq, inArray, lte, sql } from "drizzle-orm"
import type * as D from "~/shared/api/domain"
import { agents, webhookDeliveries, type WebhookDeliveryRow } from "../db/schema"
import { env } from "../env"
import { agentsService } from "./Agents"
import { currentDb, inv, newId, toWebhookDelivery, withTransaction } from "./Db"

export type WebhookEvent = "message.received" | "message.sent" | "message.bounced" | "message.complained" | "message.delivered" | "message.held" | "message.approved" | "message.rejected" | "agent.sending_paused" | "agent.sending_resumed" | "webhook.test"
export const isPrivateAddress = (addr: string) => {
  const ip = addr.replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/i, "")
  return /^(10\.|127\.|0\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|22[4-9]\.|2[3-5]\d\.)/.test(ip) || /^(::1?$|f[cd][0-9a-f]{2}:|fe[89ab][0-9a-f]:|ff[0-9a-f]{2}:|::ffff:)/i.test(ip)
}
export const signPayload = (secret: string, body: string, ts = Math.floor(Date.now() / 1000)) => `t=${ts},v1=${createHmac("sha256", secret).update(`${ts}.${body}`).digest("hex")}`

const attempt = async (del: WebhookDeliveryRow) => {
  const d = currentDb(), [agent] = await d.select({ secret: agents.webhookSecret }).from(agents).where(eq(agents.id, del.agentId)).limit(1)
  if (!agent) return
  const body = JSON.stringify(del.payload), attempts = del.attempts + 1
  let res: { status: number; ok: boolean; text: string } | null = null, err = ""
  try {
    if (env.isProduction) {
      const host = new URL(del.url).hostname.replace(/^\[|\]$/g, ""), addrs = isIP(host) ? [host] : (await lookup(host, { all: true })).map((a) => a.address)
      if (!addrs.length || addrs.some(isPrivateAddress)) throw new Error("Webhook URL resolves to a private or reserved address")
    }
    const r = await fetch(del.url, { redirect: "manual", method: "POST", body, signal: AbortSignal.timeout(10_000), headers: { "content-type": "application/json", "user-agent": "AGMX-Webhooks/1.0", "x-agmx-event": del.event, "x-agmx-delivery": del.id, "x-agmx-signature": signPayload(agent.secret, body) } })
    res = { status: r.status, ok: r.ok, text: (await r.text().catch(() => "")).slice(0, 500) }
  } catch (e) { err = e instanceof Error && e.name === "TimeoutError" ? "Timed out after 10s" : e instanceof Error ? e.message : String(e) }
  const now = new Date()
  if (res?.ok) { await d.update(webhookDeliveries).set({ status: "success", attempts, responseStatus: res.status, lastError: null, deliveredAt: now }).where(eq(webhookDeliveries.id, del.id)); return }
  await d.update(webhookDeliveries).set({ status: attempts >= 8 || del.event === "webhook.test" ? "failed" : "pending", attempts, responseStatus: res?.status ?? null, lastError: (res ? `HTTP ${res.status}: ${res.text}` : err).slice(0, 500), nextAttemptAt: new Date(now.getTime() + Math.min(30 * 2 ** (attempts - 1), 21_600) * 1000) }).where(eq(webhookDeliveries.id, del.id))
}

/** A delivery to queue. Insert it alongside the change it reports so both commit, or neither does. */
export const webhookRow = (agentId: string, userId: string, event: WebhookEvent, url: string, data: unknown) => {
  const id = newId("evt")
  return { id, userId, agentId, event, url, payload: { id, type: event, createdAt: new Date().toISOString(), agentId, data } }
}

export const webhooksService = {
  async enqueue(agentId: string, event: WebhookEvent, data: unknown, urlOverride?: string, known?: { url: string | null; userId: string }) {
    if (known && !urlOverride && !known.url) return
    const row = known ?? (await currentDb().select({ url: agents.webhookUrl, userId: agents.userId }).from(agents).where(eq(agents.id, agentId)).limit(1))[0]
    const url = urlOverride ?? row?.url; if (!row || !url) return
    await currentDb().insert(webhookDeliveries).values(webhookRow(agentId, row.userId, event, url, data))
  },
  async test(p: D.Principal, agentId: string): Promise<D.WebhookDeliveryT> {
    const a = await agentsService.requireAgent(p, agentId); if (!a.webhookUrl) inv("Set a webhook URL on this agent first.", "webhookUrl")
    const [row] = await currentDb().insert(webhookDeliveries).values(webhookRow(agentId, a.userId, "webhook.test", a.webhookUrl!, { message: "Hello from AGMX!" })).returning()
    await attempt(row!)
    return toWebhookDelivery((await currentDb().select().from(webhookDeliveries).where(eq(webhookDeliveries.id, row!.id)))[0]!)
  },
  async list(p: D.Principal, agentId: string) { await agentsService.requireAgent(p, agentId); return (await currentDb().select().from(webhookDeliveries).where(eq(webhookDeliveries.agentId, agentId)).orderBy(desc(webhookDeliveries.createdAt)).limit(50)).map(toWebhookDelivery) },
  async processDue() {
    const claimed = await withTransaction(async () => {
      const d = currentDb(), due = await d.select({ id: webhookDeliveries.id }).from(webhookDeliveries).where(and(eq(webhookDeliveries.status, "pending"), lte(webhookDeliveries.nextAttemptAt, new Date()))).orderBy(webhookDeliveries.nextAttemptAt).limit(25).for("update", { skipLocked: true })
      return due.length ? d.update(webhookDeliveries).set({ nextAttemptAt: sql`now() + interval '2 minutes'` }).where(inArray(webhookDeliveries.id, due.map((r) => r.id))).returning() : []
    })
    for (let i = 0; i < claimed.length; i += 8) await Promise.allSettled(claimed.slice(i, i + 8).map(attempt))
    return claimed.length
  }
}
