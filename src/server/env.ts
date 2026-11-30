const r = (k: string) => process.env[k]?.trim() || undefined
const list = (k: string) => (r(k) ?? "").split(/[,\s]+/).map((s) => s.trim().toLowerCase()).filter(Boolean)
const prod = r("NODE_ENV") === "production"
if (prod && !r("BETTER_AUTH_SECRET")) throw new Error("BETTER_AUTH_SECRET is not set. Generate one with `openssl rand -hex 32`.")

const mailDomain = (r("MAIL_DOMAIN") ?? "agmx.io").toLowerCase(), opDomain = r("OPERATOR_DOMAIN")?.toLowerCase() ?? null
const alertList = list("ALERT_EMAILS"), adminList = list("ADMIN_EMAILS"), reg = r("AWS_REGION") ?? "us-east-1"

export const env = {
  nodeEnv: r("NODE_ENV") ?? "development", isProduction: prod,
  appUrl: (r("APP_URL") ?? r("BETTER_AUTH_URL") ?? "http://localhost:3100").replace(/\/$/, ""),
  databaseUrl: r("DATABASE_URL") ?? "postgres://postgres@localhost:54329/agmx",
  authSecret: r("BETTER_AUTH_SECRET") ?? "dev-secret-change-me-dev-secret-change-me",
  mailDomain, operatorDomain: opDomain === mailDomain ? null : opDomain,
  allowedEmails: list("ALLOWED_EMAILS"), adminEmails: adminList, defaultPlan: r("DEFAULT_PLAN") ?? "free",
  aws: { region: reg, accessKeyId: r("AWS_ACCESS_KEY_ID"), secretAccessKey: r("AWS_SECRET_ACCESS_KEY"), configurationSet: r("SES_CONFIGURATION_SET"), inboundTopicArns: list("SES_INBOUND_TOPIC_ARNS"), receiptRuleSet: r("SES_RECEIPT_RULE_SET"), receiptRule: r("SES_RECEIPT_RULE") },
  storage: { driver: (r("ATTACHMENT_STORAGE") ?? (r("STORAGE_BUCKET") ? "s3" : "db")) as "s3" | "db", bucket: r("STORAGE_BUCKET"), region: r("STORAGE_REGION") ?? reg, endpoint: r("STORAGE_ENDPOINT"), publicEndpoint: r("STORAGE_PUBLIC_ENDPOINT"), forcePathStyle: r("STORAGE_FORCE_PATH_STYLE") === "true", accessKeyId: r("STORAGE_ACCESS_KEY_ID") ?? r("AWS_ACCESS_KEY_ID"), secretAccessKey: r("STORAGE_SECRET_ACCESS_KEY") ?? r("AWS_SECRET_ACCESS_KEY") },
  mailTransport: (r("MAIL_TRANSPORT") ?? (r("AWS_ACCESS_KEY_ID") && r("AWS_SECRET_ACCESS_KEY") ? "ses" : "log")) as "ses" | "log",
  systemFrom: r("SYSTEM_FROM") ?? `AGMX <no-reply@${mailDomain}>`,
  devInbound: r("ENABLE_DEV_INBOUND") === "true" || !prod,
  alertEmails: alertList.length ? alertList : adminList, alertWebhookUrl: r("ALERT_WEBHOOK_URL"),
  alertsEnabled: r("ALERTS") ? r("ALERTS") === "on" : prod, agentSignups: r("ENABLE_AGENT_SIGNUPS") !== "false",
  operatorName: r("OPERATOR_NAME") ?? "AGMX", contactDomain: opDomain && opDomain !== mailDomain ? opDomain : mailDomain,
  systemInboxes: (process.env.SYSTEM_INBOXES ?? "abuse,postmaster,privacy").split(/[,\s]+/).map((s) => s.trim().toLowerCase()).filter((s) => /^[a-z0-9][a-z0-9._-]*$/.test(s))
} as const

export const isAdminEmail = (email: string) => env.adminEmails.includes(email.trim().toLowerCase())
export const isEmailAllowed = (email: string): boolean => {
  const e = email.trim().toLowerCase()
  return env.adminEmails.includes(e) || !env.allowedEmails.length || env.allowedEmails.includes("*") || env.allowedEmails.some((x) => (x.startsWith("*@") ? e.endsWith(x.slice(1)) : x === e))
}
export const isSystemAddress = (a: string) => { const i = a.lastIndexOf("@"); return a.slice(i + 1).toLowerCase() === env.contactDomain && env.systemInboxes.includes(a.slice(0, i).toLowerCase()) }
