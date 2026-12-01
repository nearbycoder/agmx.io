import { AsyncLocalStorage } from "node:async_hooks"
import { createHash, randomBytes, timingSafeEqual } from "node:crypto"
import { drizzle } from "drizzle-orm/postgres-js"
import postgres from "postgres"
import type * as D from "~/shared/api/domain"
import { Conflict, Forbidden, InvalidRequest, NotFound } from "~/shared/api/errors"
import * as schema from "../db/schema"
import { env } from "../env"

type Sql = ReturnType<typeof postgres>
const g = globalThis as unknown as { __agmxSql?: Sql; __agmxEventsByUser?: Map<string, Set<(e: MailEvent) => void>> }
/**
 * Nitro workers and TanStack requests share this pool. Drizzle configures its date parsers and
 * JSON serializers, so raw queries read timestamps as strings and pass JSON parameters as text.
 */
export const sqlClient = g.__agmxSql ??= postgres(env.databaseUrl, { max: Number(process.env.DATABASE_POOL_SIZE ?? 10), onnotice: () => {} })
export const closeDatabase = async () => {
  await sqlClient.end()
  if (g.__agmxSql === sqlClient) delete g.__agmxSql
}

export const db = drizzle(sqlClient, { schema, casing: "snake_case" })
type Database = typeof db
type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0]
type DbOrTx = Database | Transaction

const txStore = new AsyncLocalStorage<DbOrTx>()
export const currentDb = (): DbOrTx => txStore.getStore() ?? db
export const isUniqueViolation = (cause: unknown): boolean => {
  for (let i = 0, c: unknown = cause; i < 4 && c && typeof c === "object"; i++, c = "cause" in c ? (c as { cause: unknown }).cause : undefined)
    if ("code" in c && (c as { code: unknown }).code === "23505") return true
  return false
}
export const useUnique = async <A>(f: (d: DbOrTx) => Promise<A>): Promise<A | null> => {
  const tx = txStore.getStore()
  try { return await (tx && tx !== db ? (tx as Transaction).transaction((sp) => f(sp)) : f(db)) }
  catch (e) { if (isUniqueViolation(e)) return null; throw e }
}
export const withTransaction = async <A>(f: () => Promise<A>): Promise<A> => txStore.getStore() ? f() : db.transaction((tx) => txStore.run(tx, f))

export interface MailEvent { readonly type: "message.received" | "message.sent" | "message.updated" | "message.deleted" | "message.status"; readonly userId: string; readonly inboxId: string; readonly messageId: string; readonly threadId: string }
const listeners = (g.__agmxEventsByUser ??= new Map())
/** In-process mail events, delivered only to the listeners of the account they belong to. */
export const events = {
  publish(e: MailEvent) { for (const fn of listeners.get(e.userId) ?? []) try { fn(e) } catch {} },
  subscribe(userId: string, fn: (e: MailEvent) => void) {
    let set = listeners.get(userId)
    if (!set) listeners.set(userId, (set = new Set()))
    set.add(fn)
    return () => { set.delete(fn); if (!set.size && listeners.get(userId) === set) listeners.delete(userId) }
  }
}

export const inv = (message: string, field?: string): never => { throw new InvalidRequest({ message, field }) }
export const nf = (resource: string, label?: string): never => { throw new NotFound({ message: `${label ?? resource[0]!.toUpperCase() + resource.slice(1)} not found.`, resource }) }
export const conf = (message: string): never => { throw new Conflict({ message }) }
export const forb = (message: string): never => { throw new Forbidden({ message }) }
export const requireAccount = (p: D.Principal, action: string) => { if (p.kind === "agent_key") forb(`Agent-scoped keys cannot ${action}. Use an account key or the dashboard.`) }
export const requireAdmin = (p: D.Principal) => { if (p.role !== "admin" || p.kind === "agent_key") forb("Operator access required.") }
export const canAccessAgent = (p: D.Principal, agentId: string) => p.agentId === null || p.agentId === agentId

const randChars = (len: number, abc: string) => { const b = randomBytes(len); let s = ""; for (let i = 0; i < len; i++) s += abc[b[i]! % abc.length]; return s }
export const newId = (prefix: string) => { let t = Date.now(), tp = ""; for (let i = 0; i < 10; i++) { tp = "0123456789abcdefghjkmnpqrstvwxyz"[t % 32] + tp; t = Math.floor(t / 32) }; return `${prefix}_${tp}${randChars(16, "0123456789abcdefghjkmnpqrstvwxyz")}` }
export const randomToken = (len = 32) => randChars(len, "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz")
export const sha256 = (v: string) => createHash("sha256").update(v).digest("hex")
export const safeEqual = (a: string, b: string) => { const ab = Buffer.from(a), bb = Buffer.from(b); return ab.length === bb.length && timingSafeEqual(ab, bb) }
export const userCode = () => { const s = randChars(8, "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"); return `${s.slice(0, 4)}-${s.slice(4)}` }

export const iso = (d: Date | string) => (d instanceof Date ? d : new Date(d)).toISOString()
export const isoN = (d: Date | string | null | undefined) => (d ? iso(d) : null)
export type AttachmentMetaRow = Omit<schema.AttachmentRow, "content" | "storageKey" | "userId" | "createdAt">

