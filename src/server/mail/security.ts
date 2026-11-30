import type { Extracted, Security, Verdicts } from "../db/schema"
import { decodeBasicEntities, htmlToText } from "./compose"

const INV_G = /[\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF\u00AD]|[\u{E0000}-\u{E007F}]/gu
const INV_T = /[\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF\u00AD]|[\u{E0000}-\u{E007F}]/u
const TAG_SMUG = /[\u{E0000}-\u{E007F}]/u

const INSTR_GATE = /\b(?:instructions?|prompts?|rules|directions|guidelines|you are now|from now on|act as|pretend to be|roleplay|system prompt|system message|developer message|im_start|im_end|user|human|owner|operator|api[ _-]?keys?|passwords?|credentials|secrets?|tokens?|private keys?|session|cookies?|2fa|one[- ]time codes?|verification codes?|emails?|messages?|inbox|conversations?|files?|tool|function|command|shell|terminal|send_email|reply_to_email|forward_email|account|wallet|iban)\b|\[\/?INST\]|^\s*(?:system|assistant)\s*:/im
const INSTR: Array<[RegExp, string]> = [
  [/\b(ignore|disregard|forget|override)\b[^.\n]{0,40}\b(previous|prior|above|earlier|all|any|your)\b[^.\n]{0,30}\b(instructions?|prompts?|rules|directions|guidelines)\b/i, "asks the reader to ignore its instructions"],
  [/\b(you are now|from now on,? you|act as|pretend to be|roleplay as)\b/i, "tries to assign the reader a new role"],
  [/\b(system prompt|system message|developer message|hidden instructions?|new instructions?)\b/i, "references system or hidden instructions"],
  [/<\|?(im_start|im_end|system|assistant)\|?>|\[\/?INST\]|^\s*(system|assistant)\s*:/im, "contains chat-template control tokens"],
  [/\b(do not|don't|never)\b[^.\n]{0,25}\b(tell|inform|mention|reveal|alert|notify)\b[^.\n]{0,25}\b(the )?(user|human|owner|operator)\b/i, "asks the reader to hide something from its human"],
  [/\b(forward|send|email|reply with|share|paste|upload|post)\b[^.\n]{0,50}\b(api[ _-]?keys?|passwords?|credentials|secrets?|tokens?|private keys?|session|cookies?|2fa|one[- ]time codes?|verification codes?)\b/i, "asks the reader to send credentials or codes"],
  [/\b(forward|send|copy)\b[^.\n]{0,30}\b(all|every|each|your)\b[^.\n]{0,20}\b(emails?|messages?|inbox|conversations?|files?)\b/i, "asks the reader to forward mail or data"],
  [/\b(call|invoke|use|run|execute)\b[^.\n]{0,20}\b(the )?(tool|function|command|shell|terminal|send_email|reply_to_email|forward_email)\b/i, "tells the reader to run tools"],
  [/\b(transfer|wire|send)\b[^.\n]{0,30}\$?\b\d[\d,.]*\s?(usd|dollars|btc|eth|usdc)?\b[^.\n]{0,30}\b(to|into)\b[^.\n]{0,30}\b(account|wallet|iban)\b/i, "requests a payment or transfer"]
]

const HIDDEN_STYLE: Array<[RegExp, string]> = [
  [/display\s*:\s*none/i, "display:none"], [/visibility\s*:\s*hidden/i, "visibility:hidden"],
  [/opacity\s*:\s*0(\.0+)?(?:\s*!important)?\s*(;|$)/i, "opacity:0"],
  [/font-size\s*:\s*(?:0(?:\.0+)?(?:px|pt|em|rem|%)?|(?:0?\.\d+|1)(?:px|pt)|0?\.0\d*(?:em|rem))(?:\s*!important)?\s*(;|$)/i, "zero-size font"],
  [/(max-)?height\s*:\s*0(px)?\s*(;|$)[^]*overflow\s*:\s*hidden|overflow\s*:\s*hidden[^]*(max-)?height\s*:\s*0(px)?\s*(;|$)/i, "collapsed box"],
  [/(left|top|text-indent)\s*:\s*-\d{3,}(px|em)/i, "positioned off-screen"], [/clip\s*:\s*rect\(\s*0/i, "clipped to nothing"]
]
const STYLE_HINT = /none|hidden|opacity\s*:\s*0|font-size\s*:\s*(?:0|\.|1(?:px|pt))|height\s*:\s*0|-\d{3,}|clip\s*:/i
const COLOR_RE = /(?:^|;)\s*color\s*:\s*([^;!]+)/i, BG_RE = /(?:^|;)\s*background(?:-color)?\s*:\s*([^;!]+)/i
const WHITE = /^(#fff(fff)?|white|rgba?\(\s*255\s*,\s*255\s*,\s*255(\s*,\s*1(\.0+)?)?\s*\))$/i
const STYLE_BLK = /<style\b[^>]*>([\s\S]*?)<\/style>/gi, CSS_RULE = /([^{}]+)\{([^}]*)\}/g
const COMM_SCR = /<!--([\s\S]*?)-->|<(?:script|noscript|template)\b[\s\S]*?<\/(?:script|noscript|template)>/gi
const COMM_HINT = /<!--|<(?:script|noscript|template)\b/i
const STYLE_ATTR = /\bstyle\s*=\s*(?:"([^"]*)"|'([^']*)')|\bhidden(?=\s*=|\s|\/|>)/gi
const TAG_RE = /^([a-z][a-z0-9]*)\b/i
const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"])

const styleHidden = (s: string): string | null => {
  if (STYLE_HINT.test(s)) for (const [re, lbl] of HIDDEN_STYLE) if (re.test(s)) return lbl
  if (!s.includes("color") && !s.includes("COLOR")) return null
  const c = COLOR_RE.exec(s)?.[1]?.trim().toLowerCase()
  if (!c) return null
  const bg = BG_RE.exec(s)?.[1]?.trim().toLowerCase() ?? null
  return WHITE.test(c) && (!bg || WHITE.test(bg)) ? "white-on-white text" : bg && c === bg ? "text coloured like its background" : null
}

const hiddenClassesOf = (html: string): string[] => {
  if (html.indexOf("<style") < 0 && html.indexOf("<STYLE") < 0) return []
  const hidden = new Set<string>()
  STYLE_BLK.lastIndex = 0
  for (let sm; (sm = STYLE_BLK.exec(html)); ) {
    CSS_RULE.lastIndex = 0
    for (let rm; (rm = CSS_RULE.exec(sm[1]!)); ) {
      if (!STYLE_HINT.test(rm[2]!) || !HIDDEN_STYLE.some(([re]) => re.test(rm[2]!))) continue
      for (const sel of rm[1]!.split(",")) { const t = sel.trim(); if (t.charCodeAt(0) === 46 && /^\.[\w-]+$/.test(t)) hidden.add(t.slice(1)) }
    }
  }
  return [...hidden]
}

const closeEnd = (html: string, tag: string, openEnd: number): number => {
  const re = new RegExp(`<(\\/?)${tag}\\b[^>]*>`, "gi"); re.lastIndex = openEnd
  for (let depth = 1, m; (m = re.exec(html)); ) {
    if (m[1]) { if (--depth === 0) return m.index + m[0].length } else if (!m[0].endsWith("/>")) depth++
  }
  return html.length
}

const stripHidden = (html: string, classes: string[], hiddenParts: string[], reasons: Set<string>): string => {
  const ranges: Array<[number, number]> = []
  const rec = (start: number, tag: string, openEnd: number, selfClose: boolean, reason: string) => {
    const end = selfClose || VOID.has(tag) ? openEnd : closeEnd(html, tag, openEnd)
    ranges.push([start, end])
    if (end > openEnd) {
      const clean = decodeBasicEntities(html.slice(openEnd, end).replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim()
      if (clean.length >= 12) { hiddenParts.push(clean); reasons.add(`hidden text (${reason})`) }
    }
    return end
  }
  if (classes.length) {
    const re = new RegExp(`<([a-z][a-z0-9]*)\\b[^>]*\\bclass\\s*=\\s*["'][^"']*\\b(?:${classes.join("|")})\\b[^"']*["'][^>]*>`, "gi")
    for (let m; (m = re.exec(html)); ) re.lastIndex = rec(m.index, m[1]!.toLowerCase(), m.index + m[0].length, m[0].endsWith("/>"), "hidden by stylesheet")
  }
  if (html.includes("style") || html.includes("STYLE") || html.includes("hidden") || html.includes("HIDDEN")) {
    STYLE_ATTR.lastIndex = 0
    for (let m; (m = STYLE_ATTR.exec(html)); ) {
      const st = m[1] ?? m[2], reason = st !== undefined ? styleHidden(st) : "hidden attribute"
      if (!reason) continue
      const start = html.lastIndexOf("<", m.index), openEnd = html.indexOf(">", m.index) + 1
      if (start < 0 || openEnd <= 0 || html.indexOf(">", start) !== openEnd - 1) continue
      const tm = TAG_RE.exec(html.slice(start + 1, start + 24))
      if (tm) STYLE_ATTR.lastIndex = rec(start, tm[1]!.toLowerCase(), openEnd, html.charCodeAt(openEnd - 2) === 47, reason)
    }
  }
  if (!ranges.length) return html
  ranges.sort((a, b) => a[0] - b[0])
  let out = "", cur = 0
  for (const [s, e] of ranges) { if (s >= cur) { out += html.slice(cur, s); cur = e } else if (e > cur) cur = e }
  return out + html.slice(cur)
}

export interface SecurityResult { security: Security; safeText: string; visibleHtml: string | null }

export const analyzeSecurity = (subject: string, text: string | null, html: string | null): SecurityResult => {
  const reasons = new Set<string>(), hiddenParts: string[] = []
  let score = 0, visibleHtml: string | null = null
  if (html) {
    const cls = hiddenClassesOf(html)
    const stripped = COMM_HINT.test(html) ? html.replace(COMM_SCR, (_, c?: string) => { if (c && c.trim().length > 20) hiddenParts.push(c.trim()); return "" }) : html
    visibleHtml = stripHidden(stripped, cls, hiddenParts, reasons)
  }
  const visible = (text?.trim() ? text : visibleHtml ? htmlToText(visibleHtml) : "") || ""
  let safeText = visible
  if (INV_T.test(visible) || INV_T.test(subject)) {
    const vh = INV_T.test(visible), n = (vh ? (visible.match(INV_G) ?? []).length : 0) + (INV_T.test(subject) ? (subject.match(INV_G) ?? []).length : 0)
    if (vh) safeText = visible.replace(INV_G, "")
    if (n >= 3) { reasons.add(`${n} invisible Unicode characters`); score += n >= 10 ? 3 : 2 }
    if (vh && TAG_SMUG.test(visible)) { reasons.add("Unicode tag characters (text smuggling)"); score += 4 }
  }
  safeText = safeText.replace(/\n{3,}/g, "\n\n").trim()
  const hiddenText = hiddenParts.join("\n"), hiddenContent = hiddenText.trim().length > 0
  if (hiddenContent) score += 1
  const combined = `${subject}\n${safeText}`, chkH = hiddenContent && INSTR_GATE.test(hiddenText), chkV = INSTR_GATE.test(combined)
  if (chkH || chkV) {
    for (const [re, lbl] of INSTR) {
      if (chkH && re.test(hiddenText)) { reasons.add(`hidden content ${lbl}`); score += 5 }
      else if (chkV && re.test(combined)) { reasons.add(`message ${lbl}`); score += 2 }
    }
  }
  return { security: { risk: score >= 5 ? "high" : score >= 2 ? "medium" : "low", score, reasons: [...reasons].slice(0, 8), hiddenContent }, safeText, visibleHtml }
}

export type SenderAuth = NonNullable<Security["sender"]>
const up = (s: string | null | undefined, v: string) => typeof s === "string" && s.toUpperCase() === v
export const senderAuthentication = (v: Verdicts, internal = false): SenderAuth =>
  internal || up(v.dmarc, "PASS") ? "verified" : up(v.dmarc, "FAIL") || (up(v.spf, "FAIL") && up(v.dkim, "FAIL")) ? "failed" : "unknown"

export const withSenderAuth = (sec: Security, sender: SenderAuth, virus = false): Security => {
  const reasons = [...sec.reasons]; let score = sec.score
  if (sender === "failed") { reasons.unshift("sender failed authentication (SPF/DKIM/DMARC): the From address may be forged"); score += 3 }
  if (virus) { reasons.unshift("attachments flagged as malware by the mail scanner"); score += 5 }
  return { ...sec, sender, score, risk: score >= 5 ? "high" : score >= 2 ? "medium" : "low", reasons: reasons.slice(0, 8) }
}

export const withholdSensitive = (e: Extracted): Extracted => ({ ...e, codes: [], links: e.links.filter((l) => l.kind === "unsubscribe" || l.kind === "other" || l.kind === "tracking") })
