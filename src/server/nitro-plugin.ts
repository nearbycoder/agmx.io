import { definePlugin } from "nitro"
import { ensureWorkersStarted, stopWorkers } from "./runtime"
import { closeDatabase } from "./services/Db"

export default definePlugin((app) => {
  ensureWorkersStarted()
  app.hooks.hook("close", async () => {
    await stopWorkers()
    await closeDatabase()
  })
})
