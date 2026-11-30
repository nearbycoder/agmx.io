export interface Plan {
  readonly id: PlanId; readonly name: string; readonly tagline: string; readonly priceMonthly: number | null
  readonly maxAgents: number | null; readonly inboxesPerAgent: number | null; readonly monthlySends: number | null
  readonly dailySends: number | null; readonly monthlyReceives: number | null; readonly maxInboundMb: number
  readonly customDomains: number | null; readonly retentionDays: number | null; readonly maxMessageMb: number
  readonly features: ReadonlyArray<string>; readonly hidden?: boolean; readonly highlight?: boolean
}
export const PLAN_IDS = ["free", "pro", "scale", "unlimited"] as const
export type PlanId = (typeof PLAN_IDS)[number]

export const PLANS: Record<PlanId, Plan> = {
  free: { id: "free", name: "Starter", tagline: "For tinkering with your first agent.", priceMonthly: 0, maxAgents: 2, inboxesPerAgent: 1, monthlySends: 300, dailySends: 50, monthlyReceives: 5_000, maxInboundMb: 10, customDomains: 0, retentionDays: 30, maxMessageMb: 10, features: ["2 agents", "1 inbox per agent", "300 sends / month", "5,000 received / month", "REST API, MCP & webhooks", "30-day retention"] },
  pro: { id: "pro", name: "Pro", tagline: "For agents that do real work every day.", priceMonthly: 19, maxAgents: 15, inboxesPerAgent: 5, monthlySends: 10_000, dailySends: 1_000, monthlyReceives: 100_000, maxInboundMb: 25, customDomains: 3, retentionDays: 180, maxMessageMb: 25, highlight: true, features: ["15 agents", "5 inboxes per agent", "10,000 sends / month", "100,000 received / month", "3 custom domains", "Signed webhooks with retries", "180-day retention"] },
  scale: { id: "scale", name: "Scale", tagline: "For fleets of agents in production.", priceMonthly: 99, maxAgents: 250, inboxesPerAgent: 25, monthlySends: 150_000, dailySends: 15_000, monthlyReceives: 1_000_000, maxInboundMb: 40, customDomains: 25, retentionDays: 365, maxMessageMb: 40, features: ["250 agents", "25 inboxes per agent", "150,000 sends / month", "1M received / month", "25 custom domains", "REST API, MCP & webhooks", "1-year retention"] },
  unlimited: { id: "unlimited", name: "Unlimited", tagline: "Operator plan for self-hosted installs.", priceMonthly: null, maxAgents: null, inboxesPerAgent: null, monthlySends: null, dailySends: null, monthlyReceives: null, maxInboundMb: 40, customDomains: null, retentionDays: null, maxMessageMb: 40, hidden: true, features: ["Everything, without limits"] }
}

export const getPlan = (id: string | null | undefined): Plan => PLANS[(PLAN_IDS as ReadonlyArray<string>).includes(id ?? "") ? (id as PlanId) : "free"]
export const formatLimit = (v: number | null) => (v === null ? "Unlimited" : v.toLocaleString("en-US"))
