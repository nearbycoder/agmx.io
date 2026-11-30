import { createVerify } from "node:crypto"

export interface SnsEnvelope {
  Type: "Notification" | "SubscriptionConfirmation" | "UnsubscribeConfirmation"; MessageId: string; TopicArn: string
  Subject?: string; Message: string; Timestamp: string; SignatureVersion: "1" | "2"; Signature: string; SigningCertURL: string
  SubscribeURL?: string; Token?: string
}

const certs = new Map<string, string>()
export const parseSnsUrl = (raw: string): URL | null => {
  try {
    const u = new URL(raw)
    return u.protocol === "https:" && !u.port && !u.username && !u.password && /^sns\.[a-z0-9-]+\.amazonaws\.com(\.cn)?$/.test(u.hostname) ? u : null
  } catch { return null }
}
export const verifySnsSignature = async (m: SnsEnvelope): Promise<boolean> => {
  const u = parseSnsUrl(m.SigningCertURL); if (!u || !u.pathname.endsWith(".pem")) return false
  let cert = certs.get(u.href)
  if (!cert) {
    const r = await fetch(u, { signal: AbortSignal.timeout(10_000) })
    if (!r.ok) return false
    cert = await r.text()
    if (certs.size >= 64) { const old = certs.keys().next().value; if (old !== undefined) certs.delete(old) }
    certs.set(u.href, cert)
  }
  const keys: Array<keyof SnsEnvelope> = m.Type === "Notification"
    ? ["Message", "MessageId", ...(m.Subject !== undefined ? (["Subject"] as const) : []), "Timestamp", "TopicArn", "Type"]
    : ["Message", "MessageId", "SubscribeURL", "Timestamp", "Token", "TopicArn", "Type"]
  try {
    const v = createVerify(m.SignatureVersion === "2" ? "RSA-SHA256" : "RSA-SHA1")
    v.update(keys.map((k) => `${k}\n${m[k] ?? ""}\n`).join(""), "utf8")
    return v.verify(cert, m.Signature, "base64")
  } catch { return false }
}

export const isSnsEnvelope = (v: unknown): v is SnsEnvelope =>
  typeof v === "object" && v !== null && "Type" in v && "Signature" in v && "SigningCertURL" in v && "TopicArn" in v
