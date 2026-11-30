import { createFileRoute } from "@tanstack/react-router"
import { suppressions } from "~/server/db/schema"
import { env } from "~/server/env"
import { isSnsEnvelope, parseSnsUrl, verifySnsSignature, type SnsEnvelope } from "~/server/mail/sns"
import { currentDb, newId } from "~/server/services/Db"
import { mailService } from "~/server/services/Mail"

interface SesNote {
  notificationType?: string; eventType?: string; mail: { messageId: string }; content?: string
  receipt?: { recipients: string[]; spamVerdict?: { status: string }; virusVerdict?: { status: string }; spfVerdict?: { status: string }; dkimVerdict?: { status: string }; dmarcVerdict?: { status: string }; action: { type: string; encoding?: string; bucketName?: string; objectKey?: string } }
  bounce?: { bounceType: string; bounceSubType: string; bouncedRecipients: Array<{ emailAddress: string; diagnosticCode?: string }> }
  complaint?: { complainedRecipients: Array<{ emailAddress: string }>; complaintFeedbackType?: string }
}

let s3p: Promise<{ client: import("@aws-sdk/client-s3").S3Client; sdk: typeof import("@aws-sdk/client-s3") }> | null = null
const getS3 = () => (s3p ??= import("@aws-sdk/client-s3").then((sdk) => ({ sdk, client: new sdk.S3Client({ region: env.aws.region, credentials: env.aws.accessKeyId && env.aws.secretAccessKey ? { accessKeyId: env.aws.accessKeyId, secretAccessKey: env.aws.secretAccessKey } : undefined }) })))
const suppress = (address: string, reason: "bounce" | "complaint", detail: string | null) => currentDb().insert(suppressions).values({ id: newId("sup"), address: address.toLowerCase(), reason, detail }).onConflictDoNothing()

const res = (status: number, message: string) => ({ status, message })
async function handleSns(body: string): Promise<{ status: number; message: string }> {
  try {
    let envp: SnsEnvelope
    try { const p: unknown = JSON.parse(body); if (!isSnsEnvelope(p)) return res(400, "Not an SNS message"); envp = p } catch { return res(400, "Invalid JSON") }
    if (!env.aws.inboundTopicArns.length && env.isProduction) return res(403, "SES_INBOUND_TOPIC_ARNS not configured")
    if (env.aws.inboundTopicArns.length && !env.aws.inboundTopicArns.includes(envp.TopicArn.toLowerCase())) return res(403, "Topic not allowed")
    if (!(await verifySnsSignature(envp).catch(() => false))) return res(403, "Invalid SNS signature")
    if (envp.Type === "SubscriptionConfirmation" && envp.SubscribeURL) {
      const u = parseSnsUrl(envp.SubscribeURL); if (!u) return res(400, "Bad SubscribeURL")
      await fetch(u, { signal: AbortSignal.timeout(10_000) }).then((r) => r.text())
      return res(200, "Subscription confirmed")
    }
    if (envp.Type !== "Notification") return res(200, "Ignored")
    let n: SesNote; try { n = JSON.parse(envp.Message) as SesNote } catch { return res(400, "Invalid notification JSON") }
    const type = n.notificationType ?? n.eventType
    if (type === "Received" && n.receipt) {
      const r = n.receipt, isS3 = r.action.type === "S3" && r.action.bucketName && r.action.objectKey
      const raw = isS3 ? await getS3().then(async ({ client, sdk }) => Buffer.from(await (await client.send(new sdk.GetObjectCommand({ Bucket: r.action.bucketName, Key: r.action.objectKey }))).Body!.transformToByteArray())) : n.content ? Buffer.from(n.content, r.action.encoding === "BASE64" ? "base64" : "utf8") : null
      if (!raw) return res(400, "Notification has no content.")
      const out = await mailService.ingestRaw(raw, r.recipients, { spam: r.spamVerdict?.status ?? null, virus: r.virusVerdict?.status ?? null, spf: r.spfVerdict?.status ?? null, dkim: r.dkimVerdict?.status ?? null, dmarc: r.dmarcVerdict?.status ?? null })
      if (isS3) await getS3().then(({ client, sdk }) => client.send(new sdk.DeleteObjectCommand({ Bucket: r.action.bucketName, Key: r.action.objectKey }))).catch(() => {})
      return res(200, `Delivered to ${out.delivered} inbox(es)`)
    }
    if (type === "Bounce" && n.bounce) {
      const d = `${n.bounce.bounceType}/${n.bounce.bounceSubType}: ${n.bounce.bouncedRecipients.map((r) => `${r.emailAddress}${r.diagnosticCode ? ` (${r.diagnosticCode})` : ""}`).join(", ")}`
      if (n.bounce.bounceType === "Permanent") for (const r of n.bounce.bouncedRecipients) await suppress(r.emailAddress, "bounce", d.slice(0, 500))
      await mailService.applyDeliveryEvent(n.mail.messageId, "bounced", d.slice(0, 1000))
      return res(200, "Bounce recorded")
    }
    if (type === "Complaint" && n.complaint) {
      for (const r of n.complaint.complainedRecipients) await suppress(r.emailAddress, "complaint", n.complaint.complaintFeedbackType ?? null)
      await mailService.applyDeliveryEvent(n.mail.messageId, "complained", n.complaint.complaintFeedbackType ?? "complaint")
      return res(200, "Complaint recorded")
    }
    if (type === "Delivery") { await mailService.applyDeliveryEvent(n.mail.messageId, "delivered", null); return res(200, "Delivery recorded") }
    return res(200, `Ignored ${type ?? "unknown"}`)
  } catch (e) { console.error("Inbound SNS failed", e); return res(500, "Internal error") }
}

export const Route = createFileRoute("/api/inbound/ses")({
  server: { handlers: { POST: async ({ request }) => { const r = await handleSns(await request.text()); return Response.json({ message: r.message }, { status: r.status }) } } }
})