export const toInbox = (r: any): D.InboxT => ({
  id: r.id, agentId: r.agentId ?? r.agent_id, address: r.address, localPart: r.localPart ?? r.local_part, domain: r.domain,
  displayName: r.displayName !== undefined ? r.displayName : r.display_name, status: r.status,
  unreadCount: r.unreadCount ?? r.unread_count ?? 0, messageCount: r.messageCount ?? r.message_count ?? 0,
  temporary: (r.expiresAt ?? r.expires_at ?? null) !== null, expiresAt: isoN(r.expiresAt ?? r.expires_at),
  maxMessages: r.maxMessages !== undefined ? r.maxMessages : r.max_messages, lastMessageAt: isoN(r.lastMessageAt ?? r.last_message_at), createdAt: iso(r.createdAt ?? r.created_at)
})
export const toAgent = (r: any, inboxes?: ReadonlyArray<D.InboxT>): D.AgentT => {
  const pa = r.sendingPausedAt ?? r.sending_paused_at
  return {
    id: r.id, name: r.name, description: r.description, color: r.color, status: r.status, webhookUrl: r.webhookUrl !== undefined ? r.webhookUrl : r.webhook_url,
    sendPolicy: r.sendPolicy ?? r.send_policy, approveAttachments: r.approveAttachments ?? r.approve_attachments,
    sendingPaused: pa ? { at: iso(pa), reason: r.sendingPausedReason ?? r.sending_paused_reason ?? null } : null,
    inboxes: inboxes ? [...inboxes] : (Array.isArray(r.inboxes_json) ? r.inboxes_json : []).map(toInbox), createdAt: iso(r.createdAt ?? r.created_at), updatedAt: iso(r.updatedAt ?? r.updated_at)
  }
}
export const toAttachment = (r: any, msgId?: string): D.AttachmentMetaT => ({
  id: r.id, filename: r.filename, contentType: r.contentType ?? r.content_type, size: r.size, inline: r.inline,
  contentId: r.contentId ?? r.content_id ?? null, downloadUrl: `${env.appUrl}/api/v1/messages/${msgId ?? r.messageId ?? r.message_id}/attachments/${r.id}`, extractedText: r.extractedText ?? r.extracted_text ?? null
})
export const toMessageSummary = (r: any, attCount?: number): D.MessageSummaryT => {
  const e = r.extracted
  return {
    id: r.id, inboxId: r.inboxId ?? r.inbox_id, threadId: r.threadId ?? r.thread_id, direction: r.direction, status: r.status,
    from: { name: r.fromName !== undefined ? r.fromName : r.from_name, address: r.fromAddress ?? r.from_address },
    to: r.to ?? [], cc: r.cc ?? [], subject: r.subject, snippet: r.snippet,
    extracted: { codes: e?.codes ?? [], links: e?.links ?? [], events: e?.events ?? [], receipt: e?.receipt ?? null, tracking: e?.tracking ?? [] },
    security: r.security ?? null, sendAt: isoN(r.sendAt ?? r.send_at), heldReason: r.heldReason ?? r.held_reason ?? null, labels: r.labels ?? [],
    isRead: r.isRead ?? r.is_read, isStarred: r.isStarred ?? r.is_starred, isArchived: r.isArchived ?? r.is_archived, isSpam: r.isSpam ?? r.is_spam,
    attachmentCount: attCount ?? r.attachmentCount ?? r.attachment_count ?? 0, createdAt: iso(r.createdAt ?? r.created_at)
  }
}
export const toMessage = (r: any, atts?: ReadonlyArray<any>): D.MessageT => {
  const list = (atts ?? r.atts ?? []).map((a: any) => toAttachment(a, r.id))
  return {
    ...toMessageSummary(r, list.length), bcc: r.bcc ?? [], replyTo: r.replyTo ?? r.reply_to ?? [], text: r.text ?? null, html: r.html ?? null,
    safeText: r.safeText ?? r.safe_text ?? null, headers: r.headers ?? {}, rfcMessageId: r.rfcMessageId ?? r.rfc_message_id ?? null,
    inReplyTo: r.inReplyTo ?? r.in_reply_to ?? null, verdicts: r.verdicts ?? {}, error: r.error ?? null, sizeBytes: r.sizeBytes ?? r.size_bytes ?? 0, attachments: list
  }
}
export const toThread = (r: any): D.ThreadT => ({
  id: r.id, inboxId: r.inboxId ?? r.inbox_id, subject: r.subject, snippet: r.snippet, participants: r.participants ?? [],
  messageCount: r.messageCount ?? r.message_count, unreadCount: r.unreadCount ?? r.unread_count, lastMessageAt: iso(r.lastMessageAt ?? r.last_message_at), createdAt: iso(r.createdAt ?? r.created_at)
})
export const toDomain = (r: schema.DomainRow): D.DomainT => {
  const dkim = r.dkimStatus === "SUCCESS" ? "verified" : r.dkimStatus === "PENDING" ? "pending" : "unknown"
  return {
    id: r.id, name: r.name, status: r.status, dkimStatus: r.dkimStatus, mxVerified: r.mxVerified, lastCheckedAt: isoN(r.lastCheckedAt), createdAt: iso(r.createdAt),
    records: [
      { type: "MX", name: r.name, value: `inbound-smtp.${env.aws.region}.amazonaws.com`, priority: 10, purpose: "Receive mail at this domain", status: r.mxVerified ? "verified" : "pending" },
      ...r.dkimTokens.map((t): D.DnsRecordT => ({ type: "CNAME", name: `${t}._domainkey.${r.name}`, value: `${t}.dkim.amazonses.com`, purpose: "DKIM signature (sending authentication)", status: dkim })),
      { type: "TXT", name: `_dmarc.${r.name}`, value: `v=DMARC1; p=none; rua=mailto:dmarc@${r.name}`, purpose: "DMARC policy (recommended)", status: "unknown" }
    ]
  }
}
export const toWebhookDelivery = (r: schema.WebhookDeliveryRow): D.WebhookDeliveryT => ({
  id: r.id, event: r.event, url: r.url, status: r.status, attempts: r.attempts, responseStatus: r.responseStatus, lastError: r.lastError, createdAt: iso(r.createdAt), deliveredAt: isoN(r.deliveredAt)
})
