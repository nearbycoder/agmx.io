import { sql, type InferSelectModel } from "drizzle-orm"
import { boolean, customType, date, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core"
import type { AddressT, ExtractedEventT, ExtractedReceiptT, ExtractedT, ExtractedTrackingT, SecurityReportT, VerdictsT } from "~/shared/api/domain"

export type Address = AddressT
export type ExtractedEvent = ExtractedEventT
export type ExtractedReceipt = ExtractedReceiptT
export type ExtractedTracking = ExtractedTrackingT
export type Extracted = Omit<ExtractedT, "events" | "receipt" | "tracking"> & Partial<Pick<ExtractedT, "events" | "receipt" | "tracking">>
export type Security = SecurityReportT
export type Verdicts = VerdictsT

const bytea = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => "bytea" })
const ts = (n: string) => timestamp(n, { withTimezone: true }), ts3 = (n: string) => timestamp(n, { withTimezone: true, precision: 3 }).notNull().defaultNow()
const cAt = () => ts("created_at").notNull().defaultNow(), uAt = () => ts("updated_at").notNull().defaultNow().$onUpdate(() => new Date())
const cas = { onDelete: "cascade" as const }, pk = () => text("id").primaryKey(), tn = (n: string) => text(n).notNull(), td = (n: string, d: string) => text(n).notNull().default(d)
const bn = (n: string, d = false) => boolean(n).notNull().default(d), intD = (n: string, d = 0) => integer(n).notNull().default(d)
const uid = () => tn("user_id").references(() => user.id, cas), jb = <T>(n: string, d: T) => jsonb(n).$type<T>().notNull().default(d)

export const user = pgTable("user", { id: pk(), name: tn("name"), email: tn("email").unique(), emailVerified: bn("email_verified"), image: text("image"), role: td("role", "user"), plan: td("plan", "free"), createdAt: cAt(), updatedAt: uAt() })
export const session = pgTable("session", { id: pk(), expiresAt: ts("expires_at").notNull(), token: tn("token").unique(), ipAddress: text("ip_address"), userAgent: text("user_agent"), userId: uid(), createdAt: cAt(), updatedAt: uAt() }, (t) => [index("session_user_idx").on(t.userId)])
export const account = pgTable("account", { id: pk(), accountId: tn("account_id"), providerId: tn("provider_id"), userId: uid(), accessToken: text("access_token"), refreshToken: text("refresh_token"), idToken: text("id_token"), accessTokenExpiresAt: ts("access_token_expires_at"), refreshTokenExpiresAt: ts("refresh_token_expires_at"), scope: text("scope"), password: text("password"), createdAt: cAt(), updatedAt: uAt() }, (t) => [index("account_user_idx").on(t.userId)])
export const verification = pgTable("verification", { id: pk(), identifier: tn("identifier"), value: tn("value"), expiresAt: ts("expires_at").notNull(), createdAt: cAt(), updatedAt: uAt() }, (t) => [index("verification_identifier_idx").on(t.identifier)])

export const agents = pgTable("agents", {
  id: pk(), userId: uid(), name: tn("name"), description: text("description"), color: td("color", "lime"), webhookUrl: text("webhook_url"), webhookSecret: tn("webhook_secret"), status: td("status", "active"),
  sendPolicy: text("send_policy").$type<"auto" | "first_contact" | "all">().notNull().default("auto"), approveAttachments: bn("approve_attachments"),
  sendingPausedAt: ts("sending_paused_at"), sendingPausedReason: text("sending_paused_reason"), reputationSince: ts("reputation_since"), createdAt: cAt(), updatedAt: uAt()
}, (t) => [index("agents_user_idx").on(t.userId)])

export const domains = pgTable("domains", { id: pk(), userId: uid(), name: tn("name").unique(), status: td("status", "pending"), dkimTokens: jb<string[]>("dkim_tokens", []), dkimStatus: td("dkim_status", "PENDING"), mxVerified: bn("mx_verified"), lastCheckedAt: ts("last_checked_at"), createdAt: cAt() }, (t) => [index("domains_user_idx").on(t.userId)])

export const inboxes = pgTable("inboxes", {
  id: pk(), userId: uid(), agentId: tn("agent_id").references(() => agents.id, cas), domainId: text("domain_id").references(() => domains.id, cas),
  localPart: tn("local_part"), domain: tn("domain"), address: tn("address").unique(), displayName: text("display_name"), status: td("status", "active"),
  expiresAt: ts("expires_at"), maxMessages: integer("max_messages"), messageCount: intD("message_count"), unreadCount: intD("unread_count"), lastMessageAt: ts("last_message_at"), createdAt: cAt()
}, (t) => [index("inboxes_agent_idx").on(t.agentId), index("inboxes_user_idx").on(t.userId)])

