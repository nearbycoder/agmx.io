type J = Record<string, unknown>
const S: J = { type: "string" }, SN: J = { anyOf: [S, { type: "null" }] }, N: J = { type: "number" }, NN: J = { anyOf: [N, { type: "null" }] }, B: J = { type: "boolean" }, UNK: J = {}
const A = (items: J): J => ({ type: "array", items }), E = (e: readonly string[]): J => ({ type: "string", enum: e }), R = (n: string): J => ({ $ref: `#/components/schemas/${n}` })
const O = (properties: Record<string, J>, req?: readonly string[], extra = false): J => ({ type: "object", properties, ...(req ? { required: [...req] } : { required: Object.keys(properties) }), additionalProperties: extra })
const REC: J = { anyOf: [S, A(S)] }, COLORS = E(["lime", "sky", "violet", "amber", "rose", "teal", "slate"]), POL = E(["auto", "first_contact", "all"])
const RF = E(["sender", "domain", "subject"]), RA = E(["allow", "block", "label", "forward", "webhook"]), FOLD = E(["inbox", "sent", "starred", "archived", "spam", "drafts", "scheduled", "pending", "all"])
const PAUSED: J = { anyOf: [O({ at: S, reason: SN }), { type: "null" }] }
const OPT = (p: Record<string, J>, req: readonly string[] = []) => O(p, req)

