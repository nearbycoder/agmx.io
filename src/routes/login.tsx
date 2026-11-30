import { createFileRoute, Link, redirect, useNavigate } from "@tanstack/react-router"
import { KeyRound, Mail, Sparkles } from "lucide-react"
import { useState } from "react"
import { Button, Field, Input, Logo } from "~/components/ui"
import { authClient } from "~/lib/api"
import { getSessionUser, seo, siteUrlFrom } from "~/lib/seo"
import { cn } from "~/lib/utils"

export const Route = createFileRoute("/login")({
  validateSearch: (s: Record<string, unknown>): { redirect?: string; error?: string } => ({ redirect: typeof s.redirect === "string" && /^\/(?![/\\])/.test(s.redirect) ? s.redirect : undefined, error: typeof s.error === "string" ? s.error : undefined }),
  beforeLoad: async ({ search }) => { if (await getSessionUser()) throw redirect({ to: search.redirect ?? "/app" }) },
  head: ({ match }) => seo({ siteUrl: siteUrlFrom(match), path: "/login", title: "Sign in — AGMX", noindex: true }),
  component: LoginPage
})

function LoginPage() {
  const search = Route.useSearch(), navigate = useNavigate(), dest = search.redirect ?? "/app"
  const [mode, setMode] = useState<"magic" | "password">("magic"), [pw, setPw] = useState<"signin" | "signup">("signin")
  const [email, setEmail] = useState(""), [password, setPassword] = useState(""), [name, setName] = useState("")
  const [loading, setLoading] = useState(false), [sent, setSent] = useState(false), [error, setError] = useState<string | null>(search.error ? "Sign-in link invalid or expired." : null)
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setError(null); setLoading(true)
    const r = mode === "magic" ? await authClient.signIn.magicLink({ email, callbackURL: dest, errorCallbackURL: "/login?error=link" }) : pw === "signin" ? await authClient.signIn.email({ email, password }) : await authClient.signUp.email({ email, password, name: name || email.split("@")[0]! })
    setLoading(false)
    if (r.error) setError(r.error.message ?? "Sign-in failed.")
    else if (mode === "magic") setSent(true)
    else void navigate({ to: dest })
  }
  return (
    <div className="flex min-h-screen flex-col items-center bg-bg px-6 py-8">
      <div className="w-full max-w-sm"><Link to="/" className="w-fit"><Logo /></Link></div>
      <div className="my-auto w-full max-w-sm py-12">
        {sent ? (
          <div className="card p-8 text-center">
            <Mail className="mx-auto mb-4 size-6 text-faint" /><h1 className="text-[20px] font-semibold">Check your inbox</h1>
            <p className="mt-2 t-sub">Sent a sign-in link to <b className="text-ink">{email}</b>. Expires in 15 minutes.</p>
            <Button variant="ghost" className="mt-5" onClick={() => setSent(false)}>Different email</Button>
          </div>
        ) : (
          <div className="card p-7">
            <h1 className="text-[22px] font-semibold tracking-[-0.02em]">Sign in to AGMX</h1>
            <p className="mt-1 t-sub">Manage your agents and inboxes.</p>
            <div className="mt-6 grid grid-cols-2 gap-1 rounded-lg border border-line bg-bg-subtle p-0.5">{([["magic", "Email link", Sparkles], ["password", "Password", KeyRound]] as const).map(([v, l, I]) => <button key={v} type="button" onClick={() => { setMode(v); setError(null) }} className={cn("row h-[30px] justify-center rounded-md text-[13px] font-medium", mode === v ? "bg-surface text-ink shadow-card" : "text-muted hover:text-ink")}><I className="size-3.5" />{l}</button>)}</div>
            <form onSubmit={submit} className="mt-5 stack">
              {mode === "password" && pw === "signup" && <Field label="Name" htmlFor="name"><Input id="name" autoComplete="name" placeholder="Ada Lovelace" value={name} onChange={(e) => setName(e.target.value)} /></Field>}
              <Field label="Email" htmlFor="email"><Input id="email" type="email" required autoFocus autoComplete="email" placeholder="you@company.com" value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
              {mode === "password" && <Field label="Password" htmlFor="pw" hint={pw === "signup" ? "Min 10 characters." : undefined}><Input id="pw" type="password" required minLength={pw === "signup" ? 10 : undefined} autoComplete={pw === "signin" ? "current-password" : "new-password"} value={password} onChange={(e) => setPassword(e.target.value)} /></Field>}
              {error && <div role="alert" className="rounded-lg border border-danger/20 bg-danger-soft px-3 py-2 text-[13px] text-danger">{error}</div>}
              <Button type="submit" size="lg" loading={loading} className="w-full">{mode === "magic" ? "Email me a sign-in link" : pw === "signin" ? "Sign in" : "Create account"}</Button>
              {mode === "password" && <button type="button" className="text-center t-sub hover:text-ink" onClick={() => { setPw(pw === "signin" ? "signup" : "signin"); setError(null) }}>{pw === "signin" ? "Create an account" : "Sign in instead"}</button>}
            </form>
            <p className="mt-6 t-xs">By continuing you agree to the <Link to="/terms" className="m-link">Terms</Link> and <Link to="/privacy" className="m-link">Privacy</Link>.</p>
          </div>
        )}
      </div>
    </div>
  )
}
