import { accountService, ensureSystemInboxes } from "./services/Account"
import { mailService } from "./services/Mail"
import { webhooksService } from "./services/Webhooks"
import { alert, installProcessAlerts } from "./system-mail"

const timers: ReturnType<typeof setTimeout>[] = [], intervals: ReturnType<typeof setInterval>[] = []
const running = new Set<Promise<unknown>>()
let started = false
const schedule = (label: string, fn: () => Promise<unknown>, ms: number, delay = 0) => {
  const run = () => {
    const task = fn().catch((e) => { console.error(label, e); alert({ key: `log:${label}`, subject: label, detail: e instanceof Error ? (e.stack ?? e.message) : String(e) }) })
    running.add(task)
    void task.finally(() => running.delete(task))
  }
  const start = () => { const id = setInterval(run, ms); id.unref?.(); intervals.push(id) }
  if (delay > 0) { const t = setTimeout(() => { run(); start() }, delay); t.unref?.(); timers.push(t) } else start()
}
export const ensureWorkersStarted = () => {
  if (started) return; started = true
  installProcessAlerts()
  for (const [l, f, ms, d] of [
    ["Webhook worker", () => webhooksService.processDue(), 3_000],
    ["Scheduled send", () => mailService.processScheduled(), 10_000],
    ["Interrupted-send recovery", () => mailService.recoverInterrupted(), 60_000, 45_000],
    ["Temp inbox cleanup", () => accountService.cleanExpiredInboxes(), 60_000, 15_000],
    ["Storage cleanup", () => accountService.drainStorageDeletions(), 60_000, 20_000],
    ["System inboxes", ensureSystemInboxes, 3_600_000, 10_000],
    ["Maintenance tick", () => accountService.runMaintenanceTick(), 3_600_000, 30_000]
  ] as Array<[string, () => Promise<unknown>, number, number?]>) schedule(l, f, ms, d)
}
export const stopWorkers = async () => {
  started = false
  for (const t of timers.splice(0)) clearTimeout(t)
  for (const i of intervals.splice(0)) clearInterval(i)
  await Promise.all(running)
}
