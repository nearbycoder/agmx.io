import { useMutation, useQuery, useQueryClient, type QueryKey } from "@tanstack/react-query"
import { magicLinkClient } from "better-auth/client/plugins"
import { createAuthClient } from "better-auth/react"
import { useEffect } from "react"
import { toast } from "sonner"
import type * as D from "~/shared/api/domain"

export const authClient = createAuthClient({ plugins: [magicLinkClient()] })
export const signOutAndLeave = async () => {
  const r = await authClient.signOut().catch((error: unknown) => ({ error }))
  if (r && "error" in r && r.error) return false
  location.href = "/login"; return true
}
export class ApiFailure extends Error {
  constructor(readonly tag: string, message: string, readonly details: Record<string, unknown> = {}) { super(message); this.name = "ApiFailure" }
}
export const errorMessage = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong")
export const enc = encodeURIComponent

export async function req<T = { ok: boolean }>(method: string, path: string, body?: unknown): Promise<T> {
  const url = `${typeof window === "undefined" ? "http://localhost:3100" : location.origin}/api/v1${path}`
  const init: RequestInit = { method, headers: body !== undefined ? { "content-type": "application/json" } : undefined, body: body !== undefined ? JSON.stringify(body) : undefined }
  const max = method === "GET" ? 3 : 1
  for (let i = 0; ; i++) {
    let res: Response
    try { res = await fetch(url, init) } catch {
      if (i + 1 < max) { await new Promise((r) => setTimeout(r, 150 * 2 ** i)); continue }
      throw new ApiFailure("NetworkError", "Network error — check your connection.")
    }
    if (res.status >= 500 && i + 1 < max) { await new Promise((r) => setTimeout(r, 150 * 2 ** i)); continue }
    const text = await res.text(), data = text ? (() => { try { return JSON.parse(text) } catch { return null } })() : null
    if (!res.ok) { const e = (data && typeof data === "object" ? data : {}) as Record<string, unknown>; throw new ApiFailure(typeof e._tag === "string" ? e._tag : "HttpError", typeof e.message === "string" ? e.message : `Request failed (${res.status})`, e) }
    return data as T
  }
}
export const apiGet = <T>(path: string, query?: Record<string, string | number | boolean | undefined>) => {
  const sp = new URLSearchParams(); for (const [k, v] of Object.entries(query ?? {})) if (v !== undefined && v !== "") sp.set(k, String(v))
  const s = sp.toString(); return req<T>("GET", s ? `${path}?${s}` : path)
}
export const apiPost = <T = { ok: boolean }>(path: string, body?: unknown) => req<T>("POST", path, body)
export const apiPatch = <T>(path: string, body: unknown) => req<T>("PATCH", path, body)
export const apiDel = <T = { ok: boolean }>(path: string, body?: unknown) => req<T>("DELETE", path, body)

