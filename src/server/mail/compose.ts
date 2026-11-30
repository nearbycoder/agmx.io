import { formatAddress, parseAddressList, type ParsedAddress } from "~/shared/address"
import type { Address } from "../db/schema"

export interface ComposeInput {
  from: ParsedAddress; to: Address[]; cc: Address[]; bcc: Address[]; replyTo: Address[]; subject: string
  text?: string | null; html?: string | null; messageId: string; inReplyTo?: string | null; references?: string[]
  headers?: Record<string, string>; attachments: Array<{ filename: string; contentType: string; content: Buffer }>
}
export interface ParsedEmail {
  from: Address; to: Address[]; cc: Address[]; replyTo: Address[]; subject: string; text: string | null; html: string | null
  messageId: string | null; inReplyTo: string | null; references: string[]; headers: Record<string, string>; sizeBytes: number
  attachments: Array<{ filename: string; contentType: string; content: Buffer; contentId: string | null; inline: boolean }>
}

const NON_ASCII = /[^\x20-\x7e]/, LONG_LINE = /[^\r\n]{990}/
const encW = (s: string) => (NON_ASCII.test(s) ? `=?UTF-8?B?${Buffer.from(s, "utf8").toString("base64")}?=` : s)
const fmtA = (a: Address) => (a.name ? `${NON_ASCII.test(a.name) ? encW(a.name) : formatAddress({ name: a.name, address: "" }).slice(0, -3)} <${a.address}>` : a.address)
const b64 = (b: Buffer) => b.toString("base64").replace(/.{1,76}/g, "$&\r\n").trimEnd()
const part = (ct: string, body: string) => !NON_ASCII.test(body) && !LONG_LINE.test(body)
  ? `Content-Type: ${ct}; charset=utf-8\r\nContent-Transfer-Encoding: 7bit\r\n\r\n${body.includes("\n") ? body.replace(/\r?\n/g, "\r\n") : body}`
  : `Content-Type: ${ct}; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${b64(Buffer.from(body, "utf8"))}`
let bSeq = 0, dSec = 0, dStr = ""
const utcDate = () => { const s = (Date.now() / 1000) | 0; if (s !== dSec) { dSec = s; dStr = new Date(s * 1000).toUTCString() }; return dStr }

