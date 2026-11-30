import { and, asc, count, desc, eq, gt, ilike, inArray, lte, or, sql, type SQL } from "drizzle-orm"
import type * as D from "~/shared/api/domain"
import { Conflict, Forbidden, InvalidRequest, NotFound } from "~/shared/api/errors"
import { formatAddress, parseAddressList, subjectKey, type ParsedAddress } from "~/shared/address"
import { agents, attachments, inboxes, inboxRules, messages, suppressions, threads, usageDaily, user, type Address, type AgentRow, type InboxRow, type MessageRow, type Verdicts } from "../db/schema"
import { env } from "../env"
import { composeMime, escapeHtml, htmlToText, makeSnippet, parseMime, quoteText, type ParsedEmail } from "../mail/compose"
import { attachmentText, extract, isCalendar } from "../mail/extract"
import { analyzeSecurity, senderAuthentication, withholdSensitive, withSenderAuth } from "../mail/security"
import { mailTransport } from "../system-mail"
import { agentsService } from "./Agents"
import { canAccessAgent, conf, currentDb as db, events, forb, inv, iso, newId, nf, requireAccount, serviceTag, sqlClient, thunk, toMessage, toMessageSummary, toThread, useUnique, withTransaction, type AttachmentMetaRow } from "./Db"
import { quotaService, utcMonthStart } from "./Quota"
import { reputationService } from "./Reputation"
import { storage } from "./Storage"
import { webhooksService, type WebhookEvent } from "./Webhooks"

export interface ListFilters { inboxId?: string; agentId?: string; threadId?: string; direction?: "inbound" | "outbound"; folder?: D.FolderT; unread?: "true" | "false"; q?: string; since?: string; limit?: number; cursor?: string }
export type OutboundStatus = "draft" | "scheduled" | "pending_approval" | "rejected" | "sending" | "sent" | "delivered" | "bounced" | "complained" | "failed"
export interface OutgoingInput { from?: string; to?: D.RecipientsT; cc?: D.RecipientsT; bcc?: D.RecipientsT; replyTo?: D.RecipientsT; subject?: string; text?: string; html?: string; attachments?: ReadonlyArray<{ filename: string; contentType?: string; content: string | Buffer }>; headers?: Record<string, string>; labels?: ReadonlyArray<string>; sendAt?: string; idempotencyKey?: string }
interface SendCtx { inbox?: InboxRow; threadId?: string; inReplyTo?: string | null; references?: string[]; idempotencyKey?: string; trustedHeaders?: Record<string, string> }
interface LookupMatch { inbox: InboxRow; agentStatus: string; webhookUrl: string | null; plan: string; receivedThisMonth: number; tag: string | null }

const UNSENT = new Set(["draft", "scheduled", "pending_approval", "rejected"]), NS = "'draft','scheduled','pending_approval','rejected'"
const SUM_SQL = 'id, inbox_id, thread_id, direction, status, from_name, from_address, "to", cc, subject, snippet, extracted, security, send_at, held_reason, labels, is_read, is_starred, is_archived, is_spam, attachment_count, created_at'
const ATT_JSON = `case when m.attachment_count = 0 then '[]'::json else coalesce((select json_agg(json_build_object('id', a.id, 'filename', a.filename, 'contentType', a.content_type, 'size', a.size, 'inline', a.inline, 'contentId', a.content_id, 'extractedText', a.extracted_text)) from attachments a where a.message_id = m.id), '[]'::json) end`
const GET_MSG_SQL = `select m.*, ${ATT_JSON} as atts from messages m where m.id = $1 and m.user_id = $2 and ($3::text is null or exists (select 1 from inboxes i where i.id = m.inbox_id and i.agent_id = $3)) limit 1`
const GET_THR_SQL = `select t.*, coalesce((select json_agg(to_jsonb(m) || jsonb_build_object('atts', ${ATT_JSON}) order by m.created_at asc) from messages m where m.thread_id = t.id), '[]'::json) as msgs from threads t where t.id = $1 and t.user_id = $2 and ($3::text is null or exists (select 1 from inboxes i where i.id = t.inbox_id and i.agent_id = $3)) limit 1`
const RESERVED_HDR = new Set("from,sender,to,cc,bcc,reply-to,subject,date,message-id,in-reply-to,references,return-path,received,dkim-signature,authentication-results,mime-version,content-type,content-transfer-encoding,content-disposition,x-mailer,x-agmx-forward-hops,x-ses-configuration-set".split(","))
const FOLDER_W: Record<string, string> = { inbox: `direction = 'inbound' and is_archived = false and is_spam = false and status not in (${NS})`, sent: `direction = 'outbound' and status not in (${NS})`, drafts: `status = 'draft'`, scheduled: `status = 'scheduled'`, pending: `status in ('pending_approval','rejected')`, starred: `is_starred = true and status not in (${NS})`, archived: `is_archived = true and status not in (${NS})`, spam: `is_spam = true and status not in (${NS})`, all: `status not in (${NS})` }