const SCHEMAS: Record<string, J> = {
  Ok: O({ ok: B }),
  Address: O({ name: SN, address: S }, ["address"]),
  PlanLimits: O({ id: S, name: S, priceMonthly: NN, maxAgents: NN, inboxesPerAgent: NN, monthlySends: NN, dailySends: NN, monthlyReceives: NN, maxInboundMb: N, customDomains: NN, retentionDays: NN, maxMessageMb: N }),
  Me: O({ user: O({ id: S, email: S, name: S, role: S, image: SN, createdAt: S }), auth: O({ kind: E(["session", "account_key", "agent_key"]), agentId: SN }), plan: R("PlanLimits"), usage: O({ agents: N, inboxes: N, domains: N, sentToday: N, sentThisMonth: N, receivedThisMonth: N, droppedThisMonth: N, messagesStored: N }), mailDomain: S, operatorDomain: SN, sendingEnabled: B, devTools: B }),
  UsageSeries: O({ days: A(O({ day: S, sent: N, received: N })) }),
  AccountExport: O({ format: { const: "agmx-export" }, version: { const: 1 }, exportedAt: S, profile: UNK, agents: A(UNK), inboxes: A(UNK), rules: A(UNK), domains: A(UNK), apiKeys: A(UNK), threads: A(UNK), messages: A(UNK), attachments: A(UNK), usage: A(UNK) }),
  Inbox: O({ id: S, agentId: S, address: S, localPart: S, domain: S, displayName: SN, status: S, unreadCount: N, messageCount: N, temporary: B, expiresAt: SN, maxMessages: NN, lastMessageAt: SN, createdAt: S }),
  Agent: O({ id: S, name: S, description: SN, color: S, status: S, webhookUrl: SN, sendPolicy: POL, approveAttachments: B, sendingPaused: PAUSED, inboxes: A(R("Inbox")), createdAt: S, updatedAt: S }),
  AgentWithSecret: { allOf: [R("Agent"), O({ webhookSecret: S })] },
  AgentReputation: O({ since: S, sent: N, bounced: N, complained: N, bounceRate: N, complaintRate: N, sendingPaused: PAUSED, thresholds: O({ windowDays: N, minBounces: N, bounceRate: N, minComplaints: N, complaintRate: N }) }),
  CreateAgentResult: O({ agent: R("Agent"), apiKey: SN }),
  ExtractedEvent: O({ title: S, start: SN, end: SN, allDay: B, location: SN, organizer: SN, url: SN, method: SN, uid: SN }),
  ExtractedReceipt: O({ merchant: SN, total: NN, currency: SN, orderNumber: SN }),
  ExtractedTracking: O({ carrier: E(["ups", "fedex", "usps", "dhl", "other"]), number: S, url: SN }),
  Extracted: O({ codes: A(S), links: A(O({ url: S, text: SN, kind: E(["verify", "login", "reset", "unsubscribe", "tracking", "other"]) }, ["url", "kind"])), events: A(R("ExtractedEvent")), receipt: { anyOf: [R("ExtractedReceipt"), { type: "null" }] }, tracking: A(R("ExtractedTracking")) }),
  SecurityReport: O({ risk: E(["low", "medium", "high"]), score: N, reasons: A(S), hiddenContent: B, sender: E(["verified", "failed", "unknown"]) }, ["risk", "score", "reasons", "hiddenContent"]),
  AttachmentMeta: O({ id: S, filename: S, contentType: S, size: N, inline: B, contentId: SN, downloadUrl: S, extractedText: SN }),
  MessageSummary: O({ id: S, inboxId: S, threadId: S, direction: E(["inbound", "outbound"]), status: S, from: R("Address"), to: A(R("Address")), cc: A(R("Address")), subject: S, snippet: S, extracted: R("Extracted"), security: { anyOf: [R("SecurityReport"), { type: "null" }] }, sendAt: SN, heldReason: SN, labels: A(S), isRead: B, isStarred: B, isArchived: B, isSpam: B, attachmentCount: N, createdAt: S }),
  Message: { allOf: [R("MessageSummary"), O({ bcc: A(R("Address")), replyTo: A(R("Address")), text: SN, html: SN, safeText: SN, headers: { type: "object", additionalProperties: S }, rfcMessageId: SN, inReplyTo: SN, verdicts: OPT({ spam: SN, virus: SN, spf: SN, dkim: SN, dmarc: SN }), error: SN, sizeBytes: N, attachments: A(R("AttachmentMeta")) })] },
  MessagePage: O({ messages: A(R("MessageSummary")), nextCursor: SN }),
  WaitResult: O({ message: { anyOf: [R("Message"), { type: "null" }] }, timedOut: B }),
  Thread: O({ id: S, inboxId: S, subject: S, snippet: S, participants: A(R("Address")), messageCount: N, unreadCount: N, lastMessageAt: S, createdAt: S }),
  ThreadWithMessages: { allOf: [R("Thread"), O({ messages: A(R("Message")) })] },
  ThreadPage: O({ threads: A(R("Thread")), nextCursor: SN }),
  InboxRule: O({ id: S, inboxId: S, position: N, field: RF, value: S, action: RA, target: SN, enabled: B, createdAt: S }),
  DnsRecord: O({ type: E(["MX", "TXT", "CNAME"]), name: S, value: S, priority: N, purpose: S, status: E(["verified", "pending", "unknown"]) }, ["type", "name", "value", "purpose", "status"]),
  Domain: O({ id: S, name: S, status: S, dkimStatus: S, mxVerified: B, records: A(R("DnsRecord")), lastCheckedAt: SN, createdAt: S }),
  ApiKey: O({ id: S, name: S, prefix: S, agentId: SN, agentName: SN, scope: E(["account", "agent"]), lastUsedAt: SN, createdAt: S }),
  CreatedApiKey: O({ apiKey: R("ApiKey"), key: S }),
  WebhookDelivery: O({ id: S, event: S, url: S, status: S, attempts: N, responseStatus: NN, lastError: SN, createdAt: S, deliveredAt: SN }),
  StartSignupResult: O({ signupId: S, userCode: S, pollToken: S, approvalUrl: S, pollUrl: S, pollIntervalSeconds: N, expiresAt: S, instructions: S }),
  SignupStatus: O({ status: E(["pending", "approved", "denied", "expired", "completed"]), apiKey: SN, agent: { anyOf: [R("Agent"), { type: "null" }] }, inbox: { anyOf: [R("Inbox"), { type: "null" }] }, mcpUrl: S, apiBaseUrl: S }),
  PendingSignup: O({ id: S, userCode: S, agentName: S, description: SN, requestedUsername: SN, ownerEmail: SN, status: S, clientIp: SN, userAgent: SN, expiresAt: S, createdAt: S }),
  AdminUser: O({ id: S, email: S, name: S, role: S, plan: S, agents: N, inboxes: N, sentThisMonth: N, createdAt: S }),
  SystemStatus: O({ mailTransport: S, mailDomain: S, awsRegion: S, sesConfigured: B, inboundWebhookUrl: S, inboundTopics: N, production: B, allowedEmails: A(S), sesAccount: { anyOf: [O({ productionAccess: B, sendingEnabled: B, max24HourSend: N, sentLast24Hours: N, maxSendRate: N, reviewStatus: { anyOf: [E(["PENDING", "GRANTED", "DENIED", "FAILED"]), { type: "null" }] }, reviewCaseId: SN }), { type: "null" }] }, sesError: SN }),
  OutgoingAttachment: OPT({ filename: S, contentType: S, content: S }, ["filename", "content"]),
  CreateAgentPayload: OPT({ name: S, description: SN, color: COLORS, username: S, domain: S, webhookUrl: SN, sendPolicy: POL, approveAttachments: B, createApiKey: B }, ["name"]),
  UpdateAgentPayload: OPT({ name: S, description: SN, color: COLORS, status: E(["active", "paused"]), webhookUrl: SN, sendPolicy: POL, approveAttachments: B }),
  CreateInboxPayload: OPT({ agentId: S, username: S, domain: S, displayName: SN, expiresIn: N, maxMessages: N, acceptFrom: A(S) }),
  UpdateInboxPayload: OPT({ displayName: SN, status: E(["active", "paused"]) }),
  SendPayload: OPT({ from: S, to: REC, cc: REC, bcc: REC, replyTo: REC, subject: S, text: S, html: S, attachments: A(R("OutgoingAttachment")), headers: { type: "object", additionalProperties: S }, labels: A(S), sendAt: S, idempotencyKey: S }, ["to", "subject"]),
  ReplyPayload: OPT({ text: S, html: S, replyAll: B, attachments: A(R("OutgoingAttachment")), sendAt: S, idempotencyKey: S }),
  ForwardPayload: OPT({ to: REC, text: S, sendAt: S, idempotencyKey: S }, ["to"]),
  DraftPayload: OPT({ from: S, to: REC, cc: REC, bcc: REC, replyTo: REC, subject: S, text: S, html: S, attachments: A(R("OutgoingAttachment")), replyToMessageId: S, replyAll: B }),
  UpdateMessagePayload: OPT({ isRead: B, isStarred: B, isArchived: B, isSpam: B, labels: A(S) }),
  CreateRulePayload: OPT({ field: RF, value: S, action: RA, target: SN, position: N, enabled: B }, ["field", "value", "action"]),
  UpdateRulePayload: OPT({ field: RF, value: S, action: RA, target: SN, position: N, enabled: B }),
  CreateApiKeyPayload: OPT({ name: S, agentId: SN }, ["name"]),
  StartSignupPayload: OPT({ name: S, description: S, username: S, ownerEmail: S }, ["name"]),
  ApproveSignupPayload: OPT({ username: S, domain: S }),
  UpdateAdminUserPayload: OPT({ plan: E(["free", "pro", "scale", "unlimited"]), role: E(["user", "admin"]) })
}

