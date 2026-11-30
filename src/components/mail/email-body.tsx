import { Fragment, useEffect, useMemo, useRef, useState } from "react"
import { useTheme } from "~/components/ui"
import { cn } from "~/lib/utils"
import type { MessageT } from "~/shared/api/domain"

const CSP = "default-src 'none'; img-src 'self' https: http: data:; style-src 'unsafe-inline'; font-src https: data:; object-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'self'"
const CSS = (p: string) => `html,body{margin:0;padding:0;background:#fff;color:#1a1a1a}body{font:14px/1.6 system-ui,sans-serif;padding:${p};overflow-wrap:anywhere}img{max-width:100%;height:auto}table{max-width:100%}pre{white-space:pre-wrap}a{color:#2563eb}blockquote{margin:0 0 0 .8ex;border-left:2px solid #ddd;padding-left:1ex;color:#555}`

export function buildEmailSrcDoc(html: string, attachments: MessageT["attachments"], dark: boolean): string {
  let body = html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "").replace(/<\/?(?:meta|base|iframe|object|embed|applet)\b[^>]*>/gi, "")
  for (const a of attachments) if (a.contentId) body = body.split(`cid:${a.contentId}`).join(`${a.downloadUrl}?inline=1`)
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${CSP}"><meta name="referrer" content="no-referrer"><meta name="color-scheme" content="light"><base target="_blank"><style>${CSS(dark ? "20px" : "0")}</style></head><body>${body}</body></html>`
}

export function HtmlFrame({ html, attachments }: { html: string; attachments: MessageT["attachments"] }) {
  const ref = useRef<HTMLIFrameElement>(null), [h, setH] = useState(160), dark = useTheme().resolved === "dark"
  const srcDoc = useMemo(() => buildEmailSrcDoc(html, attachments, dark), [html, attachments, dark])
  useEffect(() => {
    const f = ref.current; if (!f) return
    let obs: ResizeObserver | undefined
    const m = () => { const d = f.contentDocument?.documentElement; if (d) setH(Math.min(Math.max(d.scrollHeight, 60), 20000)) }
    const onLoad = () => { m(); const b = f.contentDocument?.body; if (b && typeof ResizeObserver !== "undefined") { obs = new ResizeObserver(m); obs.observe(b) }; f.contentDocument?.querySelectorAll("img").forEach((i) => i.addEventListener("load", m)) }
    f.addEventListener("load", onLoad); return () => { f.removeEventListener("load", onLoad); obs?.disconnect() }
  }, [srcDoc])
  return <iframe ref={ref} title="Email content" srcDoc={srcDoc} sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox" referrerPolicy="no-referrer" className={cn("mail-html block w-full bg-white", dark && "rounded-lg")} style={{ height: h }} />
}

const URL_RE = /(https?:\/\/[^\s<>"')\]]+)/g
export function PlainBody({ text, className }: { text: string; className?: string }) {
  const lines = text.replace(/\r\n/g, "\n").split("\n"), q = lines.findIndex((l, i) => l.startsWith(">") || (/^On .+wrote:$/.test(l.trim()) && lines[i + 1]?.startsWith(">")))
  const [show, setShow] = useState(false), vis = q > 0 && !show ? lines.slice(0, q) : lines
  return (
    <div className={cn("text-[14px] leading-[1.65] text-ink-2", className)}>
      <div className="whitespace-pre-wrap [overflow-wrap:anywhere]">{vis.map((line, i) => <Fragment key={i}><span className={line.startsWith(">") ? "text-muted" : undefined}>{line.split(URL_RE).map((p, j) => { if (!/^https?:\/\//.test(p)) return p; const m = /^(.*?)([.,;:!?]+)$/.exec(p), u = m ? m[1]! : p; return <Fragment key={j}><a href={u} target="_blank" rel="noreferrer noopener" className="text-info underline">{u}</a>{m?.[2] ?? ""}</Fragment> })}</span>{i < vis.length - 1 ? "\n" : null}</Fragment>)}</div>
      {q > 0 && <button type="button" onClick={() => setShow((v) => !v)} className="mt-3 rounded-md px-1.5 t-xs ring-1 ring-line hover:text-ink">{show ? "Hide quoted" : "•••"}</button>}
    </div>
  )
}