const bLen = (s?: string | null) => Buffer.byteLength(s ?? ""), normA = (l: Address[]) => l.map((a) => ({ name: a.name ?? null, address: a.address }))
const encCur = (r: any) => Buffer.from(`${iso(r.createdAt ?? r.created_at ?? r.lastMessageAt ?? r.last_message_at)}|${r.id}`).toString("base64url")
const decCur = (c: string) => { const [ts, id] = Buffer.from(c, "base64url").toString("utf8").split("|"), d = new Date(ts ?? ""); return id && !Number.isNaN(d.getTime()) ? { at: d.toISOString(), id } : null }
const escLike = (v: string) => v.replace(/[\\%_]/g, "\\$&"), cleanSubj = (s?: string) => (s ?? "").replace(/[\r\n]+/g, " ").trim()
const hasBytes = (r: { content: Buffer | null; storageKey: string | null }) => r.content !== null || r.storageKey !== null
const scopeCond = (p: D.Principal): SQL => p.agentId ? and(eq(messages.userId, p.userId), inArray(messages.inboxId, sql`(select ${inboxes.id} from ${inboxes} where ${inboxes.agentId} = ${p.agentId})`))! : eq(messages.userId, p.userId)
const canSendErr = (i: InboxRow, a: AgentRow) => a.sendingPausedAt ? `Sending is paused for ${a.name}: ${a.sendingPausedReason ?? "paused."}` : i.status !== "active" || a.status !== "active" ? (i.status === "closed" ? `${i.address} is closed.` : `${i.address} is paused.`) : null
const assertCanSend = (i: InboxRow, a: AgentRow) => { const m = canSendErr(i, a); if (m) forb(m) }
const pub = (type: "message.received" | "message.sent" | "message.updated" | "message.deleted" | "message.status", r: { userId: string; inboxId: string; id: string; threadId: string }) => events.publish({ type, userId: r.userId, inboxId: r.inboxId, messageId: r.id, threadId: r.threadId })
const loadAtts = (ids: ReadonlyArray<string>): Promise<AttachmentMetaRow[]> => ids.length ? db().select({ id: attachments.id, messageId: attachments.messageId, filename: attachments.filename, contentType: attachments.contentType, size: attachments.size, contentId: attachments.contentId, inline: attachments.inline, extractedText: attachments.extractedText }).from(attachments).where(inArray(attachments.messageId, [...ids])) : Promise.resolve([])
const loadAttFiles = async (mid: string, n: number) => !n ? [] : Promise.all((await db().select({ filename: attachments.filename, contentType: attachments.contentType, content: attachments.content, storageKey: attachments.storageKey }).from(attachments).where(eq(attachments.messageId, mid))).filter(hasBytes).map(async (f) => ({ filename: f.filename, contentType: f.contentType, content: f.content ?? await storage.get(f.storageKey!) })))
const fullMsg = async (r: MessageRow, known?: ReadonlyArray<AttachmentMetaRow>): Promise<D.MessageT> => toMessage(r, known ?? (r.attachmentCount ? await loadAtts([r.id]) : []))
const loadInboxAgent = async (inboxId: string) => (await db().select({ inbox: inboxes, agent: agents, plan: user.plan }).from(inboxes).innerJoin(agents, eq(agents.id, inboxes.agentId)).innerJoin(user, eq(user.id, inboxes.userId)).where(eq(inboxes.id, inboxId)).limit(1))[0] ?? null
const hook = (ib: Pick<InboxRow, "id" | "address" | "agentId" | "userId">, url: string | null, ev: WebhookEvent, row: MessageRow, extra?: Record<string, unknown>, n?: number) => webhooksService.enqueue(ib.agentId, ev, { inbox: { id: ib.id, address: ib.address }, message: toMessageSummary(row, n), ...extra }, undefined, { url, userId: ib.userId })
const requireMsg = async (p: D.Principal, id: string): Promise<MessageRow> => (await db().select().from(messages).where(and(eq(messages.id, id), scopeCond(p))).limit(1))[0] ?? nf("message")
const requireOut = async (p: D.Principal, id: string, st: ReadonlyArray<OutboundStatus>, what: string) => { const r = await requireMsg(p, id); if (r.direction !== "outbound" || !st.includes(r.status as OutboundStatus)) conf(`Message is ${r.status.replace("_", " ")}, can't be ${what}.`); return r }
const setMsg = (id: string, set: Partial<typeof messages.$inferInsert>) => db().update(messages).set(set).where(eq(messages.id, id))
const transition = async (id: string, from: ReadonlyArray<OutboundStatus>, set: Partial<typeof messages.$inferInsert>) => (await db().update(messages).set(set).where(and(eq(messages.id, id), inArray(messages.status, [...from]))).returning())[0] ?? null
const getInbox = async (id: string) => (await db().select().from(inboxes).where(eq(inboxes.id, id)).limit(1))[0]

const refreshThread = async (tid: string) => {
  const d = db(), all = await d.select({ status: messages.status, direction: messages.direction, isRead: messages.isRead, isSpam: messages.isSpam, fromAddress: messages.fromAddress, fromName: messages.fromName, to: messages.to, snippet: messages.snippet, createdAt: messages.createdAt }).from(messages).where(eq(messages.threadId, tid)).orderBy(asc(messages.createdAt))
  if (!all.length) return void (await d.delete(threads).where(eq(threads.id, tid)))
  const rows = all.filter((r) => !UNSENT.has(r.status))
  if (!rows.length) return void (await d.update(threads).set({ messageCount: 0, unreadCount: 0 }).where(eq(threads.id, tid)))
  const parts = new Map<string, Address>(); let unreadCount = 0
  for (const r of rows) { if (r.direction === "inbound" && !r.isRead && !r.isSpam) unreadCount++; parts.set(r.fromAddress, { name: r.fromName, address: r.fromAddress }); for (const t of r.to) if (!parts.has(t.address)) parts.set(t.address, t) }
  const last = rows[rows.length - 1]!
  await d.update(threads).set({ messageCount: rows.length, unreadCount, snippet: last.snippet, lastMessageAt: last.createdAt, participants: [...parts.values()].slice(0, 20) }).where(eq(threads.id, tid))
}

