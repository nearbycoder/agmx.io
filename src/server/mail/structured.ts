import type { ExtractedEvent, ExtractedReceipt, ExtractedTracking } from "../db/schema"

const tzFmt = new Map<string, Intl.DateTimeFormat>()
const tzOff = (utc: number, tz: string) => {
  try {
    let f = tzFmt.get(tz)
    if (!f) { f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }); tzFmt.set(tz, f) }
    const p: Record<string, number> = {}
    for (const x of f.formatToParts(new Date(utc))) if (x.type !== "literal") p[x.type] = +x.value
    return Date.UTC(p.year!, p.month! - 1, p.day!, p.hour!, p.minute!, p.second!) - utc
  } catch { return 0 }
}

const ICS_D = /^(\d{4})(\d{2})(\d{2})$/, ICS_DT = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z)?$/
const parseIcsDate = (val: string, params: Record<string, string>) => {
  const d = ICS_D.exec(val)
  if (d || params.VALUE === "DATE") { const m = d ?? /^(\d{4})(\d{2})(\d{2})/.exec(val); return { iso: m ? `${m[1]}-${m[2]}-${m[3]}` : null, allDay: true } }
  const m = ICS_DT.exec(val)
  if (!m) return { iso: null, allDay: false }
  const naive = Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!, +m[6]!)
  if (m[7]) return { iso: new Date(naive).toISOString(), allDay: false }
  const tz = params.TZID?.replace(/^"|"$/g, "")
  if (!tz) return { iso: new Date(naive).toISOString().replace("Z", ""), allDay: false }
  return { iso: new Date(naive - tzOff(naive - tzOff(naive, tz), tz)).toISOString(), allDay: false }
}
const unesc = (v: string) => v.replace(/\\n/gi, "\n").replace(/\\([,;\\])/g, "$1").trim()
const safeUrl = (v: string) => { try { const u = new URL(v.trim()); return u.protocol === "https:" || u.protocol === "http:" ? u.href : null } catch { return null } }

export const parseCalendar = (ics: string): Array<ExtractedEvent> => {
  const out: Array<ExtractedEvent> = []
  let method: string | null = null, cur: Partial<ExtractedEvent> | null = null
  for (const line of ics.replace(/\r?\n[ \t]/g, "").split(/\r?\n/)) {
    const i = line.indexOf(":")
    if (i < 0) continue
    const [raw, ...ps] = line.slice(0, i).split(";"), name = raw!.toUpperCase(), val = line.slice(i + 1)
    const params: Record<string, string> = {}
    for (const p of ps) { const eq = p.indexOf("="); params[(eq < 0 ? p : p.slice(0, eq)).toUpperCase()] = eq < 0 ? "" : p.slice(eq + 1) }
    if (name === "METHOD") method = val.trim()
    else if (name === "BEGIN" && val.trim() === "VEVENT") cur = { allDay: false }
    else if (name === "END" && val.trim() === "VEVENT" && cur) {
      out.push({ title: cur.title ?? "(untitled event)", start: cur.start ?? null, end: cur.end ?? null, allDay: cur.allDay ?? false, location: cur.location ?? null, organizer: cur.organizer ?? null, url: cur.url ?? null, method, uid: cur.uid ?? null })
      cur = null; if (out.length >= 10) break
    } else if (cur) {
      if (name === "SUMMARY") cur.title = unesc(val)
      else if (name === "DTSTART") { const p = parseIcsDate(val.trim(), params); cur.start = p.iso; cur.allDay = p.allDay }
      else if (name === "DTEND") cur.end = parseIcsDate(val.trim(), params).iso
      else if (name === "LOCATION") cur.location = unesc(val) || null
      else if (name === "ORGANIZER") cur.organizer = val.replace(/^mailto:/i, "").trim() || params.CN || null
      else if (name === "URL") cur.url = safeUrl(val)
      else if (name === "UID") cur.uid = val.trim()
    }
  }
  return out
}

