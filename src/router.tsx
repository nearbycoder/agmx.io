import { QueryClient } from "@tanstack/react-query"
import { createRouter, Link, useRouter, type ErrorComponentProps } from "@tanstack/react-router"
import { setupRouterSsrQueryIntegration } from "@tanstack/react-router-ssr-query"
import { ArrowLeft, RotateCcw } from "lucide-react"
import { Button, LogoMark } from "./components/ui"
import { routeTree } from "./routeTree.gen"

const DefaultCatchBoundary = ({ error }: ErrorComponentProps) => {
  const router = useRouter()
  return (
    <div className="flex min-h-[60vh] flex-col items-center justify-center gap-4 px-6 text-center">
      <LogoMark className="size-10" /><h1 className="text-xl font-semibold">Something went sideways</h1>
      <p className="max-w-md text-sm text-muted">{error instanceof Error && error.message ? error.message : "An unexpected error occurred."}</p>
      <div className="row"><Button variant="secondary" onClick={() => router.invalidate()}><RotateCcw /> Try again</Button><Button asChild variant="ghost"><Link to="/">Home</Link></Button></div>
    </div>
  )
}
const NotFound = () => (
  <div className="flex min-h-[70vh] flex-col items-center justify-center gap-3 px-6 text-center">
    <div className="font-mono text-sm text-muted">550 5.1.1</div><h1 className="text-3xl font-semibold">Mailbox unavailable</h1>
    <p className="max-w-sm text-sm text-muted">This page bounced. The address you followed doesn't exist.</p>
    <Button asChild variant="secondary" className="mt-3"><Link to="/"><ArrowLeft /> Back to AGMX</Link></Button>
  </div>
)

export function getRouter() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { staleTime: 10_000, refetchOnWindowFocus: true, retry: (n, e) => n < 2 && !(e instanceof Error && /NotFound|Unauthorized|Forbidden/.test((e as { tag?: string }).tag ?? "")) } }
  })
  const router = createRouter({ routeTree, context: { queryClient }, scrollRestoration: true, defaultPreload: "intent", defaultErrorComponent: DefaultCatchBoundary, defaultNotFoundComponent: NotFound })
  setupRouterSsrQueryIntegration({ router, queryClient })
  return router
}
declare module "@tanstack/react-router" { interface Register { router: ReturnType<typeof getRouter> } }
