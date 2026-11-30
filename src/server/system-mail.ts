import { parseAddress } from "~/shared/address"
import { DeliveryFailed } from "~/shared/api/errors"
import { env } from "./env"
import { composeMime, escapeHtml } from "./mail/compose"
import { newId, randomToken } from "./services/Db"

export interface SesAccountInfo { productionAccess: boolean; sendingEnabled: boolean; max24HourSend: number; sentLast24Hours: number; maxSendRate: number; reviewStatus: "PENDING" | "GRANTED" | "DENIED" | "FAILED" | null; reviewCaseId: string | null }
type SesC = { v2: import("@aws-sdk/client-sesv2").SESv2Client; classic: import("@aws-sdk/client-ses").SESClient; sesv2: typeof import("@aws-sdk/client-sesv2"); ses: typeof import("@aws-sdk/client-ses") }
let sesP: Promise<SesC> | null = null
const getSes = () => (sesP ??= Promise.all([import("@aws-sdk/client-sesv2"), import("@aws-sdk/client-ses")]).then(([sesv2, ses]) => {
  const credentials = env.aws.accessKeyId && env.aws.secretAccessKey ? { accessKeyId: env.aws.accessKeyId, secretAccessKey: env.aws.secretAccessKey } : undefined
  return { v2: new sesv2.SESv2Client({ region: env.aws.region, credentials }), classic: new ses.SESClient({ region: env.aws.region, credentials }), sesv2, ses }
}))
const callSes = async <A>(label: string, f: () => Promise<A>, repeat = true): Promise<A> => {
  const re = repeat ? /throttl|timeout|ECONNRESET|socket|503|500|Rate exceeded/i : /throttl|Rate exceeded|TooManyRequests/i
  for (let i = 0; ; i++) {
    try { return await f() } catch (e) {
      const m = `${label}: ${e instanceof Error ? e.message : String(e)}`
      if (i >= 2 || !re.test(m)) throw new DeliveryFailed({ message: m })
      await new Promise((r) => setTimeout(r, 200 * 2 ** i))
    }
  }
}
const logIds = new Map<string, string[]>()

export const mailTransport = {
  name: env.mailTransport,
  async send(i: { from: string; recipients: ReadonlyArray<string>; raw: Buffer }): Promise<{ providerMessageId: string }> {
    if (env.mailTransport !== "ses") { if (process.env.BENCH_QUIET !== "1") console.info(`[mail:log] ${i.from} → ${i.recipients.join(", ")}`); return { providerMessageId: newId("log") } }
    const { v2, sesv2 } = await getSes()
    const r = await callSes("SendEmail", () => v2.send(new sesv2.SendEmailCommand({ FromEmailAddress: i.from, Destination: { ToAddresses: [...i.recipients] }, Content: { Raw: { Data: i.raw } }, ConfigurationSetName: env.aws.configurationSet })), false)
    return { providerMessageId: r.MessageId ?? newId("ses") }
  },
  async createDomainIdentity(domain: string) {
    if (env.mailTransport !== "ses") { const t = [0, 1, 2].map(() => randomToken(32).toLowerCase()); logIds.set(domain, t); return { dkimTokens: t } }
    const { v2, sesv2 } = await getSes()
    return { dkimTokens: (await callSes("CreateEmailIdentity", () => v2.send(new sesv2.CreateEmailIdentityCommand({ EmailIdentity: domain })))).DkimAttributes?.Tokens ?? [] }
  },
  async getDomainIdentity(domain: string) {
    if (env.mailTransport !== "ses") return { dkimStatus: "SUCCESS", verifiedForSending: true, dkimTokens: logIds.get(domain) ?? [] }
    const { v2, sesv2 } = await getSes()
    const r = await callSes("GetEmailIdentity", () => v2.send(new sesv2.GetEmailIdentityCommand({ EmailIdentity: domain })))
    return { dkimStatus: r.DkimAttributes?.Status ?? "PENDING", verifiedForSending: r.VerifiedForSendingStatus ?? false, dkimTokens: r.DkimAttributes?.Tokens ?? [] }
  },
  async deleteDomainIdentity(domain: string) {
    if (env.mailTransport !== "ses") { logIds.delete(domain); return }
    try { const { v2, sesv2 } = await getSes(); await callSes("DeleteEmailIdentity", () => v2.send(new sesv2.DeleteEmailIdentityCommand({ EmailIdentity: domain }))) } catch {}
  },
  async setReceiving(domain: string, enabled: boolean) {
    if (env.mailTransport !== "ses" || !env.aws.receiptRuleSet || !env.aws.receiptRule) return
    try {
      const { classic, ses } = await getSes()
      const rule = (await callSes("DescribeReceiptRule", () => classic.send(new ses.DescribeReceiptRuleCommand({ RuleSetName: env.aws.receiptRuleSet!, RuleName: env.aws.receiptRule! })))).Rule
      if (!rule?.Recipients?.length) return
      const recips = new Set(rule.Recipients.map((r) => r.toLowerCase())); enabled ? recips.add(domain) : recips.delete(domain)
      await callSes("UpdateReceiptRule", () => classic.send(new ses.UpdateReceiptRuleCommand({ RuleSetName: env.aws.receiptRuleSet!, Rule: { ...rule, Recipients: [...recips] } })))
    } catch {}
  },
  async account(): Promise<SesAccountInfo | null> {
    if (env.mailTransport !== "ses") return null
    const { v2, sesv2 } = await getSes(), r = await callSes("GetAccount", () => v2.send(new sesv2.GetAccountCommand({})))
    return { productionAccess: r.ProductionAccessEnabled ?? false, sendingEnabled: r.SendingEnabled ?? false, max24HourSend: r.SendQuota?.Max24HourSend ?? 0, sentLast24Hours: r.SendQuota?.SentLast24Hours ?? 0, maxSendRate: r.SendQuota?.MaxSendRate ?? 0, reviewStatus: (r.Details?.ReviewDetails?.Status as SesAccountInfo["reviewStatus"]) ?? null, reviewCaseId: r.Details?.ReviewDetails?.CaseId ?? null }
  }
}