export const composeMime = (i: ComposeInput): Promise<Buffer> => {
  let h = "X-Mailer: AGMX"
  if (i.headers) for (const k in i.headers) h += `\r\n${k}: ${encW(i.headers[k]!)}`
  h += `\r\nFrom: ${fmtA(i.from)}`
  if (i.to.length) h += `\r\nTo: ${i.to.length === 1 ? fmtA(i.to[0]!) : i.to.map(fmtA).join(", ")}`
  if (i.cc.length) h += `\r\nCc: ${i.cc.map(fmtA).join(", ")}`
  if (i.replyTo.length) h += `\r\nReply-To: ${i.replyTo.map(fmtA).join(", ")}`
  h += `\r\nSubject: ${encW(i.subject)}\r\nMessage-ID: ${i.messageId}`
  if (i.inReplyTo) h += `\r\nIn-Reply-To: ${i.inReplyTo}`
  if (i.references?.length) h += `\r\nReferences: ${i.references.join(" ")}`
  h += `\r\nDate: ${utcDate()}\r\nMIME-Version: 1.0\r\n`
  const main = i.text && i.html ? (() => { const b = `--agmx_${(++bSeq).toString(36)}`; return `Content-Type: multipart/alternative; boundary="${b}"\r\n\r\n--${b}\r\n${part("text/plain", i.text!)}\r\n--${b}\r\n${part("text/html", i.html!)}\r\n--${b}--` })() : i.html ? part("text/html", i.html) : part("text/plain", i.text ?? "")
  if (!i.attachments.length) return Promise.resolve(Buffer.from(`${h}${main}\r\n`, "utf8"))
  const b = `--agmx_m_${(++bSeq).toString(36)}`
  let out = `${h}Content-Type: multipart/mixed; boundary="${b}"\r\n\r\n--${b}\r\n${main}`
  for (const a of i.attachments) { const fn = encW(a.filename.replace(/[\r\n"]/g, "_")); out += `\r\n--${b}\r\nContent-Type: ${a.contentType}; name="${fn}"\r\nContent-Disposition: attachment; filename="${fn}"\r\nContent-Transfer-Encoding: base64\r\n\r\n${b64(a.content)}` }
  return Promise.resolve(Buffer.from(`${out}\r\n--${b}--\r\n`, "utf8"))
}

const KEPT = new Set(["date", "message-id", "in-reply-to", "references", "list-unsubscribe", "list-id", "return-path", "x-mailer", "auto-submitted", "precedence", "x-auto-response-suppress", "authentication-results", "content-language", "x-agmx-tag", "x-agmx-forward-hops"])
const decs = new Map<string, TextDecoder>()
const decCs = (buf: Buffer, cs: string) => { const c = cs.trim().toLowerCase().replace(/^["']|["']$/g, ""); if (!c || /^(utf-?8|us-?ascii|ascii)$/.test(c)) return buf.toString("utf8"); let d = decs.get(c); if (!d) { try { d = new TextDecoder(c); decs.set(c, d) } catch { return buf.toString("utf8") } }; return d.decode(buf) }
const decQP = (input: string, hdr = false) => { const s = hdr ? input.replace(/_/g, " ") : input.replace(/=\r?\n/g, ""), out: number[] = []; for (let i = 0; i < s.length; i++) { if (s.charCodeAt(i) === 61 && i + 2 < s.length) { const h = Number.parseInt(s.slice(i + 1, i + 3), 16); if (!Number.isNaN(h)) { out.push(h); i += 2; continue } }; out.push(s.charCodeAt(i) & 0xff) }; return Buffer.from(out) }
const decWords = (s: string) => s.includes("=?") ? s.replace(/\?=\s+=\?/g, "?==?").replace(/=\?([^?]+)\?([QB])\?([^?]*)\?=/gi, (_, cs: string, enc: string, d: string) => decCs(enc.toUpperCase() === "B" ? Buffer.from(d, "base64") : decQP(d, true), cs)) : s
const parseHdrs = (raw: string) => { const out: Array<[string, string]> = []; for (const l of raw.replace(/\r?\n[ \t]+/g, " ").split(/\r?\n/)) { const i = l.indexOf(":"); if (i > 0) out.push([l.slice(0, i).trim().toLowerCase(), l.slice(i + 1).trim()]) }; return out }
const parseParams = (v: string) => { const [first, ...rest] = v.split(";"), params: Record<string, string> = {}; for (const p of rest) { const eq = p.indexOf("="); if (eq > 0) params[p.slice(0, eq).trim().toLowerCase()] = p.slice(eq + 1).trim().replace(/^"(.*)"$/, "$1") }; return { main: first!.trim().toLowerCase(), params } }
const splitHB = (b: Buffer) => { const c = b.indexOf("\r\n\r\n"), l = b.indexOf("\n\n"); return c >= 0 && (l < 0 || c < l) ? { head: b.subarray(0, c).toString("latin1"), body: b.subarray(c + 4) } : l >= 0 ? { head: b.subarray(0, l).toString("latin1"), body: b.subarray(l + 2) } : { head: b.toString("latin1"), body: Buffer.alloc(0) } }
const addrs = (v?: string): Address[] => (v ? parseAddressList(decWords(v)).valid : [])

export const parseMime = async (raw: Buffer | Uint8Array | string): Promise<ParsedEmail> => {
  const bytes = typeof raw === "string" ? Buffer.from(raw, "utf8") : Buffer.isBuffer(raw) ? raw : Buffer.from(raw)
  const { head, body } = splitHB(bytes), all = new Map<string, string>(), headers: Record<string, string> = {}
  for (const [k, v] of parseHdrs(head)) { if (!all.has(k)) all.set(k, v); if (KEPT.has(k) && headers[k] === undefined) headers[k] = decWords(v).slice(0, 2000) }
  let text: string | null = null, html: string | null = null
  const attachments: ParsedEmail["attachments"] = []
  const walk = (hm: Map<string, string>, part: Buffer) => {
    const ct = parseParams(hm.get("content-type") ?? "text/plain; charset=utf-8"), cd = parseParams(hm.get("content-disposition") ?? ""), cte = (hm.get("content-transfer-encoding") ?? "").trim().toLowerCase()
    if (ct.main.startsWith("multipart/") && ct.params.boundary) {
      const mk = Buffer.from(`--${ct.params.boundary}`)
      for (let s = part.indexOf(mk); s >= 0; ) {
        s += mk.length; if (part[s] === 45 && part[s + 1] === 45) break
        s += part[s] === 13 && part[s + 1] === 10 ? 2 : part[s] === 10 ? 1 : 0
        const nx = part.indexOf(mk, s); if (nx < 0) break
        let e = nx; if (part[e - 1] === 10) e--; if (part[e - 1] === 13) e--
        const sub = splitHB(part.subarray(s, e)), sm = new Map<string, string>(); for (const [k, v] of parseHdrs(sub.head)) if (!sm.has(k)) sm.set(k, v)
        walk(sm, sub.body); s = nx
      }
      return
    }
    const dec = cte === "base64" ? Buffer.from(part.toString("latin1").replace(/\s+/g, ""), "base64") : cte === "quoted-printable" ? decQP(part.toString("latin1")) : part
    const fn = cd.params["filename*"] ? decodeURIComponent(cd.params["filename*"].replace(/^[^']*'[^']*'/, "")) : decWords(cd.params.filename ?? ct.params.name ?? "")
    const isAtt = cd.main === "attachment" || Boolean(fn) || (ct.main !== "text/plain" && ct.main !== "text/html")
    if (!isAtt && ct.main === "text/plain" && text === null) text = decCs(dec, ct.params.charset ?? "utf-8")
    else if (!isAtt && ct.main === "text/html" && html === null) html = decCs(dec, ct.params.charset ?? "utf-8")
    else attachments.push({ filename: fn || `attachment-${attachments.length + 1}${ct.main === "text/calendar" ? ".ics" : ""}`, contentType: ct.main || "application/octet-stream", content: dec, contentId: hm.get("content-id")?.replace(/^<|>$/g, "") || null, inline: cd.main === "inline" })
  }
  walk(all, body)
  return { from: addrs(all.get("from"))[0] ?? addrs(all.get("sender"))[0] ?? { name: null, address: "unknown@unknown" }, to: addrs(all.get("to")), cc: addrs(all.get("cc")), replyTo: addrs(all.get("reply-to")), subject: decWords(all.get("subject") ?? "").trim(), text, html, messageId: all.get("message-id")?.trim() || null, inReplyTo: all.get("in-reply-to")?.trim().split(/\s+/)[0] || null, references: (all.get("references") ?? "").split(/\s+/).map((r) => r.trim()).filter((r) => r.startsWith("<")), headers, attachments, sizeBytes: bytes.byteLength }
}

const ENT: Record<string, string> = { nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'", apos: "'" }
export const decodeBasicEntities = (s: string) => s.includes("&") ? s.replace(/&(nbsp|amp|lt|gt|quot|#39|apos);/gi, (m, k: string) => ENT[k.toLowerCase()] ?? m) : s
const RE_BLK = /<(?:script|style|head)\b[\s\S]*?<\/(?:script|style|head)>|<!--[\s\S]*?-->/gi, RE_NL = /<\/?(?:br|p|div|tr|h[1-6]|li|table|blockquote)\b[^>]*>/gi
export const htmlToText = (html: string) => decodeBasicEntities((/<(?:script|style|head)\b|<!--/i.test(html) ? html.replace(RE_BLK, " ") : html).replace(RE_NL, "\n").replace(/<[^>]+>/g, "")).replace(/[ \t]+/g, " ").replace(/\n\s*\n\s*\n+/g, "\n\n").trim()
const QUOTE_CUT = /(^|\n)\s*(On .{6,200}?wrote:|-{5,} ?Forwarded message ?-{5,}|-----Original Message-----)/i
export const makeSnippet = (text: string | null | undefined, html?: string | null) => { const raw = text?.trim() ? text : html ? htmlToText(html) : "", cut = raw.search(QUOTE_CUT); return (cut > 0 ? raw.slice(0, cut) : raw).split("\n").filter((l) => !l.trim().startsWith(">")).join(" ").replace(/\s+/g, " ").trim().slice(0, 200) }
const ESC: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }
export const escapeHtml = (v: string) => v.replace(/[&<>"']/g, (c) => ESC[c]!)
export const quoteText = (header: string, body: string | null | undefined) => `\n\n${header}\n${(body ?? "").split("\n").map((l) => `> ${l}`).join("\n")}`