const prepareAtts = async (uid: string, mid: string, files: ReadonlyArray<{ filename: string; contentType: string; content: Buffer; contentId?: string | null; inline?: boolean; extractedText?: string | null; quarantined?: boolean }>) => {
  if (!files.length) return { rows: [] as (typeof attachments.$inferInsert)[], cleanup: async () => {} }
  const rows = await Promise.all(files.map(async (f) => { const id = newId("att"), storageKey = f.quarantined ? null : await storage.put(`attachments/${uid}/${mid}/${id}`, f.content, f.contentType); return { id, userId: uid, messageId: mid, filename: f.filename, contentType: f.contentType, size: f.content.byteLength, contentId: f.contentId ?? null, inline: f.inline ?? false, content: storageKey || f.quarantined ? null : f.content, storageKey, extractedText: f.extractedText ?? null } }))
  return { rows, cleanup: () => storage.remove(rows.flatMap((r) => (r.storageKey ? [r.storageKey] : []))) }
}
const decodeFiles = (list: OutgoingInput["attachments"]) => (list ?? []).map((a) => {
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
const parseRecipients = (i: Pick<OutgoingInput, "to" | "cc" | "bcc" | "replyTo">) => {
  const to = parseAddressList(i.to), cc = parseAddressList(i.cc), bcc = parseAddressList(i.bcc), replyTo = parseAddressList(i.replyTo)
  const bad = [...to.invalid, ...cc.invalid, ...bcc.invalid, ...replyTo.invalid]
  if (bad.length) inv(`Invalid address: ${bad.join(", ")}`, "to")
  return { to: to.valid, cc: cc.valid, bcc: bcc.valid, replyTo: replyTo.valid }
}
const suppressedAmong = (addrs: ReadonlyArray<string>) => addrs.length ? db().select({ address: suppressions.address, reason: suppressions.reason }).from(suppressions).where(inArray(sql`lower(${suppressions.address})`, [...addrs])) : Promise.resolve([])
const assertSendable = async (r: { to: ParsedAddress[]; cc: ParsedAddress[]; bcc: ParsedAddress[] }, body: { text: string | null; html: string | null; attachmentCount: number }) => {
  const all = [...r.to, ...r.cc, ...r.bcc]
  if (!all.length) inv("Add a recipient.", "to")
  if (all.length > 50) inv("Max 50 recipients.", "to")
  if (!body.text?.trim() && !body.html?.trim() && !body.attachmentCount) inv("Provide text, html or an attachment.", "text")
  const sup = await suppressedAmong(all.map((a) => a.address))
  if (sup.length) inv(`Suppressed: ${sup.map((s) => `${s.address} (${s.reason})`).join(", ")}`, "to")
  return all
}
const approvalReason = async (p: D.Principal, agent: AgentRow, inbox: InboxRow, recips: ReadonlyArray<string>, hasAtts: boolean) => {
  if (p.kind !== "agent_key") return null
  if (agent.sendPolicy === "all") return "This agent's send policy requires approval for every message."
  if (agent.approveAttachments && hasAtts) return "Requires approval for attachments."
  if (agent.sendPolicy === "first_contact") for (const a of recips) {
    const hit = await db().select({ id: messages.id }).from(messages).where(and(eq(messages.inboxId, inbox.id), or(and(eq(messages.direction, "inbound"), eq(messages.fromAddress, a)), and(eq(messages.direction, "outbound"), inArray(messages.status, ["sent", "delivered"]), or(sql`${messages.to} @> ${JSON.stringify([{ address: a }])}::jsonb`, sql`${messages.cc} @> ${JSON.stringify([{ address: a }])}::jsonb`, sql`${messages.bcc} @> ${JSON.stringify([{ address: a }])}::jsonb`))))).limit(1)
    if (!hit.length) return `${a} hasn't exchanged mail with ${inbox.address} before.`
  }
  return null
}
const canSeeMsg = async (p: D.Principal, r: MessageRow) => r.userId === p.userId && (!p.agentId || (await db().select({ agentId: inboxes.agentId }).from(inboxes).where(eq(inboxes.id, r.inboxId)).limit(1))[0]?.agentId === p.agentId)
const resolveSender = async (p: D.Principal, from?: string): Promise<InboxRow> => {
  if (from) return agentsService.requireInbox(p, (/<([^>]+)>/.exec(from)?.[1] ?? from).trim())
  if (p.agentId) { const rows = await db().select().from(inboxes).where(eq(inboxes.agentId, p.agentId)).limit(2); if (rows.length === 1) return rows[0]!; if (!rows.length) inv("Agent has no inbox.", "from") }
  return inv("`from` is required.", "from")
}

const resolveThread = async (inbox: InboxRow, parsed: ParsedEmail, init?: { snippet: string; participants: Address[]; unread: number; now: Date }) => {
  const d = db(), ids = [...new Set([parsed.inReplyTo, ...parsed.references].filter((x): x is string => Boolean(x)))]
  if (ids.length) {
    const pids = ids.map((id) => /^<([^@>]+)@[a-z0-9.-]*amazonses\.com>$/i.exec(id)?.[1] ?? null).filter((x): x is string => Boolean(x))
    const [m] = await d.select({ threadId: messages.threadId }).from(messages).where(and(eq(messages.inboxId, inbox.id), or(inArray(messages.rfcMessageId, ids), inArray(messages.altMessageId, ids), pids.length ? inArray(messages.providerMessageId, pids) : undefined))).orderBy(desc(messages.createdAt)).limit(1)
    if (m) return { threadId: m.threadId, created: false }
  }
  const key = subjectKey(parsed.subject)
  if (key && key !== parsed.subject.trim().toLowerCase()) {
    const hit = (await d.select().from(threads).where(and(eq(threads.inboxId, inbox.id), gt(threads.lastMessageAt, new Date(Date.now() - 30 * 86_400_000)))).orderBy(desc(threads.lastMessageAt)).limit(50)).find((t) => subjectKey(t.subject) === key && t.participants.some((p) => p.address === parsed.from.address))
    if (hit) return { threadId: hit.id, created: false }
  }
  const id = newId("thr")
  await d.insert(threads).values({ id, userId: inbox.userId, inboxId: inbox.id, subject: parsed.subject, ...(init ? { snippet: init.snippet, participants: init.participants, messageCount: 1, unreadCount: init.unread, lastMessageAt: init.now } : {}) })
  return { threadId: id, created: true }
}

const lookupInboxesBatch = async (addrs: ReadonlyArray<string>): Promise<Map<string, LookupMatch>> => {
  const parsed: Array<{ raw: string; base: string; tag: string | null }> = [], out = new Map<string, LookupMatch>()
  for (const raw of addrs) { const lo = raw.toLowerCase(), at = lo.lastIndexOf("@"); if (at <= 0) continue; const l = lo.slice(0, at), pl = l.indexOf("+"); parsed.push({ raw, base: `${pl >= 0 ? l.slice(0, pl) : l}@${lo.slice(at + 1)}`, tag: pl >= 0 ? l.slice(pl + 1) : null }) }
  if (!parsed.length) return out
  const rows = await db().select({ inbox: inboxes, agentStatus: agents.status, webhookUrl: agents.webhookUrl, plan: user.plan, receivedThisMonth: sql<number>`coalesce((select sum(received)::int from ${usageDaily} where user_id = ${inboxes.userId} and day >= ${utcMonthStart()}), 0)` })
    .from(inboxes).innerJoin(agents, eq(agents.id, inboxes.agentId)).innerJoin(user, eq(user.id, inboxes.userId)).where(inArray(inboxes.address, [...new Set(parsed.map((p) => p.base))]))
  const byAddr = new Map(rows.map((r) => [r.inbox.address, r]))
  for (const p of parsed) { const h = byAddr.get(p.base); if (h) out.set(p.raw, { ...h, tag: p.tag }) }
  return out
}

const evaluateRules = async (inbox: InboxRow, parsed: ParsedEmail) => {
  const rules = await db().select().from(inboxRules).where(and(eq(inboxRules.inboxId, inbox.id), eq(inboxRules.enabled, true))).orderBy(asc(inboxRules.position), asc(inboxRules.createdAt))
  if (!rules.length) return { accept: true, labels: [] as string[], forwards: [] as string[], webhooks: [] as string[] }
  const sender = parsed.from.address.toLowerCase(), dom = sender.split("@")[1] ?? "", subj = parsed.subject.toLowerCase()
  const hit = (r: (typeof rules)[number]) => r.field === "sender" ? sender === r.value : r.field === "domain" ? dom === r.value || dom.endsWith(`.${r.value}`) : subj.includes(r.value.toLowerCase())
  const dec = rules.find((r) => (r.action === "allow" || r.action === "block") && hit(r))?.action ?? null, acting = rules.filter(hit), pick = (a: string) => acting.filter((r) => r.action === a && r.target).map((r) => r.target!)
  return { accept: dec === "allow" || (dec === null && !rules.some((r) => r.action === "allow")), labels: pick("label"), forwards: pick("forward"), webhooks: pick("webhook") }
}

const deliverToInbox = async (match: LookupMatch, parsed: ParsedEmail, opts: { verdicts: Verdicts; internal?: boolean }) => {
  const { inbox } = match, d = db()
  if (inbox.expiresAt && inbox.expiresAt.getTime() < Date.now()) return null
  const inCount = () => d.select({ n: count() }).from(messages).where(and(eq(messages.inboxId, inbox.id), eq(messages.direction, "inbound"))).then((r) => r[0]?.n ?? 0)
  if (inbox.maxMessages !== null && (await inCount()) >= inbox.maxMessages) return null
  if (parsed.messageId) { const [dup] = await d.select({ id: messages.id }).from(messages).where(and(eq(messages.rfcMessageId, parsed.messageId), eq(messages.inboxId, inbox.id), eq(messages.direction, "inbound"))).limit(1); if (dup) return dup.id }
  const ruling = await evaluateRules(inbox, parsed); if (!ruling.accept) return null
  if (!(await quotaService.admitInbound(inbox.userId, parsed.sizeBytes, { plan: match.plan, receivedThisMonth: match.receivedThisMonth })).ok) { await quotaService.recordDropped(inbox.userId, 1); return null }

  const messageId = newId("msg"), hasVirus = opts.verdicts.virus?.toUpperCase() === "FAIL", isSpam = opts.verdicts.spam?.toUpperCase() === "FAIL" || hasVirus
  const scan = analyzeSecurity(parsed.subject, parsed.text, parsed.html), sender = senderAuthentication(opts.verdicts, opts.internal ?? false)
  scan.security = withSenderAuth(scan.security, sender, hasVirus)
  const calendars = hasVirus ? [] : parsed.attachments.filter((a) => isCalendar(a.contentType, a.filename)).map((a) => a.content.toString("utf8"))
  const files = hasVirus ? parsed.attachments.map((a) => ({ ...a, extractedText: null, quarantined: true })) : await Promise.all(parsed.attachments.map(async (a) => ({ ...a, extractedText: await attachmentText(a.contentType, a.filename, a.content) })))
  const rawEx = extract(parsed.subject, scan.safeText, scan.visibleHtml, { calendars, merchant: parsed.from.name || parsed.from.address.split("@")[1] || null })
  const prepared = await prepareAtts(inbox.userId, messageId, files), snippet = makeSnippet(scan.safeText, null), now = new Date()

  let inserted: MessageRow
  try {
    inserted = await withTransaction(async () => {
      const tx = db(), { threadId, created } = await resolveThread(inbox, parsed, { snippet, participants: [parsed.from, ...parsed.to.filter((t) => t.address !== parsed.from.address)].slice(0, 20), unread: isSpam ? 0 : 1, now })
      const [row] = await tx.insert(messages).values({ id: messageId, userId: inbox.userId, inboxId: inbox.id, threadId, direction: "inbound", status: "received", rfcMessageId: parsed.messageId, inReplyTo: parsed.inReplyTo, references: parsed.references, fromAddress: parsed.from.address, fromName: parsed.from.name ?? null, to: parsed.to, cc: parsed.cc, replyTo: parsed.replyTo, subject: parsed.subject, text: parsed.text, html: parsed.html, snippet, headers: parsed.headers, extracted: sender === "failed" ? withholdSensitive(rawEx) : rawEx, security: scan.security, safeText: scan.safeText, verdicts: opts.verdicts, labels: [...new Set([...(match.tag ? [match.tag] : []), ...ruling.labels])], isSpam, sizeBytes: parsed.sizeBytes, createdAt: now }).returning()
      if (prepared.rows.length) await tx.insert(attachments).values(prepared.rows)
      if (!created) await refreshThread(threadId)
      await tx.update(inboxes).set({ lastMessageAt: now }).where(eq(inboxes.id, inbox.id))
      await quotaService.recordReceived(inbox.userId, 1)
      return row!
    })
  } catch (e) { await prepared.cleanup().catch(() => {}); throw e }

  pub("message.received", inserted)
  if (!isSpam) await hook(inbox, match.webhookUrl, "message.received", inserted, undefined, parsed.attachments.length)
  for (const url of ruling.webhooks) await webhooksService.enqueue(inbox.agentId, "message.received", { inbox: { id: inbox.id, address: inbox.address }, message: toMessageSummary(inserted, parsed.attachments.length) }, url, { url: match.webhookUrl, userId: inbox.userId })
  for (const to of ruling.forwards) void mailService.forwardCopy(messageId, to).catch(() => {})
  if (inbox.maxMessages !== null && (await inCount()) >= inbox.maxMessages) await d.update(inboxes).set({ status: "closed" }).where(eq(inboxes.id, inbox.id))
  return messageId
}

const forwardContent = async (o: MessageRow) => {
  const files = await loadAttFiles(o.id, o.attachmentCount), hdr = `---------- Forwarded message ---------\nFrom: ${formatAddress({ name: o.fromName, address: o.fromAddress })}\nDate: ${o.createdAt.toUTCString()}\nSubject: ${o.subject}\nTo: ${o.to.map(formatAddress).join(", ")}`
  return { subject: /^fwd?:/i.test(o.subject) ? o.subject : `Fwd: ${o.subject}`, files, text: `\n\n${hdr}\n\n${o.safeText ?? o.text ?? (o.html ? htmlToText(o.html) : "")}`, html: (note?: string) => o.html ? `${note ? `<p>${escapeHtml(note).replace(/\n/g, "<br>")}</p>` : ""}<div style="color:#666;white-space:pre-line">${escapeHtml(hdr)}</div><br>${o.html}` : undefined }
}
const replyCtx = async (p: D.Principal, id: string, replyAll: boolean) => {
  const o = await requireMsg(p, id), inbox = await getInbox(o.inboxId) ?? nf("inbox")
  const primary: Address[] = o.direction === "inbound" ? (o.replyTo.length ? o.replyTo : [{ name: o.fromName, address: o.fromAddress }]) : o.to
  const pset = new Set(primary.map((a) => a.address)), cc = replyAll ? [...o.to, ...o.cc].filter((a) => a.address !== inbox.address && !pset.has(a.address)) : []
  return { o, to: primary.map(formatAddress), cc: cc.map(formatAddress), subject: /^re:/i.test(o.subject) ? o.subject : `Re: ${o.subject}`, ctx: { inbox, threadId: o.threadId, inReplyTo: o.rfcMessageId, references: [...o.references, ...(o.rfcMessageId ? [o.rfcMessageId] : [])].slice(-20) } satisfies SendCtx }
}

const createOutbound = async (p: D.Principal, input: OutgoingInput, ctx: SendCtx, mode: "send" | "draft") => {
  const inbox = ctx.inbox ?? (await resolveSender(p, input.from))
  if (!canAccessAgent(p, inbox.agentId)) nf("inbox")
  const [ap] = await db().select({ agent: agents, plan: user.plan }).from(agents).innerJoin(user, eq(user.id, agents.userId)).where(eq(agents.id, inbox.agentId)).limit(1)
  const agent = ap!.agent; if (mode === "send") assertCanSend(inbox, agent)
  const recips = parseRecipients(input), files = decodeFiles(input.attachments), subject = cleanSubj(input.subject)
  const text = input.text ?? (input.html ? htmlToText(input.html) : null), sendAt = parseSendAt(input.sendAt), headers = cleanHeaders(input.headers, ctx.trustedHeaders)
  if (files.length > 25) inv("At most 25 attachments.", "attachments")
  const bytes = files.reduce((n, f) => n + f.content.byteLength, bLen(text) + bLen(input.html))
  await quotaService.checkMessageSize(inbox.userId, bytes, ap!.plan)

  let status: OutboundStatus = "draft", heldReason: string | null = null
  if (mode === "send") {
    const all = await assertSendable(recips, { text, html: input.html ?? null, attachmentCount: files.length })
    heldReason = await approvalReason(p, agent, inbox, all.map((a) => a.address), files.length > 0)
    status = heldReason ? "pending_approval" : sendAt ? "scheduled" : "sending"
  }
  const messageId = newId("msg"), prepared = await prepareAtts(inbox.userId, messageId, files), snippet = makeSnippet(text, input.html), now = new Date()
  let row: MessageRow | null
  try {
    row = await withTransaction(async () => {
      const tx = db(), threadId = ctx.threadId ?? newId("thr")
      if (!ctx.threadId) await tx.insert(threads).values({ id: threadId, userId: inbox.userId, inboxId: inbox.id, subject, ...(status === "sending" ? { snippet, participants: [{ name: inbox.displayName, address: inbox.address }, ...recips.to].slice(0, 20), messageCount: 1, unreadCount: 0, lastMessageAt: now } : {}) })
      const ins = (d: ReturnType<typeof db>) => d.insert(messages).values({ id: messageId, userId: inbox.userId, inboxId: inbox.id, threadId, direction: "outbound", status, inReplyTo: ctx.inReplyTo ?? null, references: ctx.references ?? [], fromAddress: inbox.address, fromName: inbox.displayName, ...recips, subject, text, html: input.html ?? null, snippet, headers, labels: [...(input.labels ?? [])], isRead: true, sendAt, sendingAt: status === "sending" ? now : null, heldReason, idempotencyKey: ctx.idempotencyKey ?? null, sizeBytes: bytes, createdAt: now }).returning()
      const inserted = ctx.idempotencyKey ? await useUnique(ins) : await ins(tx)
      if (!inserted) { if (!ctx.threadId) await tx.delete(threads).where(eq(threads.id, threadId)); return null }
      if (prepared.rows.length) await tx.insert(attachments).values(prepared.rows)
      if (ctx.threadId) await refreshThread(threadId)
      return inserted[0]!
    })
  } catch (e) { await prepared.cleanup().catch(() => {}); throw e }
  if (!row) {
    await prepared.cleanup().catch(() => {})
    const [ex] = await db().select().from(messages).where(and(eq(messages.userId, inbox.userId), eq(messages.idempotencyKey, ctx.idempotencyKey!))).limit(1)
    if (!ex || !(await canSeeMsg(p, ex))) conf("Idempotency key already used.")
    return { row: ex!, heldReason: null, created: false, inbox, agent, plan: ap!.plan, files, attRows: undefined as AttachmentMetaRow[] | undefined, newThread: false }
  }
  return { row, heldReason, created: true, inbox, agent, plan: ap!.plan, files, attRows: prepared.rows as AttachmentMetaRow[], newThread: !ctx.threadId }
}

const dispatch = async (row: MessageRow, pre?: { inbox: InboxRow; agent: AgentRow; plan: string; files: Array<{ filename: string; contentType: string; content: Buffer }>; attRows?: AttachmentMetaRow[]; skipSuppress?: boolean; newThread?: boolean }): Promise<D.MessageT> => {
  const fail = async (msg: string, refund = 0) => { await setMsg(row.id, { status: "failed", error: msg }); if (refund) await quotaService.refundSends(row.userId, refund); pub("message.status", row) }
  let inbox: InboxRow, sender: AgentRow, plan = pre?.plan
  if (pre) { inbox = pre.inbox; sender = pre.agent } else {
    const res = await loadInboxAgent(row.inboxId) ?? nf("inbox"); inbox = res.inbox; sender = res.agent; plan = res.plan
    const err = canSendErr(inbox, sender); if (err) { await fail(err); forb(err) }
  }
  const all = [...row.to, ...row.cc, ...row.bcc]
  if (!pre?.skipSuppress) { const sup = await suppressedAmong(all.map((a) => a.address)); if (sup.length) { const m = `Suppressed: ${sup.map((s) => `${s.address} (${s.reason})`).join(", ")}`; await fail(m); inv(m, "to") } }
  const files = pre ? pre.files : await loadAttFiles(row.id, row.attachmentCount), rfcId = `<${newId("msg").replace("msg_", "")}@${inbox.domain}>`, fromAddr: ParsedAddress = { name: inbox.displayName, address: inbox.address }
  const localMatches = await lookupInboxesBatch(all.map((a) => a.address)), local: string[] = [], external: string[] = []
  for (const r of all) (localMatches.has(r.address) ? local : external).push(r.address)
  const raw = external.length ? await composeMime({ from: fromAddr, to: normA(row.to), cc: normA(row.cc), bcc: [], replyTo: normA(row.replyTo), subject: row.subject, text: row.text, html: row.html, messageId: rfcId, inReplyTo: row.inReplyTo, references: row.references, headers: row.headers, attachments: files }) : null
  const sizeBytes = raw ? raw.byteLength : files.reduce((n, f) => n + f.content.byteLength, bLen(row.text) + bLen(row.html) + 256)
  try { await quotaService.checkMessageSize(inbox.userId, sizeBytes, plan) } catch (e) { await fail(e instanceof Error ? e.message : String(e)); throw e }
  try { await withTransaction(async () => { await quotaService.reserveSends(inbox.userId, all.length); await setMsg(row.id, { rfcMessageId: rfcId, sizeBytes, error: null }) }) } catch (e) { await fail(e instanceof Error ? e.message : String(e)); throw e }

  let providerId: string | null = null
  if (external.length && raw) { try { providerId = (await mailTransport.send({ from: formatAddress(fromAddr), recipients: external, raw })).providerMessageId } catch (e) { await fail(e instanceof Error ? e.message : String(e), all.length); throw e } }
  if (local.length) {
    const parsedLocal: ParsedEmail = { from: fromAddr, to: row.to, cc: row.cc, replyTo: row.replyTo, subject: row.subject, text: row.text, html: row.html, messageId: rfcId, inReplyTo: row.inReplyTo, references: row.references, headers: Object.fromEntries(Object.entries(row.headers).map(([k, v]) => [k.toLowerCase(), v])), attachments: files.map((f) => ({ ...f, contentId: null, inline: false })), sizeBytes }, seen = new Set<string>()
    for (const addr of local) { const m = localMatches.get(addr); if (!m || seen.has(m.inbox.id)) continue; seen.add(m.inbox.id); if (m.inbox.status === "active" && m.agentStatus === "active") await deliverToInbox(m, parsedLocal, { verdicts: {}, internal: true }) }
  }
  const usedSes = mailTransport.name === "ses" && providerId !== null, now = new Date(), sesDom = env.aws.region === "us-east-1" ? "email.amazonses.com" : `${env.aws.region}.amazonses.com`
  const [sent] = await setMsg(row.id, { status: "sent", providerMessageId: providerId, rfcMessageId: usedSes ? `<${providerId}@${sesDom}>` : rfcId, altMessageId: usedSes ? rfcId : null, createdAt: now }).returning()
  if (pre?.newThread) await sqlClient`with t as (update threads set last_message_at = ${now.toISOString()}::timestamptz where id = ${row.threadId}) update inboxes set last_message_at = ${now.toISOString()}::timestamptz where id = ${inbox.id}`
  else await Promise.all([refreshThread(row.threadId), db().update(inboxes).set({ lastMessageAt: now }).where(eq(inboxes.id, inbox.id))])
  pub("message.sent", row); await hook(inbox, sender.webhookUrl, "message.sent", sent!, undefined, files.length)
  return fullMsg(sent!, pre?.attRows)
}

const sendInternal = async (p: D.Principal, input: OutgoingInput, ctx: SendCtx = {}): Promise<D.MessageT> => {
  if (ctx.idempotencyKey) {
    if (ctx.idempotencyKey.length > 200) inv("Idempotency key max 200 chars.", "idempotencyKey")
    const [ex] = await db().select().from(messages).where(and(eq(messages.userId, p.userId), eq(messages.idempotencyKey, ctx.idempotencyKey))).limit(1)
    if (ex) { if (!(await canSeeMsg(p, ex))) conf("Idempotency key already used."); return fullMsg(ex) }
  }
  const out = await createOutbound(p, input, ctx, "send")
  if (!out.created) return fullMsg(out.row)
  if (out.row.status === "sending") return dispatch(out.row, { inbox: out.inbox, agent: out.agent, plan: out.plan, files: out.files, attRows: out.attRows, skipSuppress: true, newThread: out.newThread })
  pub("message.status", out.row)
  if (out.heldReason) await hook(out.inbox, out.agent.webhookUrl, "message.held", out.row, { reason: out.heldReason })
  return fullMsg(out.row, out.attRows)
}

export const mailService = {
  async list(p: D.Principal, f: ListFilters): Promise<D.MessagePageT> {
    const limit = Math.min(Math.max(f.limit ?? 25, 1), 100), w = ["user_id = $1"], args: any[] = [p.userId]
    const add = (expr: string, val?: any) => { if (val !== undefined) args.push(val); w.push(expr.replace("?", `$${args.length}`)) }
    if (p.agentId) add("inbox_id in (select id from inboxes where agent_id = ?)", p.agentId)
    if (f.inboxId) { let id = f.inboxId; if (id.includes("@")) { try { id = (await agentsService.requireInbox(p, id)).id } catch { id = "none" } }; add("inbox_id = ?", id) }
    if (f.agentId) add("inbox_id in (select id from inboxes where agent_id = ?)", f.agentId)
    if (f.threadId) add("thread_id = ?", f.threadId)
    if (f.direction) add("direction = ?", f.direction)
    w.push(FOLDER_W[f.folder ?? "all"]!)
    if (f.unread) add("is_read = ?", f.unread === "false")
    if (f.since) { const s = new Date(f.since); if (!Number.isNaN(s.getTime())) add("created_at > ?::timestamptz", s.toISOString()) }
    if (f.q?.trim()) add("search_text ilike ?", `%${escLike(f.q.trim())}%`)
    const cur = f.cursor ? decCur(f.cursor) : null
    if (cur) { args.push(cur.at, cur.id); w.push(`(created_at < $${args.length - 1}::timestamptz or (created_at = $${args.length - 1}::timestamptz and id < $${args.length}))`) }
    args.push(limit + 1)
    const fast = !f.inboxId && !f.agentId && !f.threadId && !f.direction && !f.folder && !f.unread && !f.since && !f.cursor
    const rows = await sqlClient.unsafe(`select ${SUM_SQL} from messages where ${w.join(" and ")} order by created_at desc, id desc limit $${args.length}`, args, { prepare: fast })
    const page = rows.slice(0, limit)
    return { messages: page.map((r: any) => toMessageSummary(r)), nextCursor: rows.length > limit ? encCur(page[page.length - 1]!) : null }
  },
  async get(p: D.Principal, id: string, markRead = false): Promise<D.MessageT> {
    if (!markRead) { const [row] = await sqlClient.unsafe(GET_MSG_SQL, [id, p.userId, p.agentId], { prepare: true }); return row ? toMessage(row) : nf("message") }
    let row = await requireMsg(p, id)
    if (!row.isRead) { row = (await setMsg(row.id, { isRead: true }).returning())[0]!; await refreshThread(row.threadId); pub("message.updated", row) }
    return fullMsg(row)
  },
  async update(p: D.Principal, id: string, patch: D.UpdateMessagePayloadT): Promise<D.MessageSummaryT> {
    const row = await requireMsg(p, id), set: Partial<typeof messages.$inferInsert> = {}
    for (const k of ["isRead", "isStarred", "isArchived", "isSpam"] as const) if (patch[k] !== undefined) set[k] = patch[k]
    if (patch.labels !== undefined) set.labels = [...new Set(patch.labels.map((l) => l.trim().toLowerCase()).filter(Boolean))].slice(0, 20)
    const updated = Object.keys(set).length ? (await setMsg(row.id, set).returning())[0]! : row
    await refreshThread(row.threadId); pub("message.updated", row); return toMessageSummary(updated)
  },
  async remove(p: D.Principal, id: string) { const r = await requireMsg(p, id); await db().delete(messages).where(eq(messages.id, r.id)); await refreshThread(r.threadId); pub("message.deleted", r) },
  async attachment(p: D.Principal, mid: string, aid: string) {
    await requireMsg(p, mid)
    const r = (await db().select({ filename: attachments.filename, contentType: attachments.contentType, content: attachments.content, storageKey: attachments.storageKey }).from(attachments).where(and(eq(attachments.id, aid), eq(attachments.messageId, mid))).limit(1))[0] ?? nf("attachment")
    if (!hasBytes(r)) throw new NotFound({ message: "Attachment quarantined as malware.", resource: "attachment" })
    return r
  },
  send: (p: D.Principal, input: OutgoingInput, ik?: string) => sendInternal(p, input, { idempotencyKey: ik ?? input.idempotencyKey }),
  async reply(p: D.Principal, id: string, input: D.ReplyPayloadT, ik?: string) {
    const { o, to, cc, subject, ctx } = await replyCtx(p, id, Boolean(input.replyAll)), hdr = `On ${o.createdAt.toUTCString()}, ${formatAddress({ name: o.fromName, address: o.fromAddress })} wrote:`
    const html = input.html ? `${input.html}<br><div style="color:#666">${escapeHtml(hdr)}</div><blockquote style="margin:0 0 0 .8ex;border-left:1px solid #ccc;padding-left:1ex">${o.html ?? escapeHtml(o.text ?? "").replace(/\n/g, "<br>")}</blockquote>` : undefined
    return sendInternal(p, { to, cc, subject, text: `${input.text ?? (input.html ? htmlToText(input.html) : "")}${quoteText(hdr, o.safeText ?? o.text ?? (o.html ? htmlToText(o.html) : ""))}`, html, attachments: input.attachments, sendAt: input.sendAt }, { ...ctx, idempotencyKey: ik ?? input.idempotencyKey })
  },
  async forward(p: D.Principal, id: string, input: D.ForwardPayloadT, ik?: string) {
    const o = await requireMsg(p, id), inbox = await getInbox(o.inboxId) ?? nf("inbox"), c = await forwardContent(o)
    return sendInternal(p, { to: input.to, subject: c.subject, text: `${input.text ?? ""}${c.text}`, html: c.html(input.text), attachments: c.files, sendAt: input.sendAt }, { inbox, threadId: o.threadId, references: o.rfcMessageId ? [o.rfcMessageId] : [], idempotencyKey: ik ?? input.idempotencyKey })
  },
  async forwardCopy(id: string, to: string) {
    const [o] = await db().select().from(messages).where(eq(messages.id, id)).limit(1), inbox = o && await getInbox(o.inboxId)
    if (!o || !inbox) return
    const hops = Math.max(0, Number.parseInt(o.headers["x-agmx-forward-hops"] ?? "0", 10) || 0)
    if (hops >= 3 || /^auto-replied/i.test(o.headers["auto-submitted"] ?? "") || /auto_reply/i.test(o.headers["precedence"] ?? "")) return
    const c = await forwardContent(o)
    await sendInternal({ userId: inbox.userId, email: "", role: "user", plan: "free", kind: "account_key", agentId: null, apiKeyId: null }, { to, subject: c.subject, text: c.text, html: c.html(undefined), attachments: c.files }, { inbox, trustedHeaders: { "Auto-Submitted": "auto-forwarded", "X-AGMX-Forward-Hops": String(hops + 1) } }).catch(() => {})
  },
  async cancelScheduled(p: D.Principal, id: string) { await requireOut(p, id, ["scheduled"], "cancelled"); const r = await transition(id, ["scheduled"], { status: "draft", sendAt: null }) ?? conf("Already sending."); pub("message.status", r); return fullMsg(r) },
  async createDraft(p: D.Principal, input: D.DraftPayloadT) {
    const r = input.replyToMessageId ? await replyCtx(p, input.replyToMessageId, Boolean(input.replyAll)) : null
    const out = await createOutbound(p, r ? { ...input, to: input.to ?? r.to, cc: input.cc ?? r.cc, subject: input.subject ?? r.subject } : input, r?.ctx ?? {}, "draft")
    return fullMsg(out.row, out.attRows)
  },
  async updateDraft(p: D.Principal, id: string, input: D.DraftPayloadT) {
    const cur = await requireOut(p, id, ["draft"], "edited"), set: Partial<typeof messages.$inferInsert> = {}
    if (input.to !== undefined || input.cc !== undefined || input.bcc !== undefined || input.replyTo !== undefined) Object.assign(set, parseRecipients({ to: input.to ?? cur.to.map(formatAddress), cc: input.cc ?? cur.cc.map(formatAddress), bcc: input.bcc ?? cur.bcc.map(formatAddress), replyTo: input.replyTo ?? cur.replyTo.map(formatAddress) }))
    let move: { inboxId: string; newThreadId: string | null } | null = null
    const otherCount = async (d: ReturnType<typeof db>) => (await d.select({ n: count() }).from(messages).where(and(eq(messages.threadId, cur.threadId), sql`${messages.id} <> ${cur.id}`)))[0]?.n ?? 0
    if (input.from !== undefined) {
      const inbox = await resolveSender(p, input.from)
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
        const locked = await transition(id, ["draft"], Object.keys(set).length ? set : { status: "draft" })
        if (!locked) { if (move?.newThreadId) await tx.delete(threads).where(eq(threads.id, move.newThreadId)); return null }
        if (move && !move.newThreadId) await tx.update(threads).set({ inboxId: move.inboxId, subject: nextSubj }).where(eq(threads.id, cur.threadId))
        else if (!move && set.subject !== undefined && (await otherCount(tx)) === 0) await tx.update(threads).set({ subject: nextSubj }).where(eq(threads.id, cur.threadId))
        if (prepared) { await tx.delete(attachments).where(eq(attachments.messageId, cur.id)); if (prepared.rows.length) await tx.insert(attachments).values(prepared.rows) }
        return locked
      })
    } catch (e) { await prepared?.cleanup().catch(() => {}); throw e }
    if (!row) { await prepared?.cleanup().catch(() => {}); conf("Draft already sent or deleted.") }
    if (move?.newThreadId) await refreshThread(cur.threadId)
    pub("message.updated", row!); return fullMsg(row!)
  },
  async deleteDraft(p: D.Principal, id: string) { const r = await requireOut(p, id, ["draft", "scheduled", "rejected"], "deleted"); await db().delete(messages).where(and(eq(messages.id, r.id), inArray(messages.status, ["draft", "scheduled", "rejected"]))); await refreshThread(r.threadId); pub("message.deleted", r) },
  async sendDraft(p: D.Principal, id: string, sendAtIn?: string) {
    const draft = await requireOut(p, id, ["draft"], "sent"), res = await loadInboxAgent(draft.inboxId) ?? nf("inbox")
    assertCanSend(res.inbox, res.agent)
    const all = await assertSendable({ to: normA(draft.to), cc: [], bcc: normA([...draft.cc, ...draft.bcc]) }, { text: draft.text, html: draft.html, attachmentCount: draft.attachmentCount })
    const sendAt = parseSendAt(sendAtIn), heldReason = await approvalReason(p, res.agent, res.inbox, all.map((a) => a.address), draft.attachmentCount > 0)
    const status: OutboundStatus = heldReason ? "pending_approval" : sendAt ? "scheduled" : "sending"
    const row = await transition(draft.id, ["draft"], { status, sendAt, heldReason, sendingAt: status === "sending" ? new Date() : null }) ?? conf("Draft already sent.")
    if (status === "sending") return dispatch(row)
    pub("message.status", row); if (heldReason) await hook(res.inbox, res.agent.webhookUrl, "message.held", row, { reason: heldReason }); return fullMsg(row)
  },
  async listApprovals(p: D.Principal) {
    requireAccount(p, "review held messages")
    const rows = await db().select().from(messages).where(and(eq(messages.userId, p.userId), eq(messages.status, "pending_approval"))).orderBy(asc(messages.createdAt)).limit(100)
    const atts = await loadAtts(rows.map((r) => r.id))
    return rows.map((r) => toMessage(r, atts.filter((a) => a.messageId === r.id)))
  },
  async approve(p: D.Principal, id: string) {
    requireAccount(p, "approve messages"); const held = await requireOut(p, id, ["pending_approval"], "approved"), res = await loadInboxAgent(held.inboxId)
    if (res) assertCanSend(res.inbox, res.agent)
    const sched = held.sendAt !== null && held.sendAt.getTime() > Date.now() + 5_000
    const row = await transition(held.id, ["pending_approval"], { status: sched ? "scheduled" : "sending", sendingAt: sched ? null : new Date(), decidedBy: p.email || p.userId, decidedAt: new Date() }) ?? conf("Already decided.")
    if (res) await hook(res.inbox, res.agent.webhookUrl, "message.approved", row)
    if (!sched) return dispatch(row)
    pub("message.status", row); return fullMsg(row)
  },
  async reject(p: D.Principal, id: string, reason?: string) {
    requireAccount(p, "reject messages"); await requireOut(p, id, ["pending_approval"], "rejected")
    const row = await transition(id, ["pending_approval"], { status: "rejected", error: reason?.trim() ? `Rejected: ${reason.trim().slice(0, 500)}` : "Rejected by reviewer.", decidedBy: p.email || p.userId, decidedAt: new Date() }) ?? conf("Already decided.")
    pub("message.status", row); const res = await loadInboxAgent(row.inboxId); if (res) await hook(res.inbox, res.agent.webhookUrl, "message.rejected", row, { reason: reason ?? null }); return fullMsg(row)
  },
  async processScheduled() {
    const due = await withTransaction(async () => {
      const tx = db(), ids = await tx.select({ id: messages.id }).from(messages).where(and(eq(messages.status, "scheduled"), lte(messages.sendAt, new Date()), sql`not exists (select 1 from ${inboxes} join ${agents} on ${agents.id} = ${inboxes.agentId} where ${inboxes.id} = ${messages.inboxId} and (${agents.sendingPausedAt} is not null or ${agents.status} = 'paused' or ${inboxes.status} = 'paused'))`)).orderBy(asc(messages.sendAt)).limit(20).for("update", { skipLocked: true })
      return ids.length ? tx.update(messages).set({ status: "sending", sendingAt: new Date() }).where(inArray(messages.id, ids.map((r) => r.id))).returning() : []
    })
    for (let i = 0; i < due.length; i += 4) await Promise.all(due.slice(i, i + 4).map(async (r) => { try { await dispatch(r) } catch (e) { if (!(e instanceof Forbidden || e instanceof InvalidRequest || e instanceof NotFound || e instanceof Conflict)) await setMsg(r.id, { status: "failed", error: "Internal error." }).catch(() => {}) } }))
    return due.length
  },
  async recoverInterrupted() {
    const stuck = await db().update(messages).set({ status: "failed", error: sql`case when ${messages.rfcMessageId} is null then 'Interrupted before delivery; safe to send it again.' else 'Interrupted during delivery; may already have been delivered.' end` }).where(and(eq(messages.status, "sending"), sql`coalesce(${messages.sendingAt}, ${messages.createdAt}) < now() - interval '15 minutes'`)).returning({ id: messages.id, userId: messages.userId, inboxId: messages.inboxId, threadId: messages.threadId })
    for (const r of stuck) pub("message.status", r); return stuck.length
  },
  async wait(p: D.Principal, opts: { inboxId?: string; since?: string; timeout?: number; from?: string; subject?: string }): Promise<D.WaitResultT> {
    const deadline = Date.now() + Math.min(Math.max(opts.timeout ?? 30, 1), 60) * 1000
    const dbNow = String((await db().execute<{ now: string }>(sql`select now()::text as now`))[0]?.now)
    const parsed = opts.since ? new Date(opts.since) : new Date(dbNow), since = Number.isNaN(parsed.getTime()) ? new Date(dbNow) : parsed
    const inbox = opts.inboxId ? await agentsService.requireInbox(p, opts.inboxId) : null
    const check = async () => (await db().select().from(messages).where(and(scopeCond(p), eq(messages.direction, "inbound"), gt(messages.createdAt, since), inbox ? eq(messages.inboxId, inbox.id) : undefined, opts.from ? ilike(messages.fromAddress, `%${escLike(opts.from)}%`) : undefined, opts.subject ? ilike(messages.subject, `%${escLike(opts.subject)}%`) : undefined)).orderBy(asc(messages.createdAt)).limit(1))[0] ?? null
    let wake: (() => void) | null = null
    const unsub = events.subscribe((ev) => { if (ev.type === "message.received" && ev.userId === p.userId && (!inbox || ev.inboxId === inbox.id) && wake) { const fn = wake; wake = null; fn() } })
    try {
      while (Date.now() < deadline) { const hit = await check(); if (hit) return { message: await fullMsg(hit), timedOut: false }; await new Promise<void>((res) => { const t = setTimeout(() => { wake = null; res() }, Math.max(1, Math.min(2000, deadline - Date.now()))); wake = () => { clearTimeout(t); res() } }) }
      const last = await check(); return last ? { message: await fullMsg(last), timedOut: false } : { message: null, timedOut: true }
    } finally { unsub() }
  },
  async listThreads(p: D.Principal, f: { inboxId?: string; agentId?: string; limit?: number; cursor?: string }): Promise<D.ThreadPageT> {
    const limit = Math.min(Math.max(f.limit ?? 25, 1), 100), scope = p.agentId ?? f.agentId, w = ["user_id = $1", "message_count > 0"], args: any[] = [p.userId]
    if (f.inboxId) { args.push(f.inboxId); w.push(`inbox_id = $${args.length}`) }
    if (scope) { args.push(scope); w.push(`inbox_id in (select id from inboxes where agent_id = $${args.length})`) }
    const cur = f.cursor ? decCur(f.cursor) : null
    if (cur) { args.push(cur.at, cur.id); w.push(`(last_message_at < $${args.length - 1}::timestamptz or (last_message_at = $${args.length - 1}::timestamptz and id < $${args.length}))`) }
    args.push(limit + 1)
    const rows = await sqlClient.unsafe(`select id, inbox_id, subject, snippet, participants, message_count, unread_count, last_message_at, created_at from threads where ${w.join(" and ")} order by last_message_at desc, id desc limit $${args.length}`, args, { prepare: !f.inboxId && !f.cursor })
    const page = rows.slice(0, limit); return { threads: page.map(toThread), nextCursor: rows.length > limit ? encCur(page[page.length - 1]!) : null }
  },
  async getThread(p: D.Principal, threadId: string): Promise<D.ThreadWithMessagesT> {
    const [row] = await sqlClient.unsafe(GET_THR_SQL, [threadId, p.userId, p.agentId], { prepare: true })
    if (!row) nf("thread")
    return { ...toThread(row), messages: (row.msgs ?? []).map((m: any) => toMessage(m)) }
  },
  async ingestRaw(raw: Buffer, recipients: ReadonlyArray<string>, verdicts: Verdicts = {}) {
    const parsed = await parseMime(raw), matches = await lookupInboxesBatch(recipients), inboxIds: string[] = [], seen = new Set<string>()
    for (const r of recipients) { const m = matches.get(r); if (!m || seen.has(m.inbox.id)) continue; seen.add(m.inbox.id); if (m.inbox.status === "active" && m.agentStatus === "active" && await deliverToInbox(m, parsed, { verdicts })) inboxIds.push(m.inbox.id) }
    return { delivered: inboxIds.length, inboxIds }
  },
  async applyDeliveryEvent(providerId: string, event: "delivered" | "bounced" | "complained", detail: string | null) {
    const [row] = await db().select().from(messages).where(eq(messages.providerMessageId, providerId)).limit(1); if (!row) return
    const from: ReadonlyArray<OutboundStatus> = event === "delivered" ? ["sending", "sent"] : event === "bounced" ? ["sending", "sent", "delivered"] : ["sending", "sent", "delivered", "bounced"]
    const updated = await transition(row.id, from, { status: event, error: event === "delivered" ? row.error : detail }), res = await loadInboxAgent(row.inboxId)
    if (updated) { pub("message.status", row); if (res && event !== "delivered") await reputationService.evaluate(res.inbox.agentId) }
    if (res) await hook(res.inbox, res.agent.webhookUrl, `message.${event}`, updated ?? row, { detail })
  }
}
export const Mail = serviceTag("agmx/services/Mail", { ingestRaw: (raw: Buffer, recipients: ReadonlyArray<string>, verdicts?: Verdicts) => thunk(() => mailService.ingestRaw(raw, recipients, verdicts)), processScheduled: thunk(() => mailService.processScheduled()), recoverInterrupted: thunk(() => mailService.recoverInterrupted()), applyDeliveryEvent: (id: string, event: "delivered" | "bounced" | "complained", detail: string | null) => thunk(() => mailService.applyDeliveryEvent(id, event, detail)) })