type Op = [string, string, string, string, string, J | string | null, J | string | null, Record<string, J>?, boolean?]
const jRef = (x: J | string): J => (typeof x === "string" ? (x.endsWith("[]") ? A(R(x.slice(0, -2))) : R(x)) : x)
const OPS: Op[] = [
  ["System", "get", "/health", "health", "Health check", null, O({ ok: B, version: S }), , true],
  ["Account", "get", "/me", "account.me", "Who am I", null, "Me"],
  ["Account", "get", "/usage", "account.usage", "Daily usage", null, "UsageSeries", { days: S }],
  ["Account", "get", "/account/export", "account.exportData", "Export data", null, "AccountExport"],
  ["Account", "delete", "/account", "account.deleteAccount", "Delete account", O({ confirm: S }), "Ok"],
  ["Agents", "get", "/agents", "agents.list", "List agents", null, "Agent[]"],
  ["Agents", "post", "/agents", "agents.create", "Create agent", "CreateAgentPayload", "CreateAgentResult"],
  ["Agents", "get", "/agents/{agentId}", "agents.get", "Get agent", null, "AgentWithSecret"],
  ["Agents", "patch", "/agents/{agentId}", "agents.update", "Update agent", "UpdateAgentPayload", "Agent"],
  ["Agents", "delete", "/agents/{agentId}", "agents.delete", "Delete agent", null, "Ok"],
  ["Agents", "post", "/agents/{agentId}/webhook-secret", "agents.rotateWebhookSecret", "Rotate webhook secret", null, "AgentWithSecret"],
  ["Agents", "post", "/agents/{agentId}/webhook-test", "agents.testWebhook", "Test webhook", null, "WebhookDelivery"],
  ["Agents", "get", "/agents/{agentId}/webhook-deliveries", "agents.webhookDeliveries", "List webhook deliveries", null, "WebhookDelivery[]"],
  ["Agents", "get", "/agents/{agentId}/reputation", "agents.reputation", "Agent reputation", null, "AgentReputation"],
  ["Agents", "post", "/agents/{agentId}/sending/pause", "agents.pauseSending", "Pause sending", OPT({ reason: SN }), "AgentReputation"],
  ["Agents", "post", "/agents/{agentId}/sending/resume", "agents.resumeSending", "Resume sending", null, "AgentReputation"],
  ["Inboxes", "get", "/inboxes", "inboxes.list", "List inboxes", null, "Inbox[]", { agentId: S }],
  ["Inboxes", "post", "/inboxes", "inboxes.create", "Create inbox", "CreateInboxPayload", "Inbox"],
  ["Inboxes", "get", "/inboxes/{inboxId}", "inboxes.get", "Get inbox", null, "Inbox"],
  ["Inboxes", "patch", "/inboxes/{inboxId}", "inboxes.update", "Update inbox", "UpdateInboxPayload", "Inbox"],
  ["Inboxes", "delete", "/inboxes/{inboxId}", "inboxes.delete", "Delete inbox", null, "Ok"],
  ["Messages", "get", "/messages", "messages.list", "List messages", null, "MessagePage", { inboxId: S, agentId: S, threadId: S, direction: E(["inbound", "outbound"]), folder: FOLD, unread: E(["true", "false"]), q: S, since: S, limit: S, cursor: S }],
  ["Messages", "post", "/messages", "messages.send", "Send message", "SendPayload", "Message"],
  ["Messages", "get", "/messages/wait", "messages.wait", "Wait for inbound message", null, "WaitResult", { inboxId: S, since: S, timeout: S, from: S, subject: S }],
  ["Messages", "get", "/messages/{messageId}", "messages.get", "Get message", null, "Message", { markRead: E(["true", "false"]) }],
  ["Messages", "patch", "/messages/{messageId}", "messages.update", "Update message", "UpdateMessagePayload", "MessageSummary"],
  ["Messages", "delete", "/messages/{messageId}", "messages.delete", "Delete message", null, "Ok"],
  ["Messages", "post", "/messages/{messageId}/cancel", "messages.cancel", "Cancel scheduled message", null, "Message"],
  ["Messages", "post", "/messages/{messageId}/reply", "messages.reply", "Reply to message", "ReplyPayload", "Message"],
  ["Messages", "post", "/messages/{messageId}/forward", "messages.forward", "Forward message", "ForwardPayload", "Message"],
  ["Messages", "get", "/messages/{messageId}/attachments/{attachmentId}", "messages.attachment", "Download attachment", null, null],
  ["Threads", "get", "/threads", "threads.list", "List threads", null, "ThreadPage", { inboxId: S, agentId: S, limit: S, cursor: S }],
  ["Threads", "get", "/threads/{threadId}", "threads.get", "Get thread", null, "ThreadWithMessages"],
  ["Drafts", "get", "/drafts", "drafts.list", "List drafts", null, "MessagePage", { inboxId: S, limit: S, cursor: S }],
  ["Drafts", "post", "/drafts", "drafts.create", "Create draft", "DraftPayload", "Message"],
  ["Drafts", "patch", "/drafts/{messageId}", "drafts.update", "Update draft", "DraftPayload", "Message"],
  ["Drafts", "delete", "/drafts/{messageId}", "drafts.delete", "Delete draft", null, "Ok"],
  ["Drafts", "post", "/drafts/{messageId}/send", "drafts.send", "Send draft", OPT({ sendAt: S }), "Message"],
  ["Approvals", "get", "/approvals", "approvals.list", "List held messages", null, "Message[]"],
  ["Approvals", "post", "/approvals/{messageId}/approve", "approvals.approve", "Approve held message", null, "Message"],
  ["Approvals", "post", "/approvals/{messageId}/reject", "approvals.reject", "Reject held message", OPT({ reason: S }), "Message"],
  ["Rules", "get", "/inboxes/{inboxId}/rules", "rules.list", "List inbox rules", null, "InboxRule[]"],
  ["Rules", "post", "/inboxes/{inboxId}/rules", "rules.create", "Create inbox rule", "CreateRulePayload", "InboxRule"],
  ["Rules", "patch", "/rules/{ruleId}", "rules.update", "Update inbox rule", "UpdateRulePayload", "InboxRule"],
  ["Rules", "delete", "/rules/{ruleId}", "rules.delete", "Delete inbox rule", null, "Ok"],
  ["Domains", "get", "/domains", "domains.list", "List domains", null, "Domain[]"],
  ["Domains", "post", "/domains", "domains.create", "Add domain", O({ name: S }), "Domain"],
  ["Domains", "get", "/domains/{domainId}", "domains.get", "Get domain", null, "Domain"],
  ["Domains", "delete", "/domains/{domainId}", "domains.delete", "Remove domain", null, "Ok"],
  ["Domains", "post", "/domains/{domainId}/verify", "domains.verify", "Verify domain DNS", null, "Domain"],
  ["API keys", "get", "/api-keys", "apiKeys.list", "List API keys", null, "ApiKey[]"],
  ["API keys", "post", "/api-keys", "apiKeys.create", "Create API key", "CreateApiKeyPayload", "CreatedApiKey"],
  ["API keys", "delete", "/api-keys/{keyId}", "apiKeys.revoke", "Revoke API key", null, "Ok"],
  ["Sign-up", "post", "/signup", "signup.start", "Start agent self sign-up", "StartSignupPayload", "StartSignupResult", , true],
  ["Sign-up", "get", "/signup/{signupId}", "signup.poll", "Poll sign-up status", null, "SignupStatus", { token: S }, true],
  ["Sign-up", "get", "/signup-requests", "signupApprovals.list", "List pending sign-ups", null, "PendingSignup[]"],
  ["Sign-up", "get", "/signup-requests/{userCode}", "signupApprovals.get", "Lookup sign-up request", null, "PendingSignup"],
  ["Sign-up", "post", "/signup-requests/{userCode}/approve", "signupApprovals.approve", "Approve sign-up", "ApproveSignupPayload", "Agent"],
  ["Sign-up", "post", "/signup-requests/{userCode}/deny", "signupApprovals.deny", "Deny sign-up", null, "Ok"],
  ["Admin", "get", "/admin/users", "admin.users", "List users", null, "AdminUser[]"],
  ["Admin", "patch", "/admin/users/{userId}", "admin.updateUser", "Update user", "UpdateAdminUserPayload", "AdminUser"],
  ["Admin", "get", "/admin/system", "admin.system", "System status", null, "SystemStatus"]
]

