import { expect, it, vi } from "vitest"
import { ensureWorkersStarted, stopWorkers } from "~/server/runtime"
import { webhooksService } from "~/server/services/Webhooks"

it("stops scheduling work and waits for an active job during shutdown", async () => {
  vi.useFakeTimers()
  let finish!: (count: number) => void
  const pending = new Promise<number>((resolve) => { finish = resolve })
  const processDue = vi.spyOn(webhooksService, "processDue").mockReturnValue(pending)
  try {
    ensureWorkersStarted()
    ensureWorkersStarted()
    await vi.advanceTimersByTimeAsync(3_000)
    expect(processDue).toHaveBeenCalledTimes(1)

    let drained = false
    const closing = stopWorkers().then(() => { drained = true })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(processDue).toHaveBeenCalledTimes(1)
    expect(drained).toBe(false)
    finish(1)
    await closing
    expect(drained).toBe(true)
  } finally {
    finish(1)
    await stopWorkers()
    processDue.mockRestore()
    vi.useRealTimers()
  }
})