export const threads = pgTable("threads", {
  id: pk(), userId: uid(), inboxId: tn("inbox_id").references(() => inboxes.id, cas), subject: td("subject", ""), snippet: td("snippet", ""),
  participants: jb<Address[]>("participants", []), messageCount: intD("message_count"), unreadCount: intD("unread_count"), lastMessageAt: ts3("last_message_at"), createdAt: cAt()
}, (t) => [index("threads_inbox_last_idx").on(t.inboxId, t.lastMessageAt), index("threads_user_last_idx").on(t.userId, t.lastMessageAt), index("threads_user_active_idx").on(t.userId, t.lastMessageAt.desc().nullsFirst(), t.id.desc().nullsFirst()).where(sql`${t.messageCount} > 0`)])

export const messages = pgTable("messages", {
  id: pk(), userId: uid(), inboxId: tn("inbox_id").references(() => inboxes.id, cas), threadId: tn("thread_id").references(() => threads.id, cas),
  direction: text("direction").$type<"inbound" | "outbound">().notNull(), status: tn("status"), rfcMessageId: text("rfc_message_id"), altMessageId: text("alt_message_id"), inReplyTo: text("in_reply_to"),
  references: jb<string[]>("references", []), fromAddress: tn("from_address"), fromName: text("from_name"),
  to: jb<Address[]>("to", []), cc: jb<Address[]>("cc", []), bcc: jb<Address[]>("bcc", []), replyTo: jb<Address[]>("reply_to", []),
  subject: td("subject", ""), text: text("text"), html: text("html"), snippet: td("snippet", ""), headers: jb<Record<string, string>>("headers", {}),
  extracted: jb<Extracted>("extracted", { codes: [], links: [] }), security: jsonb("security").$type<Security>(), safeText: text("safe_text"),
  attachmentCount: intD("attachment_count"), idempotencyKey: text("idempotency_key"), sendAt: ts("send_at"), sendingAt: ts("sending_at"),
  heldReason: text("held_reason"), decidedBy: text("decided_by"), decidedAt: ts("decided_at"), verdicts: jb<Verdicts>("verdicts", {}), labels: jb<string[]>("labels", []),
  isRead: bn("is_read"), isStarred: bn("is_starred"), isArchived: bn("is_archived"), isSpam: bn("is_spam"),
  providerMessageId: text("provider_message_id"), error: text("error"), sizeBytes: intD("size_bytes"), createdAt: ts3("created_at")
}, (t) => {
  // Newest first, the order every list reads in. The partial ones hold only the few rows their filter matches.
  const newest = (name: string, lead: typeof t.userId) => index(name).on(lead, t.createdAt.desc().nullsFirst(), t.id.desc().nullsFirst())
  return [
    newest("messages_user_created_id_idx", t.userId), newest("messages_inbox_created_id_idx", t.inboxId), index("messages_thread_idx").on(t.threadId, t.createdAt),
    newest("messages_user_unread_idx", t.userId).where(sql`not ${t.isRead}`), newest("messages_inbox_unread_idx", t.inboxId).where(sql`not ${t.isRead}`),
    newest("messages_user_starred_idx", t.userId).where(sql`${t.isStarred}`), newest("messages_user_archived_idx", t.userId).where(sql`${t.isArchived}`), newest("messages_user_spam_idx", t.userId).where(sql`${t.isSpam}`),
    newest("messages_user_unsent_idx", t.userId).where(sql`${t.status} in ('draft', 'scheduled', 'pending_approval', 'rejected')`),
    index("messages_inbox_rfc_idx").on(t.inboxId, t.rfcMessageId).where(sql`${t.rfcMessageId} is not null`), index("messages_inbox_alt_idx").on(t.inboxId, t.altMessageId).where(sql`${t.altMessageId} is not null`),
    index("messages_provider_idx").on(t.providerMessageId).where(sql`${t.providerMessageId} is not null`), index("messages_inbox_from_in_idx").on(t.inboxId, t.fromAddress).where(sql`${t.direction} = 'inbound'`),
    index("messages_reputation_idx").on(t.inboxId, t.status, t.createdAt).where(sql`${t.direction} = 'outbound' and ${t.providerMessageId} is not null`),
    uniqueIndex("messages_idempotency_idx").on(t.userId, t.idempotencyKey).where(sql`${t.idempotencyKey} is not null`),
    index("messages_scheduled_idx").on(t.sendAt).where(sql`${t.status} = 'scheduled'`), index("messages_sending_idx").on(t.id).where(sql`${t.status} = 'sending'`),
    index("messages_recipients_idx").using("gin", t.inboxId, sql`("to" || "cc" || "bcc") jsonb_path_ops`).where(sql`${t.direction} = 'outbound'`)
  ]
})
/** Lower-cased searchable text per message, kept by a trigger. Apart from messages so status and flag updates never touch the trigram index. */
export const messageSearch = pgTable("message_search", {
  messageId: text("message_id").primaryKey().references(() => messages.id, cas),
  userId: tn("user_id"), createdAt: timestamp("created_at", { withTimezone: true, precision: 3 }).notNull(), searchText: tn("search_text")
}, (t) => [
  index("message_search_user_created_idx").on(t.userId, t.createdAt.desc().nullsFirst(), t.messageId.desc().nullsFirst()),
  index("message_search_trgm_idx").using("gin", t.userId, t.searchText.op("gin_trgm_ops"))
])

