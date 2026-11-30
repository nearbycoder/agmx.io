type S = string; type SN = S | null; type N = number; type NN = N | null; type B = boolean
export interface Principal { readonly userId: S; readonly email: S; readonly role: S; readonly plan: S; readonly kind: "session" | "account_key" | "agent_key"; readonly agentId: SN; readonly apiKeyId: SN }
export interface AddressT { name?: SN; address: S }
export const AGENT_COLORS = ["lime", "sky", "violet", "amber", "rose", "teal", "slate"] as const
export type AgentColorT = (typeof AGENT_COLORS)[N]
export type SendPolicyT = "auto" | "first_contact" | "all"
export type RuleFieldT = "sender" | "domain" | "subject"
export type RuleActionT = "allow" | "block" | "label" | "forward" | "webhook"
export type FolderT = "inbox" | "sent" | "starred" | "archived" | "spam" | "drafts" | "scheduled" | "pending" | "all"
export type RecipientsT = S | ReadonlyArray<S>
type Paused = { at: S; reason: SN } | null
type At = { id: S; createdAt: S }

export interface PlanLimitsT { id: S; name: S; priceMonthly: NN; maxAgents: NN; inboxesPerAgent: NN; monthlySends: NN; dailySends: NN; monthlyReceives: NN; maxInboundMb: N; customDomains: NN; retentionDays: NN; maxMessageMb: N }
export interface MeT { user: At & { email: S; name: S; role: S; image: SN }; auth: { kind: Principal["kind"]; agentId: SN }; plan: PlanLimitsT; usage: { agents: N; inboxes: N; domains: N; sentToday: N; sentThisMonth: N; receivedThisMonth: N; droppedThisMonth: N; messagesStored: N }; mailDomain: S; operatorDomain: SN; sendingEnabled: B; devTools: B }
export interface UsageSeriesT { days: Array<{ day: S; sent: N; received: N }> }
export interface InboxT extends At { agentId: S; address: S; localPart: S; domain: S; displayName: SN; status: S; unreadCount: N; messageCount: N; temporary: B; expiresAt: SN; maxMessages: NN; lastMessageAt: SN }
export interface AgentT extends At { name: S; description: SN; color: S; status: S; webhookUrl: SN; sendPolicy: SendPolicyT; approveAttachments: B; sendingPaused: Paused; inboxes: InboxT[]; updatedAt: S }
export interface AgentWithSecretT extends AgentT { webhookSecret: S }
export interface AgentReputationT { since: S; sent: N; bounced: N; complained: N; bounceRate: N; complaintRate: N; sendingPaused: Paused; thresholds: { windowDays: N; minBounces: N; bounceRate: N; minComplaints: N; complaintRate: N } }
export interface UpdateAgentPayloadT { name?: S; description?: SN; color?: AgentColorT; status?: "active" | "paused"; webhookUrl?: SN; sendPolicy?: SendPolicyT; approveAttachments?: B }
export interface CreateAgentPayloadT extends Omit<UpdateAgentPayloadT, "status" | "name"> { name: S; username?: S; domain?: S; createApiKey?: B }
export interface CreateAgentResultT { agent: AgentT; apiKey: SN }
export interface CreateInboxPayloadT { agentId?: S; username?: S; domain?: S; displayName?: SN; expiresIn?: N; maxMessages?: N; acceptFrom?: ReadonlyArray<S> }
export interface UpdateInboxPayloadT { displayName?: SN; status?: "active" | "paused" }

