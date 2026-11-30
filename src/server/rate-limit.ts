import { createHash } from "node:crypto"

export interface RateRule { readonly name: string; readonly limit: number; readonly windowMs: number }
export interface RateResult { ok: boolean; limit: number; remaining: number; retryAfter: number }

export const RULES = {
  authenticated: { name: "api", limit: 600, windowMs: 60_000 },
  anonymous: { name: "anon", limit: 120, windowMs: 60_000 },
  signup: { name: "signup", limit: 10, windowMs: 3_600_000 },
  badAuth: { name: "badauth", limit: 30, windowMs: 600_000 }
} as const satisfies Record<string, RateRule>

const buckets = new Map<string, { count: number; resetAt: number }>(), MAX_BUCKETS = 20_000
let lastSweep = Date.now()
const sweep = (now: number) => {
  if (now - lastSweep < 60_000 && buckets.size <= MAX_BUCKETS) return
  lastSweep = now
  for (const [k, b] of buckets) if (b.resetAt <= now) buckets.delete(k)
  let drop = buckets.size - MAX_BUCKETS
  for (const k of buckets.keys()) { if (drop-- <= 0) break; buckets.delete(k) }
}
export const hit = (rule: RateRule, key: string, now = Date.now()): RateResult => {
  sweep(now)
  const id = `${rule.name}:${key}`
  let b = buckets.get(id)
  if (!b || b.resetAt <= now) { b = { count: 0, resetAt: now + rule.windowMs }; buckets.set(id, b) }
  b.count++
  return { ok: b.count <= rule.limit, limit: rule.limit, remaining: Math.max(0, rule.limit - b.count), retryAfter: Math.max(1, Math.ceil((b.resetAt - now) / 1000)) }
}
export const resetRateLimits = () => buckets.clear()
export const rateLimitingEnabled = () => (process.env.RATE_LIMIT ?? "").toLowerCase() !== "off"
export const TRUSTED_INTERNAL_IP_HEADER = "x-agmx-client-ip", IP_HEADERS = [TRUSTED_INTERNAL_IP_HEADER]
const lastHop = (v: string | null | undefined) => v?.split(",").map((h) => h.trim()).filter(Boolean).at(-1) ?? null
export const clientIpFromHeaders = (get: (n: string) => string | null | undefined): string => {
  const cfg = process.env.TRUSTED_IP_HEADER?.trim().toLowerCase()
  return (cfg && lastHop(get(cfg))) || lastHop(get("x-forwarded-for")) || get("x-real-ip")?.trim() || "unknown"
}
export const clientIp = (req: Request) => clientIpFromHeaders((n) => req.headers.get(n))
const digest = (v: string) => createHash("sha256").update(v).digest("hex").slice(0, 24)
export const callerKey = (req: Request) => {
  const h = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "").trim() || req.headers.get("x-api-key")?.trim()
  if (h) return { key: `k:${digest(h)}`, authenticated: true }
  const s = /(?:^|;\s*)(?:__Secure-)?agmx\.session_token=([^;]+)/.exec(req.headers.get("cookie") ?? "")?.[1]
  return s ? { key: `s:${digest(s)}`, authenticated: true } : { key: `ip:${clientIp(req)}`, authenticated: false }
}
export const tooManyRequests = (r: RateResult, msg: string, extra: Record<string, string> = {}) =>
  Response.json({ _tag: "RateLimited", message: `${msg} Try again in ${r.retryAfter}s.`, retryAfter: r.retryAfter }, { status: 429, headers: { ...extra, "retry-after": String(r.retryAfter), "x-ratelimit-limit": String(r.limit), "x-ratelimit-remaining": "0" } })
export const checkRequest = (req: Request, opts: { signup?: boolean; headers?: Record<string, string> } = {}): Response | null => {
  if (!rateLimitingEnabled()) return null
  if (opts.signup) { const r = hit(RULES.signup, clientIp(req)); if (!r.ok) return tooManyRequests(r, "Too many sign-up requests.", opts.headers) }
  const c = callerKey(req), r = hit(c.authenticated ? RULES.authenticated : RULES.anonymous, c.key)
  return r.ok ? null : tooManyRequests(r, "Rate limit exceeded.", opts.headers)
}
export const badAuthLockout = (req: Request, h: Record<string, string> = {}): Response | null => {
  if (!rateLimitingEnabled()) return null
  const b = buckets.get(`${RULES.badAuth.name}:${clientIp(req)}`), now = Date.now()
  return b && b.resetAt > now && b.count > RULES.badAuth.limit ? tooManyRequests({ ok: false, limit: RULES.badAuth.limit, remaining: 0, retryAfter: Math.max(1, Math.ceil((b.resetAt - now) / 1000)) }, "Too many failed auth attempts.", h) : null
}
export const recordBadAuth = (req: Request, h: Record<string, string> = {}): Response | null => {
  if (!rateLimitingEnabled()) return null
  const r = hit(RULES.badAuth, clientIp(req))
  return r.ok ? null : tooManyRequests(r, "Too many failed auth attempts.", h)
}