export const buildOpenApiSpec = () => {
  const paths: Record<string, Record<string, J>> = {}
  for (const [tag, method, sub, operationId, summary, body, resp, query, pub] of OPS) {
    const path = `/api/v1${sub}`
    const parameters: J[] = [
      ...[...path.matchAll(/\{(\w+)\}/g)].map((m) => ({ name: m[1]!, in: "path", required: true, schema: S })),
      ...Object.entries(query ?? {}).map(([name, schema]) => ({ name, in: "query", required: operationId === "signup.poll" && name === "token", schema }))
    ]
    ;(paths[path] ??= {})[method] = {
      tags: [tag], operationId, summary, parameters,
      security: pub ? [] : [{ bearer: [] }, { session: [] }],
      ...(body ? { requestBody: { required: true, content: { "application/json": { schema: jRef(body) } } } } : {}),
      responses: { "200": { description: "Success", ...(resp ? { content: { "application/json": { schema: jRef(resp) } } } : {}) } }
    }
  }
  return {
    openapi: "3.1.0",
    info: { title: "AGMX API", version: "1.0.0", description: "Email inboxes for AI agents. Authenticate with `Authorization: Bearer agmx_…`. Every error has a stable `_tag` and a human readable `message`." },
    paths,
    components: {
      schemas: SCHEMAS,
      securitySchemes: {
        bearer: { type: "http", scheme: "Bearer", description: "API key: `Authorization: Bearer agmx_…`" },
        session: { type: "apiKey", name: "agmx.session_token", in: "cookie", description: "Browser session cookie." }
      }
    }
  }
}