const CUR: Record<string, string> = { $: "USD", "€": "EUR", "£": "GBP", "¥": "JPY", "₹": "INR", "C$": "CAD", A$: "AUD" }
const REC_HINT = /\b(receipt|invoice|order confirmation|your order|order #|payment (?:received|confirmation)|amount (?:paid|due|charged)|thanks for your (?:purchase|order))\b/i
const TOT_RE = /\b(grand total|total paid|amount paid|amount charged|amount due|total due|order total|total)\b[^\d$€£¥₹\n]{0,20}(C\$|A\$|[$€£¥₹])?\s?(\d{1,3}(?:[,\s]\d{3})*(?:[.,]\d{2})?|\d+(?:[.,]\d{2})?)\s?(USD|EUR|GBP|CAD|AUD|JPY|INR)?/i
const ORD_RE = /\b(?:order|invoice|receipt|confirmation)\s*(?:#|no\.?|number|num\.?|id)\s*[:\-]?\s*#?([A-Z0-9][A-Z0-9-]{3,24})\b/i

export const parseReceipt = (subject: string, text: string, merchant: string | null): ExtractedReceipt | null => {
  const hay = `${subject}\n${text}`
  if (!REC_HINT.test(hay)) return null
  let total: number | null = null, currency: string | null = null
  const m = TOT_RE.exec(hay)
  if (m) {
    const raw = m[3]!.replace(/\s/g, ""), n = Number(/,\d{2}$/.test(raw) && !/\.\d{2}$/.test(raw) ? raw.replace(/\./g, "").replace(",", ".") : raw.replace(/,/g, ""))
    if (Number.isFinite(n)) total = n
    currency = m[4]?.toUpperCase() ?? (m[2] ? CUR[m[2]] ?? null : null)
  }
  const order = ORD_RE.exec(hay)
  return total === null && !order ? null : { merchant, total, currency, orderNumber: order?.[1] ?? null }
}

const TURL: Record<ExtractedTracking["carrier"], (n: string) => string | null> = {
  ups: (n) => `https://www.ups.com/track?tracknum=${n}`, fedex: (n) => `https://www.fedex.com/fedextrack/?trknbr=${n}`,
  usps: (n) => `https://tools.usps.com/go/TrackConfirmAction?tLabels=${n}`, dhl: (n) => `https://www.dhl.com/global-en/home/tracking/tracking-express.html?tracking-id=${n}`, other: () => null
}
const CARRIERS: Array<[ExtractedTracking["carrier"], RegExp | null, RegExp]> = [
  ["ups", null, /\b(1Z[0-9A-Z]{16})\b/gi], ["fedex", /\bfed ?ex\b/i, /\b(\d{12}|\d{15}|\d{20})\b/g],
  ["usps", /\busps|postal service\b/i, /\b(9[2-5]\d{18,20}|[A-Z]{2}\d{9}US)\b/g], ["dhl", /\bdhl\b/i, /\b(\d{10})\b/g]
]
const TPARAM = /(?:tracknum|trknbr|tlabels|tracking-id|tracking_number|trackingnumber|track)=([A-Z0-9]{8,30})/i
const TLABEL = /track|shipment|delivery status|where'?s my order/i, TLINK = /(ups|fedex|usps|dhl)\.[a-z.]+\/.*track|\/track(ing)?[/?]/i

export const parseTracking = (text: string, links: ReadonlyArray<{ url: string }>): Array<ExtractedTracking> => {
  const found = new Map<string, ExtractedTracking>()
  const add = (carrier: ExtractedTracking["carrier"], num: string, url?: string | null) => {
    const k = num.toUpperCase()
    if (!found.has(k) && found.size < 5) found.set(k, { carrier, number: k, url: url ?? TURL[carrier](k) })
  }
  for (const [c, hint, re] of CARRIERS) {
    if (hint ? hint.test(text) : (text.includes("1Z") || text.includes("1z"))) for (const m of text.matchAll(re)) add(c, m[1]!)
  }
  for (const { url } of links) {
    const num = TPARAM.exec(url)?.[1]
    if (!num) continue
    const u = url.toLowerCase()
    add(u.includes("ups.com") ? "ups" : u.includes("fedex.com") ? "fedex" : u.includes("usps.com") ? "usps" : u.includes("dhl.") ? "dhl" : "other", num, url)
  }
  return [...found.values()]
}

export const isTrackingLink = (url: string, label: string | null | undefined) => (Boolean(label) && TLABEL.test(label!)) || TLINK.test(url)
