import type { Effect } from "effect"
import { accountService, ensureSystemInboxesAsync } from "./services/Account"
import { mailService } from "./services/Mail"
import { webhooksService } from "./services/Webhooks"
import { alert, installProcessAlerts } from "./system-mail"

const timers: ReturnType<typeof setTimeout>[] = [], intervals: ReturnType<typeof setInterval>[] = []
let started = false
const schedule = (label: string, fn: () => Promise<unknown>, ms: number, delay = 0) => {
  const run = () => fn().catch((e) => { console.error(label, e); alert({ key: `log:${label}`, subject: label, detail: e instanceof Error ? (e.stack ?? e.message) : String(e) }) })
  const start = () => { const id = setInterval(run, ms); id.unref?.(); intervals.push(id) }
  if (delay > 0) { const t = setTimeout(() => { run(); start() }, delay); t.unref?.(); timers.push(t) } else start()
}
export const ensureWorkersStarted = () => {
  if (started) return; started = true
  for (const [l, f, ms, d] of [
    ["Webhook worker", () => webhooksService.processDue(), 3_000],
    ["Scheduled send", () => mailService.processScheduled(), 10_000],
    ["Interrupted-send recovery", () => mailService.recoverInterrupted(), 60_000, 45_000],
    ["Temp inbox cleanup", () => accountService.cleanExpiredInboxes(), 60_000, 15_000],
    ["Storage cleanup", () => accountService.drainStorageDeletions(), 60_000, 20_000],
    ["System inboxes", ensureSystemInboxesAsync, 3_600_000, 10_000],
    ["Maintenance tick", () => accountService.runMaintenanceTick(), 3_600_000, 30_000]
  ] as Array<[string, () => Promise<unknown>, number, number?]>) schedule(l, f, ms, d)
}
export const stopWorkers = () => { started = false; for (const t of timers.splice(0)) clearTimeout(t); for (const i of intervals.splice(0)) clearInterval(i) }
installProcessAlerts(); ensureWorkersStarted()

const unwrap = async (v: unknown): Promise<unknown> => {
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>
    if (typeof o.__run === "function") return unwrap(await (o.__run as () => Promise<unknown>)())
    const args = o["~effect/Effect/args"] as Record<string, unknown> | undefined
    if (args && "__svc" in args && typeof o.payload === "function") return unwrap((o.payload as (s: unknown) => unknown)(args.__svc))
  }
  return v
}
export const runtime = { runPromise: <A, E, R>(e: Effect.Effect<A, E, R>) => unwrap(e) as Promise<A>, dispose: async () => stopWorkers() }