export interface ExtractedEventT { title: S; start: SN; end: SN; allDay: B; location: SN; organizer: SN; url: SN; method: SN; uid: SN }
export interface ExtractedReceiptT { merchant: SN; total: NN; currency: SN; orderNumber: SN }
export interface ExtractedTrackingT { carrier: "ups" | "fedex" | "usps" | "dhl" | "other"; number: S; url: SN }
export interface ExtractedT { codes: S[]; links: Array<{ url: S; text?: SN; kind: "verify" | "login" | "reset" | "unsubscribe" | "tracking" | "other" }>; events: ExtractedEventT[]; receipt: ExtractedReceiptT | null; tracking: ExtractedTrackingT[] }
export interface SecurityReportT { risk: "low" | "medium" | "high"; score: N; reasons: S[]; hiddenContent: B; sender?: "verified" | "failed" | "unknown" }
export interface VerdictsT { spam?: SN; virus?: SN; spf?: SN; dkim?: SN; dmarc?: SN }
export interface AttachmentMetaT { id: S; filename: S; contentType: S; size: N; inline: B; contentId: SN; downloadUrl: S; extractedText: SN }
export interface MessageSummaryT extends At { inboxId: S; threadId: S; direction: "inbound" | "outbound"; status: S; from: AddressT; to: AddressT[]; cc: AddressT[]; subject: S; snippet: S; extracted: ExtractedT; security: SecurityReportT | null; sendAt: SN; heldReason: SN; labels: ReadonlyArray<S>; isRead: B; isStarred: B; isArchived: B; isSpam: B; attachmentCount: N }
export interface MessageT extends MessageSummaryT { bcc: AddressT[]; replyTo: AddressT[]; text: SN; html: SN; safeText: SN; headers: Record<S, S>; rfcMessageId: SN; inReplyTo: SN; verdicts: VerdictsT; error: SN; sizeBytes: N; attachments: AttachmentMetaT[] }
export interface MessagePageT { messages: MessageSummaryT[]; nextCursor: SN }
export interface OutgoingAttachmentT { filename: S; contentType?: S; content: S }
export interface DraftPayloadT { from?: S; to?: RecipientsT; cc?: RecipientsT; bcc?: RecipientsT; replyTo?: RecipientsT; subject?: S; text?: S; html?: S; attachments?: ReadonlyArray<OutgoingAttachmentT>; replyToMessageId?: S; replyAll?: B }
export interface ReplyPayloadT { text?: S; html?: S; replyAll?: B; attachments?: ReadonlyArray<OutgoingAttachmentT>; sendAt?: S; idempotencyKey?: S }
export interface ForwardPayloadT { to: RecipientsT; text?: S; sendAt?: S; idempotencyKey?: S }
export interface UpdateMessagePayloadT { isRead?: B; isStarred?: B; isArchived?: B; isSpam?: B; labels?: ReadonlyArray<S> }
export interface WaitResultT { message: MessageT | null; timedOut: B }

export interface CreateRulePayloadT { field: RuleFieldT; value: S; action: RuleActionT; target?: SN; position?: N; enabled?: B }
export type UpdateRulePayloadT = Partial<CreateRulePayloadT>
export interface InboxRuleT extends At, Required<Pick<CreateRulePayloadT, "field" | "value" | "action" | "position" | "enabled">> { inboxId: S; target: SN }
export interface ThreadT extends At { inboxId: S; subject: S; snippet: S; participants: AddressT[]; messageCount: N; unreadCount: N; lastMessageAt: S }
export interface ThreadWithMessagesT extends ThreadT { messages: MessageT[] }
export interface ThreadPageT { threads: ThreadT[]; nextCursor: SN }

export interface DnsRecordT { type: "MX" | "TXT" | "CNAME"; name: S; value: S; priority?: N; purpose: S; status: "verified" | "pending" | "unknown" }
export interface DomainT extends At { name: S; status: S; dkimStatus: S; mxVerified: B; records: DnsRecordT[]; lastCheckedAt: SN }
export interface ApiKeyT extends At { name: S; prefix: S; agentId: SN; agentName: SN; scope: "account" | "agent"; lastUsedAt: SN }
export interface CreateApiKeyPayloadT { name: S; agentId?: SN }
export interface CreatedApiKeyT { apiKey: ApiKeyT; key: S }
export interface WebhookDeliveryT extends At { event: S; url: S; status: S; attempts: N; responseStatus: NN; lastError: SN; deliveredAt: SN }
export interface StartSignupPayloadT { name: S; description?: S; username?: S; ownerEmail?: S }
export interface StartSignupResultT { signupId: S; userCode: S; pollToken: S; approvalUrl: S; pollUrl: S; pollIntervalSeconds: N; expiresAt: S; instructions: S }
export interface SignupStatusT { status: "pending" | "approved" | "denied" | "expired" | "completed"; apiKey: SN; agent: AgentT | null; inbox: InboxT | null; mcpUrl: S; apiBaseUrl: S }
export interface PendingSignupT extends At { userCode: S; agentName: S; description: SN; requestedUsername: SN; ownerEmail: SN; status: S; clientIp: SN; userAgent: SN; expiresAt: S }
export interface ApproveSignupPayloadT { username?: S; domain?: S }
export interface AdminUserT extends At { email: S; name: S; role: S; plan: S; agents: N; inboxes: N; sentThisMonth: N }
export interface UpdateAdminUserPayloadT { plan?: "free" | "pro" | "scale" | "unlimited"; role?: "user" | "admin" }
export interface SystemStatusT { mailTransport: S; mailDomain: S; awsRegion: S; sesConfigured: B; inboundWebhookUrl: S; inboundTopics: N; production: B; allowedEmails: S[]; sesAccount: { productionAccess: B; sendingEnabled: B; max24HourSend: N; sentLast24Hours: N; maxSendRate: N; reviewStatus: "PENDING" | "GRANTED" | "DENIED" | "FAILED" | null; reviewCaseId: SN } | null; sesError: SN }
