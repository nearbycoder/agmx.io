import { createFileRoute, Outlet, redirect } from "@tanstack/react-router"
import { AppShell, ComposeProvider, ComposeWindow } from "~/components/app/shell"
import { useLiveMail } from "~/lib/api"
import { getSessionUser, seo, siteUrlFrom } from "~/lib/seo"

export const Route = createFileRoute("/app")({
  ssr: false,
  beforeLoad: async ({ location }) => { const user = await getSessionUser(); if (!user) throw redirect({ to: "/login", search: { redirect: location.href } }); return { user } },
  head: ({ match }) => seo({ siteUrl: siteUrlFrom(match), path: "/app", title: "AGMX", noindex: true }),
  pendingComponent: () => <div className="flex h-dvh items-center justify-center"><div className="size-6 animate-spin rounded-full border-2 border-line border-t-ink" /></div>,
  component: function AppLayout() { const { user } = Route.useRouteContext(); useLiveMail(Boolean(user)); return user ? <ComposeProvider><AppShell user={user}><Outlet /></AppShell><ComposeWindow /></ComposeProvider> : null }
})
