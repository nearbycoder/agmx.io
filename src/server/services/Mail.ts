import { and, asc, count, eq, inArray, lte, sql } from "drizzle-orm"
import type * as D from "~/shared/api/domain"
import { Conflict, Forbidden, InvalidRequest, NotFound, QuotaExceeded } from "~/shared/api/errors"
import { formatAddress, parseAddressList, subjectKey, type ParsedAddress } from "~/shared/address"
import { getPlan } from "~/shared/plans"
import { agents, attachments, inboxes, messages, threads, webhookDeliveries, type Address, type AgentRow, type InboxRuleRow, type MessageRow, type Verdicts } from "../db/schema"
import { env } from "../env"
import { composeMime, escapeHtml, htmlToText, makeSnippet, parseMime, quoteText, type ParsedEmail } from "../mail/compose"
import { attachmentText, extract, isCalendar } from "../mail/extract"
import { analyzeSecurity, senderAuthentication, withholdSensitive, withSenderAuth } from "../mail/security"
import { mailTransport } from "../system-mail"
import { agentsService } from "./Agents"
import { canAccessAgent, conf, currentDb as db, db as pool, events, forb, inv, iso, isUniqueViolation, newId, nf, requireAccount, sqlClient, toMessage, toMessageSummary, toThread, withTransaction, type AttachmentMetaRow, type MailEvent } from "./Db"
import { quotaService, utcDay, utcMonthStart } from "./Quota"
import { reputationService } from "./Reputation"
import { storage } from "./Storage"
import { webhookRow, webhooksService, type WebhookEvent } from "./Webhooks"

export interface ListFilters { inboxId?: string; agentId?: string; threadId?: string; direction?: "inbound" | "outbound"; folder?: D.FolderT; unread?: "true" | "false"; q?: string; since?: string; limit?: number; cursor?: string }
export type OutboundStatus = "draft" | "scheduled" | "pending_approval" | "rejected" | "sending" | "sent" | "delivered" | "bounced" | "complained" | "failed"
export interface OutgoingInput { from?: string; to?: D.RecipientsT; cc?: D.RecipientsT; bcc?: D.RecipientsT; replyTo?: D.RecipientsT; subject?: string; text?: string; html?: string; attachments?: ReadonlyArray<{ filename: string; contentType?: string; content: string | Buffer }>; headers?: Record<string, string>; labels?: ReadonlyArray<string>; sendAt?: string; idempotencyKey?: string }
type OutFile = { filename: string; contentType: string; content: Buffer }
type Recipients = { to: ParsedAddress[]; cc: ParsedAddress[]; bcc: ParsedAddress[]; replyTo: ParsedAddress[] }
/** An inbox with what sending and receiving need to know about its agent and its owner's plan. */
interface Box { id: string; userId: string; agentId: string; address: string; domain: string; displayName: string | null; status: string; expiresAt: string | null; maxMessages: number | null; agentName: string; agentStatus: string; sendPolicy: AgentRow["sendPolicy"]; approveAttachments: boolean; pausedAt: string | null; pausedReason: string | null; webhookUrl: string | null; plan: string }
/** A local inbox an address resolves to, with everything a delivery to it has to check first. */
interface Target extends Box { receivedThisMonth: number; rules: Array<Pick<InboxRuleRow, "field" | "value" | "action" | "target">>; duplicate: string | null; inbound: number | null; thread: string | null; tag: string | null }
interface Facts { suppressed: Array<{ address: string; reason: string }>; targets: Map<string, Target> }
interface SendCtx { inbox?: Box; threadId?: string; inReplyTo?: string | null; references?: string[]; idempotencyKey?: string; trustedHeaders?: Record<string, string> }
/** A message ready for the transport: who gets it where, the wire copy, and what it weighs against the plan. */
interface Reservation { day: string; reserved: boolean }
interface Outgoing { recipients: string[]; local: Target[]; external: string[]; rfcId: string; from: ParsedAddress; raw: Buffer | null; sizeBytes: number; tooBig: QuotaExceeded | null }

// ---- SQL shared by the queries below ------------------------------------------
const NS = "'draft','scheduled','pending_approval','rejected'"
const frag = (text: string) => sqlClient.unsafe(text)
const SUMMARY = 'm.id, m.inbox_id, m.thread_id, m.direction, m.status, m.from_name, m.from_address, m."to", m.cc, m.subject, m.snippet, m.extracted, m.security, m.send_at, m.held_reason, m.labels, m.is_read, m.is_starred, m.is_archived, m.is_spam, m.attachment_count, m.created_at'
const ATTS = frag(`case when m.attachment_count = 0 then '[]'::json else coalesce((select json_agg(json_build_object('id', a.id, 'filename', a.filename, 'contentType', a.content_type, 'size', a.size, 'inline', a.inline, 'contentId', a.content_id, 'extractedText', a.extracted_text)) from attachments a where a.message_id = m.id), '[]'::json) end as atts`)
const BOX = frag(`i.id, i.user_id as "userId", i.agent_id as "agentId", i.address, i.domain, i.display_name as "displayName", i.status, i.expires_at as "expiresAt", i.max_messages as "maxMessages", a.name as "agentName", a.status as "agentStatus", a.send_policy as "sendPolicy", a.approve_attachments as "approveAttachments", a.sending_paused_at as "pausedAt", a.sending_paused_reason as "pausedReason", a.webhook_url as "webhookUrl", u.plan`)
const BOXES = frag(`inboxes i join agents a on a.id = i.agent_id join "user" u on u.id = i.user_id`)
const FOLDERS: Record<string, string> = { inbox: `m.direction = 'inbound' and m.is_archived = false and m.is_spam = false and m.status not in (${NS})`, sent: `m.direction = 'outbound' and m.status not in (${NS})`, drafts: `m.status = 'draft'`, scheduled: `m.status = 'scheduled'`, pending: `m.status in ('pending_approval','rejected')`, starred: `m.is_starred = true and m.status not in (${NS})`, archived: `m.is_archived = true and m.status not in (${NS})`, spam: `m.is_spam = true and m.status not in (${NS})`, all: `m.status not in (${NS})` }
/** Filters that match few messages have their own account-wide indexes; everything else pages fastest one inbox at a time. */
const SPARSE = new Set(["drafts", "scheduled", "pending", "starred", "archived", "spam"])
const RESERVED_HDR = new Set("from,sender,to,cc,bcc,reply-to,subject,date,message-id,in-reply-to,references,return-path,received,dkim-signature,authentication-results,mime-version,content-type,content-transfer-encoding,content-disposition,x-mailer,x-agmx-forward-hops,x-ses-configuration-set".split(","))
/** Column defaults, so a row can be described to webhooks in the same round trip that stores it. */
const DEFAULTS = { cc: [], labels: [], extracted: { codes: [], links: [] }, security: null, sendAt: null, heldReason: null, isRead: false, isStarred: false, isArchived: false, isSpam: false }

const owned = (p: D.Principal) => sqlClient`m.user_id = ${p.userId} and (${p.agentId}::text is null or exists (select 1 from inboxes i where i.id = m.inbox_id and i.agent_id = ${p.agentId}))`
/** A Drizzle statement as a prepared query that can ride in a batch. Rows come back with database column names. */
const stmt = (q: { toSQL(): { sql: string; params: unknown[] } }) => { const { sql: text, params } = q.toSQL(); return sqlClient.unsafe(text, params as never[], { prepare: true }) }
/** A message row from a raw query, in the shape Drizzle returns: camelCase keys and Date timestamps. */
const msgRow = (r: Record<string, unknown>): MessageRow => {
  const o: Record<string, unknown> = {}
  for (const k in r) o[k.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase())] = r[k]
  for (const k of ["createdAt", "sendAt", "sendingAt", "decidedAt"]) if (typeof o[k] === "string") o[k] = new Date(o[k] as string)
  return o as MessageRow
}

