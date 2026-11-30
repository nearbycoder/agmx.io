import { createFileRoute } from "@tanstack/react-router"

export const Route = createFileRoute("/api/events")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const [{ events }, { sessionPrincipal }] = await Promise.all([import("~/server/services/Db"), import("~/server/http/web-handler")])
        const principal = await sessionPrincipal(request.headers)
        if (!principal) return new Response("Unauthorized", { status: 401 })
        const enc = new TextEncoder()
        let unsub: (() => void) | undefined, ping: ReturnType<typeof setInterval> | undefined, ctrl: ReadableStreamDefaultController<Uint8Array> | undefined, closed = false
        const close = () => { if (closed) return; closed = true; unsub?.(); if (ping) clearInterval(ping); try { ctrl?.close() } catch {} }
        const stream = new ReadableStream<Uint8Array>({
          start(c) {
            ctrl = c
            const send = (s: string) => { if (!closed) try { c.enqueue(enc.encode(s)) } catch { close() } }
            send("retry: 3000\nevent: ready\ndata: {}\n\n")
            unsub = events.subscribe((ev) => { if (ev.userId === principal.userId) send(`event: mail\ndata: ${JSON.stringify(ev)}\n\n`) })
            ping = setInterval(() => send(": ping\n\n"), 20_000)
          },
          cancel: close
        })
        request.signal.addEventListener("abort", close, { once: true })
        return new Response(stream, { headers: { "content-type": "text/event-stream", "cache-control": "no-cache, no-transform", connection: "keep-alive", "x-accel-buffering": "no" } })
      }
    }
  }
})