export const sendSystemEmail = async (i: { to: string; subject: string; text: string; html: string }) => {
  if (mailTransport.name === "log") { console.info(`[sys-mail] to=${i.to} subj=${i.subject}\n${i.text}`); return }
  const from = parseAddress(env.systemFrom) ?? { name: "AGMX", address: `no-reply@${env.mailDomain}` }
  const raw = await composeMime({ from, to: [{ name: null, address: i.to }], cc: [], bcc: [], replyTo: [], subject: i.subject, text: i.text, html: i.html, messageId: `<${newId("sys").replace("sys_", "")}@${env.mailDomain}>`, attachments: [] })
  await mailTransport.send({ from: env.systemFrom, recipients: [i.to], raw })
}

const safeLink = (v: string) => { try { const u = new URL(v); return u.protocol === "https:" || u.protocol === "http:" ? u.href : env.appUrl } catch { return env.appUrl } }
export const buttonEmail = (o: { heading: string; body: string; cta: string; url: string; footer: string }) => {
  const url = safeLink(o.url), eu = escapeHtml(url), au = escapeHtml(env.appUrl), cd = escapeHtml(env.contactDomain), abuse = env.systemInboxes.includes("abuse")
  return {
    text: `${o.heading}\n\n${o.body}\n\n${o.cta}: ${url}\n\n${o.footer}${abuse ? `\n\nReport abuse: abuse@${env.contactDomain}` : ""}`,
    html: `<!doctype html><html><body style="margin:0;background:#f4f4f0;padding:40px 16px;font-family:system-ui,sans-serif"><table width="100%"><tr><td align="center"><table width="100%" style="max-width:480px;background:#fff;border-radius:12px;border:1px solid #e6e6df;padding:32px"><tr><td><img src="${au}/email-logo.png" width="28" height="28" alt="" style="vertical-align:middle;border-radius:7px"> <b style="font-size:19px">agmx</b><h1 style="font-size:22px;margin:24px 0 8px">${escapeHtml(o.heading)}</h1><p style="color:#4a4a48;font-size:15px;line-height:1.6">${escapeHtml(o.body)}</p><p style="margin:24px 0"><a href="${eu}" style="display:inline-block;background:#0c0c0d;color:#fff;text-decoration:none;font-weight:600;padding:11px 18px;border-radius:8px">${escapeHtml(o.cta)}</a></p><hr style="border:0;border-top:1px solid #efefea"><p style="color:#8a8a85;font-size:12px">${escapeHtml(o.footer)}<br><span style="word-break:break-all">${eu}</span>${abuse ? `<br>Report abuse: <a href="mailto:abuse@${cd}" style="color:#8a8a85">abuse@${cd}</a>` : ""}</p></td></tr></table></td></tr></table></body></html>`
  }
}

const lastSent = new Map<string, number>()
let winStart = Date.now(), sentWin = 0, suppWin = 0, sending = false, hooked = false
export const alert = (i: { key: string; subject: string; detail: string }) => {
  const now = Date.now()
  if (!env.alertsEnabled || sending || (!env.alertEmails.length && !env.alertWebhookUrl)) return
  if (now - winStart > 3_600_000) { winStart = now; sentWin = 0; suppWin = 0; lastSent.clear() }
  const prev = lastSent.get(i.key); if ((prev && now - prev < 3_600_000) || sentWin >= 20) { if (sentWin >= 20) suppWin++; return }
  lastSent.set(i.key, now); sentWin++; sending = true
  let host = "agmx"; try { host = new URL(env.appUrl).host } catch {}
  const title = `[${host}] ${i.subject}`, body = `${i.detail.slice(0, 8000)}\n\n${new Date().toISOString()}${suppWin ? `\n(${suppWin} suppressed)` : ""}`
  const tasks: Promise<unknown>[] = env.alertEmails.map((to) => sendSystemEmail({ to, subject: title, text: body, html: `<pre>${escapeHtml(body)}</pre>` }))
  if (env.alertWebhookUrl) tasks.push(fetch(env.alertWebhookUrl, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: `${title}\n\`\`\`\n${body.slice(0, 1800)}\n\`\`\``, content: `${title}\n\`\`\`\n${body.slice(0, 1800)}\n\`\`\`` }), signal: AbortSignal.timeout(10_000) }))
  void Promise.allSettled(tasks).finally(() => { sending = false })
}
export const installProcessAlerts = () => {
  if (hooked || typeof process === "undefined") return; hooked = true
  process.on("unhandledRejection", (r) => { console.error("Unhandled rejection", r); alert({ key: `unhandled:${String(r).slice(0, 100)}`, subject: "Unhandled promise rejection", detail: r instanceof Error ? (r.stack ?? r.message) : String(r) }) })
}