const bLen = (s?: string | null) => Buffer.byteLength(s ?? ""), normA = (l: Address[]) => l.map((a) => ({ name: a.name ?? null, address: a.address }))
const encCur = (r: any) => Buffer.from(`${iso(r.last_message_at ?? r.created_at)}|${r.id}`).toString("base64url")
const decCur = (c: string) => { const [ts, id] = Buffer.from(c, "base64url").toString("utf8").split("|"), d = new Date(ts ?? ""); return id && !Number.isNaN(d.getTime()) ? { at: d.toISOString(), id } : null }
const escLike = (v: string) => v.replace(/[\\%_]/g, "\\$&"), cleanSubj = (s?: string) => (s ?? "").replace(/[\r\n]+/g, " ").trim()
const refsOf = (m: { inReplyTo: string | null; references: string[] }) => [m.inReplyTo, ...m.references].filter((x): x is string => Boolean(x))
const pub = (type: MailEvent["type"], r: Pick<MessageRow, "userId" | "inboxId" | "id" | "threadId">) => events.publish({ type, userId: r.userId, inboxId: r.inboxId, messageId: r.id, threadId: r.threadId })
const summaryOf = (values: Record<string, unknown>, attachmentCount: number) => toMessageSummary({ ...DEFAULTS, ...values }, attachmentCount)
const hookRow = (b: Box, url: string, ev: WebhookEvent, message: D.MessageSummaryT, extra?: Record<string, unknown>) => webhookRow(b.agentId, b.userId, ev, url, { inbox: { id: b.id, address: b.address }, message, ...extra })
const hook = (b: Box, ev: WebhookEvent, row: MessageRow, extra?: Record<string, unknown>) => webhooksService.enqueue(b.agentId, ev, { inbox: { id: b.id, address: b.address }, message: toMessageSummary(row), ...extra }, undefined, { url: b.webhookUrl, userId: b.userId })
const canSendErr = (b: Box) => b.pausedAt ? `Sending is paused for ${b.agentName}: ${b.pausedReason ?? "paused."}` : b.status !== "active" || b.agentStatus !== "active" ? (b.status === "closed" ? `${b.address} is closed.` : `${b.address} is paused.`) : null
const assertCanSend = (b: Box) => { const m = canSendErr(b); if (m) forb(m) }
const suppressedMsg = (sup: Facts["suppressed"]) => `Suppressed: ${sup.map((s) => `${s.address} (${s.reason})`).join(", ")}`

const loadAtts = (messageId: string): Promise<AttachmentMetaRow[]> => db().select({ id: attachments.id, messageId: attachments.messageId, filename: attachments.filename, contentType: attachments.contentType, size: attachments.size, contentId: attachments.contentId, inline: attachments.inline, extractedText: attachments.extractedText }).from(attachments).where(eq(attachments.messageId, messageId))
const loadAttFiles = async (mid: string, n: number): Promise<OutFile[]> => !n ? [] : Promise.all((await db().select({ filename: attachments.filename, contentType: attachments.contentType, content: attachments.content, storageKey: attachments.storageKey }).from(attachments).where(eq(attachments.messageId, mid))).filter((f) => f.content !== null || f.storageKey !== null).map(async (f) => ({ filename: f.filename, contentType: f.contentType, content: f.content ?? await storage.get(f.storageKey!) })))
const fullMsg = async (r: MessageRow, known?: ReadonlyArray<AttachmentMetaRow>): Promise<D.MessageT> => toMessage(r, known ?? (r.attachmentCount ? await loadAtts(r.id) : []))
const requireOut = async (p: D.Principal, id: string, st: ReadonlyArray<OutboundStatus>, what: string) => {
  const [r] = await sqlClient`select m.*, m.xmin::text as revision from messages m where m.id = ${id} and ${owned(p)}`
  if (!r) return nf("message")
  const row = msgRow(r)
  if (row.direction !== "outbound" || !st.includes(row.status as OutboundStatus)) conf(`Message is ${row.status.replace("_", " ")}, can't be ${what}.`)
  return { ...row, revision: r.revision as string }
}
const transition = async (id: string, from: ReadonlyArray<OutboundStatus>, set: Partial<typeof messages.$inferInsert>, revision?: string) =>
  (await db().update(messages).set(set).where(and(eq(messages.id, id), inArray(messages.status, [...from]), revision === undefined ? undefined : sql`xmin = ${revision}::xid`)).returning())[0] ?? null
const loadBox = async (inboxId: string): Promise<Box | null> => (await sqlClient<Box[]>`select ${BOX} from ${BOXES} where i.id = ${inboxId}`)[0] ?? null
/** A message the caller may act on, together with the inbox it lives in. */
const msgAndBox = async (p: D.Principal, id: string): Promise<{ o: MessageRow; inbox: Box }> => {
  const [r] = await sqlClient`select m.*, (select row_to_json(b) from (select ${BOX} from ${BOXES} where i.id = m.inbox_id) b) as box from messages m where m.id = ${id} and ${owned(p)}`
  if (!r) return nf("message")
  const { box, ...row } = r
  return { o: msgRow(row), inbox: (box as Box | null) ?? nf("inbox") }
}
/** The thread trigger removes an empty thread after the message is deleted. */
const deleteMsg = async (p: D.Principal, id: string, guard = sqlClient`true`) => (await sqlClient<Array<{ id: string; userId: string; inboxId: string; threadId: string }>>`
  delete from messages m where m.id = ${id} and ${owned(p)} and ${guard}
  returning m.id, m.user_id as "userId", m.inbox_id as "inboxId", m.thread_id as "threadId"`)[0] ?? null

