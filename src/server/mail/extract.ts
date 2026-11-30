import type { Extracted } from "../db/schema"
import { htmlToText } from "./compose"
import { isTrackingLink, parseCalendar, parseReceipt, parseTracking } from "./structured"

const CODE_KW = /(code|otp|one[-\s]?time|passcode|pass code|pin|verification|verify|confirm|security|token|2fa|two[-\s]?factor|login|sign[-\s]?in|código|code de|bestätigungscode|验证码)/i
const DIGIT = /\d/
const NUM_CODE = /(?<![\w/#.:-])(\d{3}[ -]\d{3}|\d{4,8})(?![\w/:%-]|[.,]\d)/g
const NUM6_CODE = /(?<![\w/#.:-])(\d{3}[ -]\d{3}|\d{6,8})(?![\w/:%-]|[.,]\d)/g
const ALNUM_CODE = /(?<![\w/#.:-])([A-Z0-9]{3,5}-[A-Z0-9]{3,5}|(?=[A-Z0-9]*\d)(?=[A-Z0-9]*[A-Z])[A-Z0-9]{6,8})(?![\w/:-]|[.,]\w)/g
const SKIP_BEFORE = /[$€£¥#]\s?$|©\s?$/, SPLIT_6 = /^\d{3}[ -]\d{3}$/, YEAR = /^(19|20)\d{2}$/, ASSET_EXT = /\.(png|jpe?g|gif|svg|webp|css)(\?|$)/i
const URL_RE = /https?:\/\/[^\s<>"')\]]+/gi, A_TAG = /<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi
const LINK_KINDS: Array<[Extracted["links"][number]["kind"], RegExp]> = [
  ["unsubscribe", /unsubscribe|opt[-\s]?out|email[-_]?preferences|manage[-\s]?subscription/i],
  ["reset", /reset|recover|forgot/i], ["verify", /verif|confirm|activat|validate|approve|email[-_]?token/i],
  ["login", /log[-\s]?in|sign[-\s]?in|magic|signin|auth|session|access/i]
]
const LINK_ORDER = { verify: 0, login: 1, reset: 2, tracking: 3, other: 4, unsubscribe: 5 } as const

const classify = (url: string, text: string | null | undefined): Extracted["links"][number]["kind"] => {
  if (isTrackingLink(url, text)) return "tracking"
  const h = text ? `${text} ${url}` : url
  for (const [k, re] of LINK_KINDS) if (re.test(h)) return k
  return "other"
}
const decUrl = (v: string) => (v.includes("&") ? v.replace(/&amp;/g, "&").replace(/&#x3D;/gi, "=").replace(/&#61;/g, "=").replace(/&quot;/g, '"') : v)

export interface ExtractOptions { calendars?: ReadonlyArray<string>; merchant?: string | null }

export const extract = (subject: string, text: string | null | undefined, html: string | null | undefined, options: ExtractOptions = {}): Extracted => {
  const body = text?.trim() ? text : html ? htmlToText(html) : "", plain = `${subject}\n${body}`
  const scored = new Map<string, number>()
  const addCode = (src: string, raw: string, idx: number, near: boolean, inSubj: boolean) => {
    if (idx > 0 && SKIP_BEFORE.test(src.slice(Math.max(0, idx - 2), idx))) return
    const split = SPLIT_6.test(raw), code = split ? raw.replace(/[ -]/, "") : raw
    if (YEAR.test(code) || (!near && code.length < 6)) return
    const s = (near ? 10 : 0) + (code.length === 6 ? 3 : 0) + (inSubj ? 2 : 0) + (split ? 2 : 0)
    if (s > (scored.get(code) ?? 0)) scored.set(code, s)
  }
  if (CODE_KW.test(plain)) {
    const lines = plain.split("\n"), kw = lines.map((l) => CODE_KW.test(l))
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!, near = kw[i]! || (i > 0 && kw[i - 1]!) || (i + 1 < lines.length && kw[i + 1]!)
      if (!near && !DIGIT.test(line)) continue
      if (DIGIT.test(line)) { const re = near ? NUM_CODE : NUM6_CODE; re.lastIndex = 0; for (let m; (m = re.exec(line)); ) addCode(line, m[1]!, m.index, near, i === 0) }
      if (near) { ALNUM_CODE.lastIndex = 0; for (let m; (m = ALNUM_CODE.exec(line)); ) addCode(line, m[1]!, m.index, true, i === 0) }
    }
  } else if (DIGIT.test(plain)) {
    NUM6_CODE.lastIndex = 0
    for (let m; (m = NUM6_CODE.exec(plain)); ) addCode(plain, m[1]!, m.index, false, m.index < subject.length)
  }
  const codes = [...scored.entries()].filter(([, s]) => s >= 3).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([c]) => c)

  const links = new Map<string, Extracted["links"][number]>()
  if (html && (html.includes("href") || html.includes("HREF"))) {
    A_TAG.lastIndex = 0
    for (let m; (m = A_TAG.exec(html)); ) {
      const url = decUrl(m[1]!.trim())
      if (!/^https?:\/\//i.test(url) || links.has(url) || ASSET_EXT.test(url)) continue
      const label = m[2]!.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim() || null
      links.set(url, { url, text: label, kind: classify(url, label) })
      if (links.size >= 60) break
    }
  }
  if (links.size < 60 && plain.includes("://")) {
    URL_RE.lastIndex = 0
    for (let m; (m = URL_RE.exec(plain)); ) {
      const url = decUrl(m[0].replace(/[.,;:!?]+$/, ""))
      if (links.has(url) || ASSET_EXT.test(url)) continue
      links.set(url, { url, text: null, kind: classify(url, null) })
      if (links.size >= 60) break
    }
  }
  const sortedLinks = [...links.values()].sort((a, b) => LINK_ORDER[a.kind] - LINK_ORDER[b.kind]).slice(0, 25)
  return { codes, links: sortedLinks, events: (options.calendars ?? []).flatMap(parseCalendar), receipt: parseReceipt(subject, body, options.merchant ?? null), tracking: parseTracking(plain, sortedLinks) }
}

export const isCalendar = (ct: string, fn: string) => ct.toLowerCase().startsWith("text/calendar") || fn.toLowerCase().endsWith(".ics")

export const attachmentText = async (contentType: string, filename: string, content: Buffer): Promise<string | null> => {
  const type = contentType.toLowerCase()
  try {
    if (type === "application/pdf" || filename.toLowerCase().endsWith(".pdf")) {
      if (content.byteLength > 15 * 1024 * 1024) return null
      const { extractText, getDocumentProxy } = await import("unpdf")
      const pdf = await getDocumentProxy(new Uint8Array(content))
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        const res = await Promise.race([extractText(pdf, { mergePages: true }), new Promise<null>((r) => { timer = setTimeout(() => r(null), 8_000) })])
        const clean = (res ? (Array.isArray(res.text) ? res.text.join("\n") : res.text) : "").replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim()
        return clean ? clean.slice(0, 20_000) : null
      } finally { clearTimeout(timer); await (pdf as { destroy?: () => Promise<void> }).destroy?.().catch(() => {}) }
    }
    if (/^text\/(plain|csv|markdown|tab-separated-values)|application\/(json|xml)/.test(type) && content.byteLength <= 524_288) {
      const t = content.toString("utf8").trim()
      return t ? t.slice(0, 20_000) : null
    }
  } catch {}
  return null
}