export const attachments = pgTable("attachments", {
  id: pk(), userId: uid(), messageId: tn("message_id").references(() => messages.id, cas), filename: tn("filename"), contentType: tn("content_type"),
  size: integer("size").notNull(), contentId: text("content_id"), inline: bn("inline"), content: bytea("content"), storageKey: text("storage_key"), extractedText: text("extracted_text"), createdAt: cAt()
}, (t) => [index("attachments_message_idx").on(t.messageId)])

export const apiKeys = pgTable("api_keys", { id: pk(), userId: uid(), agentId: text("agent_id").references(() => agents.id, cas), name: tn("name"), prefix: tn("prefix"), keyHash: tn("key_hash").unique(), lastUsedAt: ts("last_used_at"), revokedAt: ts("revoked_at"), createdAt: cAt() }, (t) => [index("api_keys_user_idx").on(t.userId)])
export const usageDaily = pgTable("usage_daily", { userId: uid(), day: date("day", { mode: "string" }).notNull(), sent: intD("sent"), received: intD("received"), dropped: intD("dropped") }, (t) => [primaryKey({ columns: [t.userId, t.day] })])
export const webhookDeliveries = pgTable("webhook_deliveries", { id: pk(), userId: uid(), agentId: tn("agent_id").references(() => agents.id, cas), event: tn("event"), url: tn("url"), payload: jsonb("payload").$type<unknown>().notNull(), status: text("status").$type<"pending" | "success" | "failed">().notNull().default("pending"), attempts: intD("attempts"), responseStatus: integer("response_status"), lastError: text("last_error"), nextAttemptAt: ts("next_attempt_at").notNull().defaultNow(), deliveredAt: ts("delivered_at"), createdAt: cAt() }, (t) => [index("webhook_deliveries_agent_idx").on(t.agentId, t.createdAt), index("webhook_deliveries_due_idx").on(t.nextAttemptAt).where(sql`${t.status} = 'pending'`)])
export const agentSignups = pgTable("agent_signups", { id: pk(), userCode: tn("user_code").unique(), pollTokenHash: tn("poll_token_hash").unique(), agentName: tn("agent_name"), description: text("description"), requestedUsername: text("requested_username"), ownerEmail: text("owner_email"), status: text("status").$type<"pending" | "approved" | "denied" | "completed">().notNull().default("pending"), userId: text("user_id").references(() => user.id, cas), agentId: text("agent_id").references(() => agents.id, { onDelete: "set null" }), inboxId: text("inbox_id").references(() => inboxes.id, { onDelete: "set null" }), clientIp: text("client_ip"), userAgent: text("user_agent"), expiresAt: ts("expires_at").notNull(), decidedAt: ts("decided_at"), createdAt: cAt() }, (t) => [index("agent_signups_status_idx").on(t.status, t.createdAt)])
export const suppressions = pgTable("suppressions", { id: pk(), address: tn("address"), reason: text("reason").$type<"bounce" | "complaint" | "manual">().notNull(), detail: text("detail"), createdAt: cAt() }, (t) => [uniqueIndex("suppressions_address_idx").on(sql`lower(${t.address})`)])
export const storageDeletions = pgTable("storage_deletions", { key: text("key").primaryKey(), createdAt: cAt() })
export const inboxRules = pgTable("inbox_rules", { id: pk(), userId: uid(), inboxId: tn("inbox_id").references(() => inboxes.id, cas), position: intD("position"), field: text("field").$type<"sender" | "domain" | "subject">().notNull(), value: tn("value"), action: text("action").$type<"allow" | "block" | "label" | "forward" | "webhook">().notNull(), target: text("target"), enabled: bn("enabled", true), createdAt: cAt() }, (t) => [index("inbox_rules_inbox_idx").on(t.inboxId, t.position)])

export type AgentRow = InferSelectModel<typeof agents>; export type InboxRow = InferSelectModel<typeof inboxes>; export type DomainRow = InferSelectModel<typeof domains>
export type ThreadRow = InferSelectModel<typeof threads>; export type MessageRow = InferSelectModel<typeof messages>; export type AttachmentRow = InferSelectModel<typeof attachments>
export type WebhookDeliveryRow = InferSelectModel<typeof webhookDeliveries>; export type SignupRow = InferSelectModel<typeof agentSignups>; export type InboxRuleRow = InferSelectModel<typeof inboxRules>
