import { createFileRoute } from "@tanstack/react-router"

export const Route = createFileRoute("/api/dev/inbound")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const [{ env }, { mailService }, { composeMime, parseMime }, { parseAddressList }] = await Promise.all([
          import("~/server/env"), import("~/server/services/Mail"), import("~/server/mail/compose"), import("~/shared/address")
        ])
        if (!env.devInbound) return Response.json({ message: "Not found" }, { status: 404 })
        let raw: Buffer, recipients: string[], verdicts: Record<string, string> = { spam: "PASS", virus: "PASS", spf: "PASS", dkim: "PASS", dmarc: "PASS" }
        if ((request.headers.get("content-type") ?? "").includes("json")) {
          const b = (await request.json()) as { from?: string; to: string | string[]; subject?: string; text?: string; html?: string; verdicts?: Record<string, string> }
          verdicts = { ...verdicts, ...b.verdicts }
          const to = parseAddressList(b.to).valid, from = parseAddressList(b.from ?? "Someone <someone@example.com>").valid[0] ?? { name: null, address: "someone@example.com" }
          raw = await composeMime({ from, to, cc: [], bcc: [], replyTo: [], subject: b.subject ?? "(no subject)", text: b.text ?? null, html: b.html ?? null, messageId: `<${crypto.randomUUID()}@example.com>`, attachments: [] })
          recipients = to.map((t) => t.address)
        } else {
          raw = Buffer.from(await request.arrayBuffer()); recipients = new URL(request.url).searchParams.getAll("to")
          if (!recipients.length) { const p = await parseMime(raw); recipients = [...p.to, ...p.cc].map((a) => a.address) }
        }
        const r = await mailService.ingestRaw(raw, recipients, verdicts)
        return Response.json(r, { status: r.delivered ? 200 : 404 })
      }
    }
  }
})