export const qk = {
  me: ["me"] as const, usage: (d: number) => ["usage", d] as const, agents: ["agents"] as const, agent: (id: string) => ["agents", id] as const,
  inboxes: ["inboxes"] as const, messages: (f: Record<string, unknown>) => ["messages", f] as const, thread: (id: string) => ["thread", id] as const,
  domains: ["domains"] as const, keys: ["api-keys"] as const, signups: ["signups"] as const, signup: (c: string) => ["signups", c] as const,
  deliveries: (id: string) => ["deliveries", id] as const, adminUsers: ["admin", "users"] as const, system: ["admin", "system"] as const
}
export const useMe = () => useQuery({ queryKey: qk.me, queryFn: () => apiGet<D.MeT>("/me"), staleTime: 15_000 })
export const useUsage = (days = 30) => useQuery({ queryKey: qk.usage(days), queryFn: () => apiGet<D.UsageSeriesT>("/usage", { days }) })
export const useAgents = () => useQuery({ queryKey: qk.agents, queryFn: () => apiGet<D.AgentT[]>("/agents") })
export const useAgent = (id: string) => useQuery({ queryKey: qk.agent(id), queryFn: () => apiGet<D.AgentWithSecretT>(`/agents/${enc(id)}`) })
export const useDomains = () => useQuery({ queryKey: qk.domains, queryFn: () => apiGet<D.DomainT[]>("/domains") })
export const useApiKeys = () => useQuery({ queryKey: qk.keys, queryFn: () => apiGet<D.ApiKeyT[]>("/api-keys") })
export const useSignupRequests = () => useQuery({ queryKey: qk.signups, queryFn: () => apiGet<D.PendingSignupT[]>("/signup-requests"), refetchInterval: 15_000 })
export const useDeliveries = (id: string) => useQuery({ queryKey: qk.deliveries(id), queryFn: () => apiGet<D.WebhookDeliveryT[]>(`/agents/${enc(id)}/webhook-deliveries`), refetchInterval: 10_000 })
export const useThread = (id?: string) => useQuery({ queryKey: qk.thread(id ?? ""), queryFn: () => apiGet<D.ThreadWithMessagesT>(`/threads/${enc(id!)}`), enabled: Boolean(id) })

export function useMut<T, V = void>(fn: (v: V) => Promise<T>, o: { keys?: ReadonlyArray<QueryKey>; msg?: string | ((d: T, v: V) => string | void); ok?: (d: T, v: V) => void; err?: (e: unknown) => void } = {}) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: fn,
    onSuccess: (d, v) => { for (const k of o.keys ?? []) void qc.invalidateQueries({ queryKey: k }); const m = typeof o.msg === "function" ? o.msg(d, v) : o.msg; if (m) toast.success(m); o.ok?.(d, v) },
    onError: (e) => { if (o.err) return o.err(e); const m = errorMessage(e); e instanceof ApiFailure && e.tag === "QuotaExceeded" ? toast.error("Plan limit reached", { description: m, action: { label: "Plans", onClick: () => (location.href = "/pricing") } }) : toast.error(m) }
  })
}

export const useLiveMail = (enabled = true) => {
  const qc = useQueryClient()
  useEffect(() => {
    if (!enabled || typeof EventSource === "undefined") return
    let src: EventSource | null = null, recT: ReturnType<typeof setTimeout> | undefined, flT: ReturnType<typeof setTimeout> | undefined, arT: ReturnType<typeof setTimeout> | undefined
    let pending = false, dead = false, had = false, arrivals: string[] = []
    const flush = () => { pending = false; flT = undefined; if (!dead) for (const k of [["messages"], ["thread"], ["approvals"], qk.inboxes, qk.agents, qk.me]) void qc.invalidateQueries({ queryKey: k }) }
    const announce = () => {
      arT = undefined; if (dead || !arrivals.length) return
      const ids = arrivals; arrivals = []
      if (ids.length > 1) return void toast(`${ids.length} new messages`)
      void apiGet<D.MessageT>(`/messages/${enc(ids[0]!)}`).then((m) => !dead && toast(m.from.name || m.from.address, { description: m.subject || m.snippet || "New message" })).catch(() => {})
    }
    const connect = () => {
      if (dead) return
      src = new EventSource("/api/events")
      src.onopen = () => { if (had) flush(); had = true }
      src.addEventListener("mail", (e) => {
        if (dead) return
        try { const d = JSON.parse((e as MessageEvent).data) as { type: string; messageId: string }; if (d.type === "message.received") { arrivals.push(d.messageId); clearTimeout(arT); arT = setTimeout(announce, 400) } } catch {}
        if (!pending) { pending = true; flT = setTimeout(flush, 150) }
      })
      src.onerror = () => { src?.close(); if (!dead) recT = setTimeout(connect, 5000) }
    }
    connect()
    return () => { dead = true; src?.close(); clearTimeout(recT); clearTimeout(flT); clearTimeout(arT) }
  }, [enabled, qc])
}