const prepareAtts = async (uid: string, mid: string, files: ReadonlyArray<OutFile & { contentId?: string | null; inline?: boolean; extractedText?: string | null; quarantined?: boolean }>) => {
  if (!files.length) return { rows: [] as (typeof attachments.$inferInsert)[], cleanup: async () => {} }
  const uploads = await Promise.allSettled(files.map(async (f) => {
    const id = newId("att")
    const storageKey = f.quarantined ? null : await storage.put(`attachments/${uid}/${mid}/${id}`, f.content, f.contentType)
    return { id, userId: uid, messageId: mid, filename: f.filename, contentType: f.contentType, size: f.content.byteLength, contentId: f.contentId ?? null, inline: f.inline ?? false, content: storageKey || f.quarantined ? null : f.content, storageKey, extractedText: f.extractedText ?? null }
  }))
  const rows = uploads.flatMap((upload) => upload.status === "fulfilled" ? [upload.value] : [])
  const cleanup = () => storage.remove(rows.flatMap((r) => r.storageKey ? [r.storageKey] : []))
  const failed = uploads.find((upload) => upload.status === "rejected")
  if (failed) { await cleanup().catch(() => {}); throw failed.reason }
  return { rows, cleanup }
}
const decodeFiles = (list: OutgoingInput["attachments"]): OutFile[] => (list ?? []).map((a) => {
  const content = typeof a.content === "string" ? Buffer.from(a.content, "base64") : a.content
  if (!content.byteLength && typeof a.content === "string" && a.content.length) inv(`Invalid base64: ${a.filename}`, "attachments")
  return { filename: a.filename.replace(/[\r\n"]/g, "_"), contentType: a.contentType || "application/octet-stream", content }
})
const parseSendAt = (v?: string): Date | null => {
  if (!v) return null; const d = new Date(v)
  if (Number.isNaN(d.getTime())) inv("Invalid sendAt.", "sendAt")
  if (d.getTime() > Date.now() + 30 * 86_400_000) inv("sendAt max 30 days ahead.", "sendAt")
  return d.getTime() <= Date.now() + 5_000 ? null : d
}
const cleanHeaders = (input?: Record<string, string>, trusted?: Record<string, string>) => {
  const entries = Object.entries(input ?? {}), out: Record<string, string> = {}
  if (entries.length > 20) inv("Max 20 headers.", "headers")
  for (const [n, v] of entries) {
    const k = n.trim()
    if (!/^[A-Za-z0-9-]{1,64}$/.test(k)) inv(`Invalid header "${n}".`, "headers")
    if (RESERVED_HDR.has(k.toLowerCase())) inv(`Reserved header ${k}.`, "headers")
    if (v.length > 998 || /[\r\n]/.test(v)) inv(`Header ${k} too long or multiline.`, "headers")
    out[k] = v
  }
  return trusted ? { ...out, ...trusted } : out
}
const parseRecipients = (i: Pick<OutgoingInput, "to" | "cc" | "bcc" | "replyTo">): Recipients => {
  const to = parseAddressList(i.to), cc = parseAddressList(i.cc), bcc = parseAddressList(i.bcc), replyTo = parseAddressList(i.replyTo)
  const bad = [...to.invalid, ...cc.invalid, ...bcc.invalid, ...replyTo.invalid]
  if (bad.length) inv(`Invalid address: ${bad.join(", ")}`, "to")
  return { to: to.valid, cc: cc.valid, bcc: bcc.valid, replyTo: replyTo.valid }
}
const sendable = (r: Pick<MessageRow, "to" | "cc" | "bcc">, body: { text: string | null; html: string | null; attachmentCount: number }, suppressed: Facts["suppressed"]) => {
  const all = [...r.to, ...r.cc, ...r.bcc]
  if (!all.length) inv("Add a recipient.", "to")
  if (all.length > 50) inv("Max 50 recipients.", "to")
  if (!body.text?.trim() && !body.html?.trim() && !body.attachmentCount) inv("Provide text, html or an attachment.", "text")
  if (suppressed.length) inv(suppressedMsg(suppressed), "to")
  return all
}
/** Why an agent's message has to wait for a human, if it does. A first contact is anyone the inbox has neither heard from nor delivered to. */
const approvalReason = async (p: D.Principal, b: Box, recips: ReadonlyArray<string>, hasAtts: boolean) => {
  if (p.kind !== "agent_key") return null
  if (b.sendPolicy === "all") return "This agent's send policy requires approval for every message."
  if (b.approveAttachments && hasAtts) return "Requires approval for attachments."
  if (b.sendPolicy !== "first_contact" || !recips.length) return null
  const [stranger] = await sqlClient<Array<{ address: string }>>`
    select r.address from unnest(${recips as string[]}::text[]) with ordinality r(address, n)
    where not exists (select 1 from messages m where m.inbox_id = ${b.id} and m.direction = 'inbound' and m.from_address = r.address)
      and not exists (select 1 from messages m where m.inbox_id = ${b.id} and m.direction = 'outbound' and m.status in ('sent', 'delivered') and (m."to" || m.cc || m.bcc) @> jsonb_build_array(jsonb_build_object('address', r.address)))
    order by r.n limit 1`
  return stranger ? `${stranger.address} hasn't exchanged mail with ${b.address} before.` : null
}
const senderBox = async (p: D.Principal, from?: string): Promise<Box> => {
  if (from) {
    const key = (/<([^>]+)>/.exec(from)?.[1] ?? from).trim(), address = key.toLowerCase()
    const [b] = await sqlClient<Box[]>`select ${BOX} from ${BOXES} where i.user_id = ${p.userId} and ${address.includes("@") ? sqlClient`i.address = ${address}` : sqlClient`i.id = ${key}`} limit 1`
    return b && canAccessAgent(p, b.agentId) ? b : nf("inbox")
  }
  if (p.agentId) { const rows = await sqlClient<Box[]>`select ${BOX} from ${BOXES} where i.agent_id = ${p.agentId} limit 2`; if (rows.length === 1) return rows[0]!; if (!rows.length) inv("Agent has no inbox.", "from") }
  return inv("`from` is required.", "from")
}

/**
 * Resolves addresses to local inboxes in one query, plus-tags included. Each comes back with what a
 * delivery needs to decide: its rules, whether this Message-ID already arrived, how full a capped
 * inbox is, and the thread the message's references point at.
 */
const lookupTargets = async (addrs: ReadonlyArray<string>, m: { messageId?: string | null; refs?: ReadonlyArray<string> } = {}): Promise<Map<string, Target>> => {
  const parsed: Array<{ raw: string; base: string; tag: string | null }> = [], out = new Map<string, Target>()
  for (const raw of addrs) { const lo = raw.toLowerCase(), at = lo.lastIndexOf("@"); if (at <= 0) continue; const l = lo.slice(0, at), pl = l.indexOf("+"); parsed.push({ raw, base: `${pl >= 0 ? l.slice(0, pl) : l}@${lo.slice(at + 1)}`, tag: pl >= 0 ? l.slice(pl + 1) : null }) }
  if (!parsed.length) return out
  const refs = [...new Set(m.refs)], sesIds = refs.flatMap((id) => /^<([^@>]+)@[a-z0-9.-]*amazonses\.com>$/i.exec(id)?.[1] ?? [])
  const rows = await sqlClient<Target[]>`
    select ${BOX},
      coalesce((select sum(d.received)::int from usage_daily d where d.user_id = i.user_id and d.day >= ${utcMonthStart()}), 0) as "receivedThisMonth",
      (select coalesce(json_agg(r order by r.position, r.created_at), '[]'::json) from inbox_rules r where r.inbox_id = i.id and r.enabled) as rules,
      (select m.id from messages m where m.inbox_id = i.id and m.rfc_message_id = ${m.messageId ?? null} and m.direction = 'inbound' limit 1) as duplicate,
      case when i.max_messages is not null then (select count(*)::int from messages m where m.inbox_id = i.id and m.direction = 'inbound') end as inbound,
      (select m.thread_id from messages m where m.inbox_id = i.id and (m.rfc_message_id = any(${refs}) or m.alt_message_id = any(${refs}) or m.provider_message_id = any(${sesIds})) order by m.created_at desc limit 1) as thread
    from ${BOXES} where i.address = any(${[...new Set(parsed.map((p) => p.base))]})`
  const byAddr = new Map(rows.map((r) => [r.address, r]))
  for (const p of parsed) { const t = byAddr.get(p.base); if (t) out.set(p.raw, { ...t, tag: p.tag }) }
  return out
}
/** What a send has to know about its recipients: who is suppressed and who is a local inbox. */
const recipientFacts = async (addrs: ReadonlyArray<string>, refs: ReadonlyArray<string>): Promise<Facts> => {
  if (!addrs.length || addrs.length > 50) return { suppressed: [], targets: new Map() }
  const [suppressed, targets] = await Promise.all([sqlClient<Facts["suppressed"]>`select address, reason from suppressions where lower(address) = any(${addrs as string[]})`, lookupTargets(addrs, { refs })])
  return { suppressed: [...suppressed], targets }
}
const applyRules = (rules: Target["rules"], parsed: ParsedEmail) => {
  if (!rules.length) return { accept: true, labels: [] as string[], forwards: [] as string[], webhooks: [] as string[] }
  const sender = parsed.from.address.toLowerCase(), dom = sender.split("@")[1] ?? "", subj = parsed.subject.toLowerCase()
  const hit = (r: Target["rules"][number]) => r.field === "sender" ? sender === r.value : r.field === "domain" ? dom === r.value || dom.endsWith(`.${r.value}`) : subj.includes(r.value.toLowerCase())
  const dec = rules.find((r) => (r.action === "allow" || r.action === "block") && hit(r))?.action ?? null, acting = rules.filter(hit), pick = (a: string) => acting.filter((r) => r.action === a && r.target).map((r) => r.target!)
  return { accept: dec === "allow" || (dec === null && !rules.some((r) => r.action === "allow")), labels: pick("label"), forwards: pick("forward"), webhooks: pick("webhook") }
}
/** A reply whose headers name no message we hold still joins a recent thread with the same subject and sender. */
const subjectThread = async (inboxId: string, parsed: ParsedEmail): Promise<string | null> => {
  const key = subjectKey(parsed.subject)
  if (!key || key === parsed.subject.trim().toLowerCase()) return null
  const recent = await sqlClient<Array<{ id: string; subject: string; participants: Address[] }>>`select id, subject, participants from threads where inbox_id = ${inboxId} and last_message_at > now() - interval '30 days' order by last_message_at desc limit 50`
  return recent.find((t) => subjectKey(t.subject) === key && t.participants.some((a) => a.address === parsed.from.address))?.id ?? null
}

/** Stores one inbound message in an inbox. The message, its thread, attachments, usage and webhooks commit together in one round trip. */
const deliver = async (t: Target, parsed: ParsedEmail, opts: { verdicts: Verdicts; internal?: boolean }): Promise<string | null> => {
  if (t.expiresAt && new Date(t.expiresAt).getTime() < Date.now()) return null
  if (t.maxMessages !== null && (t.inbound ?? 0) >= t.maxMessages) return null
  if (t.duplicate) return t.duplicate
  const ruling = applyRules(t.rules, parsed); if (!ruling.accept) return null
  if (!quotaService.admitInbound(parsed.sizeBytes, t.plan, t.receivedThisMonth).ok) { await quotaService.count(t.userId, "dropped"); return null }

  const id = newId("msg"), hasVirus = opts.verdicts.virus?.toUpperCase() === "FAIL", isSpam = opts.verdicts.spam?.toUpperCase() === "FAIL" || hasVirus
  const scan = analyzeSecurity(parsed.subject, parsed.text, parsed.html), sender = senderAuthentication(opts.verdicts, opts.internal ?? false)
  scan.security = withSenderAuth(scan.security, sender, hasVirus)
  const calendars = hasVirus ? [] : parsed.attachments.filter((a) => isCalendar(a.contentType, a.filename)).map((a) => a.content.toString("utf8"))
  const files = hasVirus ? parsed.attachments.map((a) => ({ ...a, extractedText: null, quarantined: true })) : await Promise.all(parsed.attachments.map(async (a) => ({ ...a, extractedText: await attachmentText(a.contentType, a.filename, a.content) })))
  const found = extract(parsed.subject, scan.safeText, scan.visibleHtml, { calendars, merchant: parsed.from.name || parsed.from.address.split("@")[1] || null })
  const existing = t.thread ?? await subjectThread(t.id, parsed), threadId = existing ?? newId("thr")
  const prepared = await prepareAtts(t.userId, id, files), now = new Date()
  const values = { id, userId: t.userId, inboxId: t.id, threadId, direction: "inbound" as const, status: "received", rfcMessageId: parsed.messageId, inReplyTo: parsed.inReplyTo, references: parsed.references, fromAddress: parsed.from.address, fromName: parsed.from.name ?? null, to: parsed.to, cc: parsed.cc, replyTo: parsed.replyTo, subject: parsed.subject, text: parsed.text, html: parsed.html, snippet: makeSnippet(scan.safeText, null), headers: parsed.headers, extracted: sender === "failed" ? withholdSensitive(found) : found, security: scan.security, safeText: scan.safeText, verdicts: opts.verdicts, labels: [...new Set([...(t.tag ? [t.tag] : []), ...ruling.labels])], isSpam, sizeBytes: parsed.sizeBytes, createdAt: now }
  const summary = summaryOf(values, parsed.attachments.length), hooks = [...(isSpam || !t.webhookUrl ? [] : [t.webhookUrl]), ...ruling.webhooks]
  try {
    await sqlClient.batch([
      ...(existing ? [] : [stmt(pool.insert(threads).values({ id: threadId, userId: t.userId, inboxId: t.id, subject: parsed.subject }))]),
      stmt(pool.insert(messages).values(values)),
      ...(prepared.rows.length ? [stmt(pool.insert(attachments).values(prepared.rows))] : []),
      sqlClient`select agmx_finish_inbound(${id}, ${t.userId}, ${t.id}, ${parsed.messageId}, ${getPlan(t.plan).monthlyReceives}, ${utcDay(now)}::date, ${now.toISOString()}::timestamptz)`,
      ...(hooks.length ? [stmt(pool.insert(webhookDeliveries).values(hooks.map((url) => hookRow(t, url, "message.received", summary))))] : [])
    ])
  } catch (error) {
    await prepared.cleanup().catch(() => {})
    if (error instanceof sqlClient.PostgresError) {
      if (error.code === "AG001") return error.detail ?? null
      if (error.code === "AG002") return null
      if (error.code === "AG003") { await quotaService.count(t.userId, "dropped"); return null }
    }
    throw error
  }
  pub("message.received", values)
  for (const to of ruling.forwards) void mailService.forwardCopy(id, to).catch(() => {})
  return id
}

const forwardContent = async (o: MessageRow) => {
  const files = await loadAttFiles(o.id, o.attachmentCount), hdr = `---------- Forwarded message ---------\nFrom: ${formatAddress({ name: o.fromName, address: o.fromAddress })}\nDate: ${o.createdAt.toUTCString()}\nSubject: ${o.subject}\nTo: ${o.to.map(formatAddress).join(", ")}`
  return { subject: /^fwd?:/i.test(o.subject) ? o.subject : `Fwd: ${o.subject}`, files, text: `\n\n${hdr}\n\n${o.safeText ?? o.text ?? (o.html ? htmlToText(o.html) : "")}`, html: (note?: string) => o.html ? `${note ? `<p>${escapeHtml(note).replace(/\n/g, "<br>")}</p>` : ""}<div style="color:#666;white-space:pre-line">${escapeHtml(hdr)}</div><br>${o.html}` : undefined }
}
const replyCtx = async (p: D.Principal, id: string, replyAll: boolean) => {
  const { o, inbox } = await msgAndBox(p, id)
  const primary: Address[] = o.direction === "inbound" ? (o.replyTo.length ? o.replyTo : [{ name: o.fromName, address: o.fromAddress }]) : o.to
  const pset = new Set(primary.map((a) => a.address)), cc = replyAll ? [...o.to, ...o.cc].filter((a) => a.address !== inbox.address && !pset.has(a.address)) : []
  return { o, to: primary.map(formatAddress), cc: cc.map(formatAddress), subject: /^re:/i.test(o.subject) ? o.subject : `Re: ${o.subject}`, ctx: { inbox, threadId: o.threadId, inReplyTo: o.rfcMessageId, references: [...o.references, ...(o.rfcMessageId ? [o.rfcMessageId] : [])].slice(-20) } satisfies SendCtx }
}

/** Splits recipients into local inboxes and the outside world, and builds the wire copy the outside world gets. */
const prepareSend = (m: Pick<MessageRow, "to" | "cc" | "bcc" | "replyTo" | "subject" | "text" | "html" | "inReplyTo" | "references" | "headers">, b: Box, files: OutFile[], targets: Facts["targets"]): Outgoing => {
  const recipients = [...m.to, ...m.cc, ...m.bcc].map((a) => a.address), local: Target[] = [], external: string[] = []
  for (const a of recipients) { const t = targets.get(a); if (t) local.push(t); else external.push(a) }
  const rfcId = `<${newId("msg").replace("msg_", "")}@${b.domain}>`, from: ParsedAddress = { name: b.displayName, address: b.address }
  const raw = external.length ? composeMime({ from, to: normA(m.to), cc: normA(m.cc), bcc: [], replyTo: normA(m.replyTo), subject: m.subject, text: m.text, html: m.html, messageId: rfcId, inReplyTo: m.inReplyTo, references: m.references, headers: m.headers, attachments: files }) : null
  const sizeBytes = raw ? raw.byteLength : files.reduce((n, f) => n + f.content.byteLength, bLen(m.text) + bLen(m.html) + 256)
  return { recipients, local, external, rfcId, from, raw, sizeBytes, tooBig: quotaService.messageSizeError(sizeBytes, b.plan) }
}
/**
 * Counts a message's recipients against today's sends and stamps it with the Message-ID it is about to go
 * out under, or does neither when that would pass the plan's daily or monthly limit. One statement, so a
 * message is only ever marked as handed to the transport together with the quota it used.
 */
const reserve = (messageId: string, b: Box, s: Outgoing) => {
  const { dailySends: daily, monthlySends: monthly } = getPlan(b.plan), n = s.recipients.length, now = new Date(), day = utcDay(now)
  return sqlClient<Reservation[]>`
    with prev as (select coalesce(sum(sent), 0)::int as n from usage_daily where user_id = ${b.userId} and day >= ${utcMonthStart(now)}::date and day < ${day}::date),
    counted as (
      insert into usage_daily (user_id, day, sent) select ${b.userId}::text, ${day}::date, ${n}::int from prev
        where (${daily}::int is null or ${n}::int <= ${daily}::int) and (${monthly}::int is null or prev.n + ${n}::int <= ${monthly}::int)
      on conflict (user_id, day) do update set sent = usage_daily.sent + excluded.sent
        where (${daily}::int is null or usage_daily.sent + excluded.sent <= ${daily}::int) and (${monthly}::int is null or (select n from prev) + usage_daily.sent + excluded.sent <= ${monthly}::int)
      returning 1),
    stamped as (update messages set rfc_message_id = ${s.rfcId}, size_bytes = ${s.sizeBytes}::int, error = null where id = ${messageId} and exists (select 1 from counted))
    select ${day}::text as day, exists (select 1 from counted) as reserved`
}
const failSend = async (row: Pick<MessageRow, "id" | "userId" | "inboxId" | "threadId">, message: string, refund?: { day: string; recipients: number }) => {
  if (refund) {
    await sqlClient`with failed as (
      update messages set status = 'failed', error = ${message} where id = ${row.id} and status = 'sending' returning user_id
    ) update usage_daily u set sent = greatest(u.sent - ${refund.recipients}::int, 0)
      from failed where u.user_id = failed.user_id and u.day = ${refund.day}::date`
  } else {
    await db().update(messages).set({ status: "failed", error: message }).where(eq(messages.id, row.id))
  }
  pub("message.status", row)
}
/** Hands a stored, quota-checked message to the transport and to any local inboxes, then records it as sent. */
const finishSend = async (row: MessageRow, b: Box, files: OutFile[], s: Outgoing, counted?: Reservation): Promise<D.MessageT> => {
  const n = s.recipients.length, limit = s.tooBig ?? (counted?.reserved ? null : await quotaService.sendLimitError(b.userId, b.plan, counted!.day, n))
  if (limit) { await failSend(row, limit.message); throw limit }
  let providerId: string | null = null
  if (s.raw) { try { providerId = (await mailTransport.send({ from: formatAddress(s.from), recipients: s.external, raw: s.raw })).providerMessageId } catch (e) { await failSend(row, e instanceof Error ? e.message : String(e), { day: counted!.day, recipients: n }); throw e } }
  if (s.local.length) {
    const copy: ParsedEmail = { from: s.from, to: row.to, cc: row.cc, replyTo: row.replyTo, subject: row.subject, text: row.text, html: row.html, messageId: s.rfcId, inReplyTo: row.inReplyTo, references: row.references, headers: Object.fromEntries(Object.entries(row.headers).map(([k, v]) => [k.toLowerCase(), v])), attachments: files.map((f) => ({ ...f, contentId: null, inline: false })), sizeBytes: s.sizeBytes }, seen = new Set<string>()
    for (const t of s.local) { if (seen.has(t.id)) continue; seen.add(t.id); if (t.status === "active" && t.agentStatus === "active") await deliver(t, copy, { verdicts: {}, internal: true }) }
  }
  // SES replaces the Message-ID with its own; keep ours as well so replies to either find the thread.
  const usedSes = mailTransport.name === "ses" && providerId !== null, now = new Date(), sesDom = env.aws.region === "us-east-1" ? "email.amazonses.com" : `${env.aws.region}.amazonses.com`
  const rfcMessageId = usedSes ? `<${providerId}@${sesDom}>` : s.rfcId, altMessageId = usedSes ? s.rfcId : null
  const [[sent]] = await sqlClient.batch([
    sqlClient`update messages m set status = 'sent', provider_message_id = ${providerId}, rfc_message_id = ${rfcMessageId}, alt_message_id = ${altMessageId}, created_at = ${now.toISOString()} where m.id = ${row.id} returning m.*, ${ATTS}`,
    sqlClient`update inboxes set last_message_at = greatest(last_message_at, ${now.toISOString()}) where id = ${b.id}`,
    ...(b.webhookUrl ? [stmt(pool.insert(webhookDeliveries).values(hookRow(b, b.webhookUrl, "message.sent", summaryOf({ ...row, status: "sent", createdAt: now }, files.length))))] : [])
  ])
  pub("message.sent", row)
  return toMessage(sent)
}
/** Sends a message that was stored earlier (a draft, an approved or scheduled send) and has just been claimed as `sending`. */
const dispatch = async (row: MessageRow, known?: { box?: Box | null; facts?: Facts }): Promise<D.MessageT> => {
  const [b, facts, files] = await Promise.all([known?.box ?? loadBox(row.inboxId), known?.facts ?? recipientFacts([...row.to, ...row.cc, ...row.bcc].map((a) => a.address), refsOf(row)), loadAttFiles(row.id, row.attachmentCount)])
  if (!b) return nf("inbox")
  const blocked = canSendErr(b); if (blocked) { await failSend(row, blocked); forb(blocked) }
  if (facts.suppressed.length) { const m = suppressedMsg(facts.suppressed); await failSend(row, m); inv(m, "to") }
  const s = prepareSend(row, b, files, facts.targets)
  return finishSend(row, b, files, s, s.tooBig ? undefined : (await reserve(row.id, b, s))[0])
}

/**
 * Validates and stores an outgoing message as a draft, a scheduled or held send, or, when it goes out
 * now, as `sending` with its quota reserved. Everything it writes commits together in one round trip.
 * `facts` is what is known about the recipients; without it the message is only a draft.
 */
const createOutbound = async (p: D.Principal, input: OutgoingInput, ctx: SendCtx, facts: Facts | null, recipients?: Recipients) => {
  const b = ctx.inbox ?? (await senderBox(p, input.from))
  if (!canAccessAgent(p, b.agentId)) nf("inbox")
  if (facts) assertCanSend(b)
  const recips = recipients ?? parseRecipients(input), files = decodeFiles(input.attachments), subject = cleanSubj(input.subject)
  const text = input.text ?? (input.html ? htmlToText(input.html) : null), sendAt = parseSendAt(input.sendAt), headers = cleanHeaders(input.headers, ctx.trustedHeaders)
  if (files.length > 25) inv("At most 25 attachments.", "attachments")
  const bytes = files.reduce((n, f) => n + f.content.byteLength, bLen(text) + bLen(input.html)), tooBig = quotaService.messageSizeError(bytes, b.plan)
  if (tooBig) throw tooBig

  let status: OutboundStatus = "draft", heldReason: string | null = null
  if (facts) {
    const all = sendable(recips, { text, html: input.html ?? null, attachmentCount: files.length }, facts.suppressed)
    heldReason = await approvalReason(p, b, all.map((a) => a.address), files.length > 0)
    status = heldReason ? "pending_approval" : sendAt ? "scheduled" : "sending"
  }
  const id = newId("msg"), prepared = await prepareAtts(b.userId, id, files), now = new Date(), threadId = ctx.threadId ?? newId("thr")
  const values = { id, userId: b.userId, inboxId: b.id, threadId, direction: "outbound" as const, status, inReplyTo: ctx.inReplyTo ?? null, references: ctx.references ?? [], fromAddress: b.address, fromName: b.displayName, ...recips, subject, text, html: input.html ?? null, snippet: makeSnippet(text, input.html), headers, labels: [...(input.labels ?? [])], isRead: true, sendAt, sendingAt: status === "sending" ? now : null, heldReason, idempotencyKey: ctx.idempotencyKey ?? null, sizeBytes: bytes, createdAt: now }
  const send = status === "sending" ? prepareSend(values, b, files, facts!.targets) : null
  const insert = stmt(pool.insert(messages).values(values).returning()), statements = [
    ...(ctx.threadId ? [] : [stmt(pool.insert(threads).values({ id: threadId, userId: b.userId, inboxId: b.id, subject }))]),
    insert,
    ...(prepared.rows.length ? [stmt(pool.insert(attachments).values(prepared.rows))] : []),
    ...(heldReason && b.webhookUrl ? [stmt(pool.insert(webhookDeliveries).values(hookRow(b, b.webhookUrl, "message.held", summaryOf(values, files.length), { reason: heldReason })))] : []),
    ...(send && !send.tooBig ? [reserve(id, b, send)] : [])
  ]
  let results: Awaited<ReturnType<typeof sqlClient.batch>>
  try { results = await sqlClient.batch(statements) } catch (e) {
    await prepared.cleanup().catch(() => {})
    // Another request with this idempotency key got there first; nothing of ours was stored.
    if (ctx.idempotencyKey && isUniqueViolation(e)) return { earlier: (await earlierSend(p, ctx.idempotencyKey)) ?? conf("Idempotency key already used.") }
    throw e
  }
  const row = msgRow(results[statements.indexOf(insert)]![0]!)
  return { row, b, files, send, counted: send && !send.tooBig ? (results[statements.length - 1]![0] as unknown as Reservation) : undefined, attRows: prepared.rows as AttachmentMetaRow[] }
}
/** The message an idempotency key already produced, if the caller may see it. Someone else's key is a conflict. */
const earlierSend = async (p: D.Principal, key: string): Promise<D.MessageT | null> => {
  const [r] = await sqlClient`select m.*, ${ATTS}, (${p.agentId}::text is null or exists (select 1 from inboxes i where i.id = m.inbox_id and i.agent_id = ${p.agentId})) as visible from messages m where m.user_id = ${p.userId} and m.idempotency_key = ${key} limit 1`
  if (!r) return null
  return r.visible ? toMessage(r) : conf("Idempotency key already used.")
}

const sendInternal = async (p: D.Principal, input: OutgoingInput, ctx: SendCtx = {}): Promise<D.MessageT> => {
  const key = ctx.idempotencyKey
  if (key && key.length > 200) inv("Idempotency key max 200 chars.", "idempotencyKey")
  // An idempotent replay returns the stored result even when the new payload differs.
  if (key) {
    const earlier = await earlierSend(p, key)
    if (earlier) return earlier
  }
  const recipients = parseRecipients(input)
  const addresses = [...new Set([...recipients.to, ...recipients.cc, ...recipients.bcc].map((r) => r.address))]
  const [inbox, facts] = await Promise.all([
    ctx.inbox ?? senderBox(p, input.from),
    recipientFacts(addresses, refsOf({ inReplyTo: ctx.inReplyTo ?? null, references: ctx.references ?? [] }))
  ])
  const out = await createOutbound(p, input, { ...ctx, inbox }, facts, recipients)
  if ("earlier" in out) return out.earlier!
  if (out.send) return finishSend(out.row, out.b, out.files, out.send, out.counted)
  pub("message.status", out.row)
  return toMessage(out.row, out.attRows)
}

export const mailService = {
  async list(p: D.Principal, f: ListFilters): Promise<D.MessagePageT> {
    const limit = Math.min(Math.max(f.limit ?? 25, 1), 100), args: unknown[] = [p.userId], arg = (v: unknown) => `$${args.push(v)}`
    const folder = f.folder ?? "all"
    if (!Object.hasOwn(FOLDERS, folder)) return inv("Unknown folder.", "folder")
    const where = [FOLDERS[folder]!], boxes: string[] = [], bounds: string[] = []
    if (p.agentId) boxes.push(`i.agent_id = ${arg(p.agentId)}`)
    if (f.agentId) boxes.push(`i.agent_id = ${arg(f.agentId)}`)
    if (f.inboxId) boxes.push(f.inboxId.includes("@") ? `i.address = ${arg(f.inboxId.trim().toLowerCase())}` : `i.id = ${arg(f.inboxId)}`)
    if (f.threadId) where.push(`m.thread_id = ${arg(f.threadId)}`)
    if (f.direction) where.push(`m.direction = ${arg(f.direction)}`)
    if (f.unread) where.push(`m.is_read = ${f.unread === "false"}`)
    if (f.since) { const s = new Date(f.since); if (!Number.isNaN(s.getTime())) bounds.push(`created_at > ${arg(s.toISOString())}::timestamptz`) }
    const cur = f.cursor ? decCur(f.cursor) : null
    if (cur) bounds.push(`(created_at, id) < (${arg(cur.at)}::timestamptz, ${arg(cur.id)})`)
    where.push(...bounds)
    const pageSize = arg(limit + 1), scope = boxes.length ? `i.user_id = $1 and ${boxes.join(" and ")}` : null, newest = "order by m.created_at desc, m.id desc limit"
    const inScope = scope ? ` and m.inbox_id in (select i.id from inboxes i where ${scope})` : ""
    const filters = `m.user_id = $1${inScope} and ${where.join(" and ")}`
    // Newest first within the account, or, for an agent's or one inbox's ordinary mail, newest first per inbox and then merged.
    const flat = (lim: string, extra = "") => `select ${SUMMARY} from messages m where ${filters}${extra} ${newest} ${lim}`
    const page = (lim: string) => scope && !f.threadId && !SPARSE.has(f.folder ?? "all")
      ? `select m.* from inboxes i cross join lateral (select ${SUMMARY} from messages m where m.user_id = $1 and m.inbox_id = i.id and ${where.join(" and ")} ${newest} ${lim}) m where ${scope} ${newest} ${lim}`
      : flat(lim)
    const run = (text: string, values = args) => sqlClient.unsafe(text, values as never[], { prepare: true })

    let rows
    const q = f.q?.trim()
    if (!q) rows = await run(page(pageSize))
    else {
      // Trigrams can match the words of a phrase anywhere in the body. Try a larger recent window
      // for phrases. A full page is already in final order; a partial page needs the whole index.
      const window = /\s/u.test(q) ? 32768 : 512
      const term = `lower($${args.length + 1})`
      const recent = `
        select * from (select message_id as id, created_at, search_text from message_search where user_id = $1) s
        ${bounds.length ? `where ${bounds.join(" and ")}` : ""}
        order by created_at desc, id desc limit ${window}`
      // Keep the ordered search as the outer scan. Fetch the message and check access and folder
      // only after its text matches. The outer LIMIT stops the scan as soon as the page is full.
      rows = await run(`
        select m.* from (${recent}) s
        cross join lateral (select ${SUMMARY} from messages m where m.id = s.id and ${filters} offset 0) m
        where strpos(s.search_text, ${term}) > 0 order by s.created_at desc, s.id desc limit ${pageSize}`, [...args, q])
      if (rows.length <= limit) {
        const indexed = ` and m.id in (select s.message_id from message_search s where s.user_id = $1 and s.search_text like ${term})`
        rows = await run(flat(pageSize, indexed), [...args, `%${escLike(q)}%`])
      }
    }
    const shown = rows.slice(0, limit)
    return { messages: shown.map((r) => toMessageSummary(r)), nextCursor: rows.length > limit ? encCur(shown[shown.length - 1]!) : null }
  },
  async get(p: D.Principal, id: string, markRead = false): Promise<D.MessageT> {
    const [r] = markRead
      ? await sqlClient`with seen as (update messages m set is_read = true where m.id = ${id} and ${owned(p)} and not m.is_read returning 1) select m.*, ${ATTS}, exists (select 1 from seen) as seen from messages m where m.id = ${id} and ${owned(p)}`
      : await sqlClient`select m.*, ${ATTS} from messages m where m.id = ${id} and ${owned(p)}`
    if (!r) return nf("message")
    // A concurrent mark-read may win the update after our SELECT snapshot was taken.
    if (markRead) r.is_read = true
    if (r.seen) pub("message.updated", msgRow(r))
    return toMessage(r)
  },
  async update(p: D.Principal, id: string, patch: D.UpdateMessagePayloadT): Promise<D.MessageSummaryT> {
    const set: Record<string, boolean | string> = {}
    if (patch.isRead !== undefined) set.is_read = patch.isRead
    if (patch.isStarred !== undefined) set.is_starred = patch.isStarred
    if (patch.isArchived !== undefined) set.is_archived = patch.isArchived
    if (patch.isSpam !== undefined) set.is_spam = patch.isSpam
    if (patch.labels !== undefined) set.labels = JSON.stringify([...new Set(patch.labels.map((l) => l.trim().toLowerCase()).filter(Boolean))].slice(0, 20))
    const [row] = Object.keys(set).length
      ? await sqlClient`update messages m set ${sqlClient(set)} where m.id = ${id} and ${owned(p)} returning ${frag(SUMMARY)}`
      : await sqlClient`select ${frag(SUMMARY)} from messages m where m.id = ${id} and ${owned(p)}`
    if (!row) return nf("message")
    const summary = toMessageSummary(row)
    pub("message.updated", { ...summary, userId: p.userId })
    return summary
  },
  async remove(p: D.Principal, id: string) { pub("message.deleted", await deleteMsg(p, id) ?? nf("message")) },
  async attachment(p: D.Principal, mid: string, aid: string) {
    const [r] = await sqlClient<Array<{ filename: string; contentType: string; content: Buffer | null; storageKey: string | null; found: string | null }>>`select a.filename, a.content_type as "contentType", a.content, a.storage_key as "storageKey", a.id as found from messages m left join attachments a on a.message_id = m.id and a.id = ${aid} where m.id = ${mid} and ${owned(p)}`
    if (!r) return nf("message")
    if (!r.found) return nf("attachment")
    if (r.content === null && r.storageKey === null) throw new NotFound({ message: "Attachment quarantined as malware.", resource: "attachment" })
    return r
  },
  send: (p: D.Principal, input: OutgoingInput, ik?: string) => sendInternal(p, input, { idempotencyKey: ik ?? input.idempotencyKey }),
  async reply(p: D.Principal, id: string, input: D.ReplyPayloadT, ik?: string) {
    const { o, to, cc, subject, ctx } = await replyCtx(p, id, Boolean(input.replyAll)), hdr = `On ${o.createdAt.toUTCString()}, ${formatAddress({ name: o.fromName, address: o.fromAddress })} wrote:`
    const html = input.html ? `${input.html}<br><div style="color:#666">${escapeHtml(hdr)}</div><blockquote style="margin:0 0 0 .8ex;border-left:1px solid #ccc;padding-left:1ex">${o.html ?? escapeHtml(o.text ?? "").replace(/\n/g, "<br>")}</blockquote>` : undefined
    return sendInternal(p, { to, cc, subject, text: `${input.text ?? (input.html ? htmlToText(input.html) : "")}${quoteText(hdr, o.safeText ?? o.text ?? (o.html ? htmlToText(o.html) : ""))}`, html, attachments: input.attachments, sendAt: input.sendAt }, { ...ctx, idempotencyKey: ik ?? input.idempotencyKey })
  },
  async forward(p: D.Principal, id: string, input: D.ForwardPayloadT, ik?: string) {
    const { o, inbox } = await msgAndBox(p, id), c = await forwardContent(o)
    return sendInternal(p, { to: input.to, subject: c.subject, text: `${input.text ?? ""}${c.text}`, html: c.html(input.text), attachments: c.files, sendAt: input.sendAt }, { inbox, threadId: o.threadId, references: o.rfcMessageId ? [o.rfcMessageId] : [], idempotencyKey: ik ?? input.idempotencyKey })
  },
  /** Sends a copy of a stored message on to `to` for an inbox's forward rule, unless it is an auto-reply or has already hopped three times. */
  async forwardCopy(id: string, to: string) {
    const [o] = await db().select().from(messages).where(eq(messages.id, id)).limit(1), inbox = o && await loadBox(o.inboxId)
    if (!o || !inbox) return
    const hops = Math.max(0, Number.parseInt(o.headers["x-agmx-forward-hops"] ?? "0", 10) || 0)
    if (hops >= 3 || /^auto-replied/i.test(o.headers["auto-submitted"] ?? "") || /auto_reply/i.test(o.headers["precedence"] ?? "")) return
    const c = await forwardContent(o)
    await sendInternal({ userId: inbox.userId, email: "", role: "user", plan: "free", kind: "account_key", agentId: null, apiKeyId: null }, { to, subject: c.subject, text: c.text, html: c.html(undefined), attachments: c.files }, { inbox, trustedHeaders: { "Auto-Submitted": "auto-forwarded", "X-AGMX-Forward-Hops": String(hops + 1) } }).catch(() => {})
  },
  async cancelScheduled(p: D.Principal, id: string) { await requireOut(p, id, ["scheduled"], "cancelled"); const r = await transition(id, ["scheduled"], { status: "draft", sendAt: null }) ?? conf("Already sending."); pub("message.status", r); return fullMsg(r) },
  async createDraft(p: D.Principal, input: D.DraftPayloadT) {
    const r = input.replyToMessageId ? await replyCtx(p, input.replyToMessageId, Boolean(input.replyAll)) : null
    const out = await createOutbound(p, r ? { ...input, to: input.to ?? r.to, cc: input.cc ?? r.cc, subject: input.subject ?? r.subject } : input, r?.ctx ?? {}, null)
    return toMessage(out.row!, out.attRows)
  },
  async updateDraft(p: D.Principal, id: string, input: D.DraftPayloadT) {
    const cur = await requireOut(p, id, ["draft"], "edited"), set: Partial<typeof messages.$inferInsert> = {}
    if (input.to !== undefined || input.cc !== undefined || input.bcc !== undefined || input.replyTo !== undefined) Object.assign(set, parseRecipients({ to: input.to ?? cur.to.map(formatAddress), cc: input.cc ?? cur.cc.map(formatAddress), bcc: input.bcc ?? cur.bcc.map(formatAddress), replyTo: input.replyTo ?? cur.replyTo.map(formatAddress) }))
    // A draft that changes inbox takes its thread along when it is alone in it, and otherwise starts a new one.
    let move: { inboxId: string; newThreadId: string | null } | null = null
    const otherCount = async (d: ReturnType<typeof db>) => (await d.select({ n: count() }).from(messages).where(and(eq(messages.threadId, cur.threadId), sql`${messages.id} <> ${cur.id}`)))[0]?.n ?? 0
    if (input.from !== undefined) {
      const inbox = await senderBox(p, input.from)
      if (inbox.id !== cur.inboxId) { move = { inboxId: inbox.id, newThreadId: (await otherCount(db())) === 0 ? null : newId("thr") }; if (move.newThreadId) set.threadId = move.newThreadId }
      Object.assign(set, { inboxId: inbox.id, fromAddress: inbox.address, fromName: inbox.displayName })
    }
    if (input.subject !== undefined) set.subject = cleanSubj(input.subject)
    if (input.text !== undefined || input.html !== undefined) { const html = input.html !== undefined ? input.html : cur.html, text = input.text !== undefined ? input.text : html ? htmlToText(html) : cur.text; Object.assign(set, { text, html, snippet: makeSnippet(text, html) }) }
    const files = input.attachments !== undefined ? decodeFiles(input.attachments) : null
    if (files || input.text !== undefined || input.html !== undefined) {
      const kept = files ? files.reduce((n, f) => n + f.content.byteLength, 0) : ((await db().select({ n: sql<number>`coalesce(sum(${attachments.size}), 0)::int` }).from(attachments).where(eq(attachments.messageId, cur.id)))[0]?.n ?? 0)
      if (files && files.length > 25) inv("At most 25 attachments.", "attachments")
      await quotaService.checkMessageSize(cur.userId, kept + bLen(set.text !== undefined ? set.text : cur.text) + bLen(set.html !== undefined ? set.html : cur.html))
    }
    const prepared = files ? await prepareAtts(cur.userId, cur.id, files) : null
    let row: MessageRow | null
    try {
      row = await withTransaction(async () => {
        const tx = db(), nextSubj = set.subject ?? cur.subject
        if (move?.newThreadId) await tx.insert(threads).values({ id: move.newThreadId, userId: cur.userId, inboxId: move.inboxId, subject: nextSubj })
        const locked = await transition(id, ["draft"], Object.keys(set).length ? set : { status: "draft" }, cur.revision)
        if (!locked) { if (move?.newThreadId) await tx.delete(threads).where(eq(threads.id, move.newThreadId)); return null }
        if (move && !move.newThreadId) await tx.update(threads).set({ inboxId: move.inboxId, subject: nextSubj }).where(eq(threads.id, cur.threadId))
        else if (!move && set.subject !== undefined && (await otherCount(tx)) === 0) await tx.update(threads).set({ subject: nextSubj }).where(eq(threads.id, cur.threadId))
        if (prepared) { await tx.delete(attachments).where(eq(attachments.messageId, cur.id)); if (prepared.rows.length) await tx.insert(attachments).values(prepared.rows) }
        return locked
      })
    } catch (e) { await prepared?.cleanup().catch(() => {}); throw e }
    if (!row) { await prepared?.cleanup().catch(() => {}); conf("Draft changed while it was being edited.") }
    pub("message.updated", row!); return fullMsg(row!, prepared?.rows as AttachmentMetaRow[] | undefined)
  },
  async deleteDraft(p: D.Principal, id: string) {
    const gone = await deleteMsg(p, id, sqlClient`m.direction = 'outbound' and m.status in ('draft', 'scheduled', 'rejected')`)
    // Nothing went: say whether the message is missing or just not something that can be discarded.
    if (!gone) { await requireOut(p, id, ["draft", "scheduled", "rejected"], "deleted"); conf("Message changed while it was being deleted.") }
    pub("message.deleted", gone!)
  },
  async sendDraft(p: D.Principal, id: string, sendAtIn?: string) {
    const draft = await requireOut(p, id, ["draft"], "sent")
    const recipients = [...draft.to, ...draft.cc, ...draft.bcc].map((a) => a.address)
    const [b, facts] = await Promise.all([loadBox(draft.inboxId), recipientFacts(recipients, refsOf(draft))])
    if (!b) return nf("inbox")
    assertCanSend(b)
    sendable(draft, draft, facts.suppressed)
    const sendAt = parseSendAt(sendAtIn), heldReason = await approvalReason(p, b, recipients, draft.attachmentCount > 0)
    const status: OutboundStatus = heldReason ? "pending_approval" : sendAt ? "scheduled" : "sending"
    const row = await transition(draft.id, ["draft"], { status, sendAt, heldReason, sendingAt: status === "sending" ? new Date() : null }, draft.revision) ?? conf("Draft changed while it was being sent.")
    if (status === "sending") return dispatch(row, { box: b, facts })
    pub("message.status", row); if (heldReason) await hook(b, "message.held", row, { reason: heldReason }); return fullMsg(row)
  },
  async listApprovals(p: D.Principal) {
    requireAccount(p, "review held messages")
    return (await sqlClient`select m.*, ${ATTS} from messages m where m.user_id = ${p.userId} and m.status = 'pending_approval' order by m.created_at asc limit 100`).map((r) => toMessage(r))
  },
  async approve(p: D.Principal, id: string) {
    requireAccount(p, "approve messages"); const held = await requireOut(p, id, ["pending_approval"], "approved"), b = await loadBox(held.inboxId)
    if (b) assertCanSend(b)
    const sched = held.sendAt !== null && held.sendAt.getTime() > Date.now() + 5_000
    const row = await transition(held.id, ["pending_approval"], { status: sched ? "scheduled" : "sending", sendingAt: sched ? null : new Date(), decidedBy: p.email || p.userId, decidedAt: new Date() }) ?? conf("Already decided.")
    if (b) await hook(b, "message.approved", row)
    if (!sched) return dispatch(row, { box: b })
    pub("message.status", row); return fullMsg(row)
  },
  async reject(p: D.Principal, id: string, reason?: string) {
    requireAccount(p, "reject messages"); await requireOut(p, id, ["pending_approval"], "rejected")
    const row = await transition(id, ["pending_approval"], { status: "rejected", error: reason?.trim() ? `Rejected: ${reason.trim().slice(0, 500)}` : "Rejected by reviewer.", decidedBy: p.email || p.userId, decidedAt: new Date() }) ?? conf("Already decided.")
    pub("message.status", row); const b = await loadBox(row.inboxId); if (b) await hook(b, "message.rejected", row, { reason: reason ?? null }); return fullMsg(row)
  },
  /** Claims scheduled messages that are due and sends them. Mail from a paused agent or inbox waits. */
  async processScheduled() {
    const due = await withTransaction(async () => {
      const tx = db(), ids = await tx.select({ id: messages.id }).from(messages).where(and(eq(messages.status, "scheduled"), lte(messages.sendAt, new Date()), sql`not exists (select 1 from ${inboxes} join ${agents} on ${agents.id} = ${inboxes.agentId} where ${inboxes.id} = ${messages.inboxId} and (${agents.sendingPausedAt} is not null or ${agents.status} = 'paused' or ${inboxes.status} = 'paused'))`)).orderBy(asc(messages.sendAt)).limit(20).for("update", { skipLocked: true })
      return ids.length ? tx.update(messages).set({ status: "sending", sendingAt: new Date() }).where(inArray(messages.id, ids.map((r) => r.id))).returning() : []
    })
    for (let i = 0; i < due.length; i += 4) await Promise.all(due.slice(i, i + 4).map(async (r) => { try { await dispatch(r) } catch (e) { if (!(e instanceof Forbidden || e instanceof InvalidRequest || e instanceof NotFound || e instanceof Conflict)) await db().update(messages).set({ status: "failed", error: "Internal error." }).where(eq(messages.id, r.id)).catch(() => {}) } }))
    return due.length
  },
  /** Fails sends a crash left in `sending`. Only one that never reached the transport is safe to send again. */
  async recoverInterrupted() {
    const stuck = await db().update(messages).set({ status: "failed", error: sql`case when ${messages.rfcMessageId} is null then 'Interrupted before delivery; safe to send it again.' else 'Interrupted during delivery; may already have been delivered.' end` }).where(and(eq(messages.status, "sending"), sql`coalesce(${messages.sendingAt}, ${messages.createdAt}) < now() - interval '15 minutes'`)).returning({ id: messages.id, userId: messages.userId, inboxId: messages.inboxId, threadId: messages.threadId })
    for (const r of stuck) pub("message.status", r); return stuck.length
  },
  async wait(p: D.Principal, opts: { inboxId?: string; since?: string; timeout?: number; from?: string; subject?: string }): Promise<D.WaitResultT> {
    const deadline = Date.now() + Math.min(Math.max(opts.timeout ?? 30, 1), 60) * 1000
    const given = opts.since ? new Date(opts.since) : null
    const [since, inbox] = await Promise.all([
      given && Number.isFinite(given.getTime()) ? given.toISOString() : sqlClient<Array<{ now: string }>>`select now() as now`.then(([r]) => r.now),
      opts.inboxId ? agentsService.requireInbox(p, opts.inboxId) : null
    ])
    const like = (v: string) => `%${escLike(v)}%`
    const check = async () => (await sqlClient`select m.*, ${ATTS} from messages m where ${owned(p)} and m.direction = 'inbound' and m.created_at > ${since}
      ${inbox ? sqlClient`and m.inbox_id = ${inbox.id}` : sqlClient``} ${opts.from ? sqlClient`and m.from_address ilike ${like(opts.from)}` : sqlClient``} ${opts.subject ? sqlClient`and m.subject ilike ${like(opts.subject)}` : sqlClient``}
      order by m.created_at asc limit 1`)[0] ?? null
    let changed = false
    let wake: (() => void) | undefined
    const unsub = events.subscribe(p.userId, (ev) => {
      if (ev.type === "message.received" && (!inbox || ev.inboxId === inbox.id)) {
        changed = true
        wake?.()
      }
    })
    try {
      for (;;) {
        changed = false
        const hit = await check()
        if (hit) return { message: toMessage(hit), timedOut: false }
        const remaining = deadline - Date.now()
        if (remaining <= 0) return { message: null, timedOut: true }
        // A delivery during the query may have committed just after its snapshot.
        if (changed) continue
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, Math.min(2000, remaining))
          wake = () => { clearTimeout(timer); resolve() }
        })
        wake = undefined
      }
    } finally { unsub() }
  },
  async listThreads(p: D.Principal, f: { inboxId?: string; agentId?: string; limit?: number; cursor?: string }): Promise<D.ThreadPageT> {
    const limit = Math.min(Math.max(f.limit ?? 25, 1), 100), scope = p.agentId ?? f.agentId, w = ["user_id = $1", "message_count > 0"], args: unknown[] = [p.userId]
    if (f.inboxId) { args.push(f.inboxId); w.push(`inbox_id = $${args.length}`) }
    if (scope) { args.push(scope); w.push(`inbox_id in (select id from inboxes where agent_id = $${args.length})`) }
    const cur = f.cursor ? decCur(f.cursor) : null
    if (cur) { args.push(cur.at, cur.id); w.push(`(last_message_at, id) < ($${args.length - 1}::timestamptz, $${args.length})`) }
    args.push(limit + 1)
    const rows = await sqlClient.unsafe(`select id, inbox_id, subject, snippet, participants, message_count, unread_count, last_message_at, created_at from threads where ${w.join(" and ")} order by last_message_at desc, id desc limit $${args.length}`, args as never[], { prepare: true })
    const page = rows.slice(0, limit); return { threads: page.map(toThread), nextCursor: rows.length > limit ? encCur(page[page.length - 1]!) : null }
  },
  async getThread(p: D.Principal, threadId: string): Promise<D.ThreadWithMessagesT> {
    const visible = sqlClient`t.id = ${threadId} and t.user_id = ${p.userId} and (${p.agentId}::text is null or exists (select 1 from inboxes i where i.id = t.inbox_id and i.agent_id = ${p.agentId}))`
    const [[thread], rows] = await Promise.all([sqlClient`select t.* from threads t where ${visible}`, sqlClient`select m.*, ${ATTS} from messages m where m.thread_id = ${threadId} and exists (select 1 from threads t where ${visible} and t.inbox_id = m.inbox_id and t.user_id = m.user_id) order by m.created_at, m.id`])
    if (!thread) return nf("thread")
    return { ...toThread(thread), messages: rows.map((m) => toMessage(m)) }
  },
  async ingestRaw(raw: Buffer, recipients: ReadonlyArray<string>, verdicts: Verdicts = {}) {
    const parsed = parseMime(raw), targets = await lookupTargets(recipients, { messageId: parsed.messageId, refs: refsOf(parsed) }), inboxIds: string[] = [], seen = new Set<string>()
    for (const r of recipients) { const t = targets.get(r); if (!t || seen.has(t.id)) continue; seen.add(t.id); if (t.status === "active" && t.agentStatus === "active" && await deliver(t, parsed, { verdicts })) inboxIds.push(t.id) }
    return { delivered: inboxIds.length, inboxIds }
  },
  async applyDeliveryEvent(providerId: string, event: "delivered" | "bounced" | "complained", detail: string | null) {
    const [row] = await db().select().from(messages).where(eq(messages.providerMessageId, providerId)).limit(1); if (!row) return
    // Events can arrive out of order: a late delivery never overrides a bounce, nor a bounce a complaint.
    const from: ReadonlyArray<OutboundStatus> = event === "delivered" ? ["sending", "sent"] : event === "bounced" ? ["sending", "sent", "delivered"] : ["sending", "sent", "delivered", "bounced"]
    const [updated, b] = await Promise.all([transition(row.id, from, { status: event, error: event === "delivered" ? row.error : detail }), loadBox(row.inboxId)])
    if (updated) { pub("message.status", row); if (b && event !== "delivered") await reputationService.evaluate(b.agentId) }
    if (b) await hook(b, `message.${event}`, updated ?? row, { detail })
  }
}
