export interface ParsedAddress { name: string | null; address: string }
const EMAIL_RE = /^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:"]+\.[^\s@<>()[\]\\,;:"]+$/
export const isValidEmail = (v: string) => EMAIL_RE.test(v.trim())

const splitList = (input: string): Array<string> => {
  const parts: string[] = []; let cur = "", q = false, ang = 0
  for (const ch of input) {
    if (ch === '"') q = !q
    if (!q && ch === "<") ang++
    if (!q && ch === ">") ang = Math.max(0, ang - 1)
    if (!q && ang === 0 && (ch === "," || ch === ";" || ch === "\n")) { if (cur.trim()) parts.push(cur.trim()); cur = ""; continue }
    cur += ch
  }
  if (cur.trim()) parts.push(cur.trim())
  return parts
}

export const parseAddress = (input: string): ParsedAddress | null => {
  const v = input.trim(), m = v.match(/^(.*)<([^<>]+)>\s*$/)
  if (m) {
    const name = m[1]!.trim().replace(/^"(.*)"$/, "$1").trim(), address = m[2]!.trim().toLowerCase()
    return isValidEmail(address) ? { name: name || null, address } : null
  }
  return isValidEmail(v) ? { name: null, address: v.toLowerCase() } : null
}

export const parseAddressList = (input: string | ReadonlyArray<string> | undefined | null) => {
  const raw = input == null ? [] : typeof input === "string" ? splitList(input) : input.flatMap(splitList)
  const valid: ParsedAddress[] = [], invalid: string[] = [], seen = new Set<string>()
  for (const entry of raw) {
    const p = parseAddress(entry)
    if (!p) invalid.push(entry)
    else if (!seen.has(p.address)) { seen.add(p.address); valid.push(p) }
  }
  return { valid, invalid }
}

export const formatAddress = (a: { name?: string | null; address: string }) =>
  a.name ? `${/[",<>@;:]/.test(a.name) ? JSON.stringify(a.name) : a.name} <${a.address}>` : a.address

export const USERNAME_RE = /^[a-z0-9](?:[a-z0-9._-]{0,62}[a-z0-9])?$/
export const normalizeUsername = (v: string) => v.trim().toLowerCase().replace(/\s+/g, "-")
export const RESERVED_USERNAMES = new Set(["abuse", "admin", "administrator", "billing", "bounce", "bounces", "help", "hostmaster", "info", "mailer-daemon", "no-reply", "noreply", "postmaster", "root", "security", "support", "system", "webmaster", "www", "agmx", "team", "legal", "privacy", "dmarc", "ses", "notifications"])
export const subjectKey = (s: string) => s.replace(/^(\s*(re|fw|fwd|aw|sv|wg|antw)(\[\d+\])?\s*:\s*)+/i, "").trim().toLowerCase()
