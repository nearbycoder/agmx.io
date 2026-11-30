import { betterAuth } from "better-auth"
import { drizzleAdapter } from "better-auth/adapters/drizzle"
import { APIError, createAuthMiddleware } from "better-auth/api"
import { magicLink } from "better-auth/plugins/magic-link"
import { tanstackStartCookies } from "better-auth/tanstack-start"
import { eq } from "drizzle-orm"
import * as schema from "./db/schema"
import { env, isAdminEmail, isEmailAllowed } from "./env"
import { IP_HEADERS, rateLimitingEnabled } from "./rate-limit"
import { db } from "./services/Db"
import { buttonEmail, sendSystemEmail } from "./system-mail"

const deny = () => { throw new APIError("FORBIDDEN", { message: "AGMX is invite-only right now. This email isn't on the access list.", code: "NOT_ALLOWED" }) }
const GATED = new Set(["/sign-up/email", "/sign-in/email", "/sign-in/magic-link", "/request-password-reset"])

export const auth = betterAuth({
  appName: "AGMX", baseURL: env.appUrl, secret: env.authSecret, trustedOrigins: [env.appUrl],
  database: drizzleAdapter(db, { provider: "pg", schema: { user: schema.user, session: schema.session, account: schema.account, verification: schema.verification } }),
  advanced: { cookiePrefix: "agmx", ipAddress: { ipAddressHeaders: IP_HEADERS } },
  rateLimit: { enabled: env.isProduction && rateLimitingEnabled(), window: 60, max: 100, customRules: { "/sign-in/magic-link": { window: 600, max: 5 }, "/sign-in/email": { window: 300, max: 10 }, "/sign-up/email": { window: 3600, max: 5 }, "/request-password-reset": { window: 600, max: 3 }, "/magic-link/verify": { window: 60, max: 20 } } },
  session: { expiresIn: 2_592_000, updateAge: 86_400, cookieCache: { enabled: true, maxAge: 300 } },
  user: { additionalFields: { role: { type: "string", input: false, defaultValue: "user" }, plan: { type: "string", input: false, defaultValue: env.defaultPlan } } },
  emailAndPassword: {
    enabled: true, minPasswordLength: 10, autoSignIn: true,
    sendResetPassword: ({ user, url }) => sendSystemEmail({ to: user.email, subject: "Reset your AGMX password", ...buttonEmail({ heading: "Reset your password", body: "Link expires in one hour.", cta: "Choose a new password", url, footer: "Ignore if you didn't request this." }) })
  },
  plugins: [
    magicLink({ expiresIn: 900, sendMagicLink: ({ email, url }) => sendSystemEmail({ to: email, subject: "Your AGMX sign-in link", ...buttonEmail({ heading: "Sign in to AGMX", body: "One-time link, expires in 15 minutes.", cta: "Sign in to AGMX", url, footer: "Ignore if you didn't request this." }) }) }),
    tanstackStartCookies()
  ],
  hooks: {
    before: createAuthMiddleware(async (ctx) => {
      const email = ctx.body && typeof ctx.body === "object" && "email" in ctx.body && typeof (ctx.body as { email: unknown }).email === "string" ? (ctx.body as { email: string }).email : null
      if (GATED.has(ctx.path) && email && !isEmailAllowed(email)) deny()
    })
  },
  databaseHooks: {
    user: { create: { before: async (u) => { if (!isEmailAllowed(u.email)) deny(); const adm = isAdminEmail(u.email); return { data: { ...u, role: adm ? "admin" : "user", plan: adm ? "unlimited" : env.defaultPlan } } } } },
    session: { create: { before: async (s) => { const [row] = await db.select({ email: schema.user.email, role: schema.user.role }).from(schema.user).where(eq(schema.user.id, s.userId)); if (!row || !isEmailAllowed(row.email)) deny(); if (isAdminEmail(row.email) && row.role !== "admin") await db.update(schema.user).set({ role: "admin", plan: "unlimited" }).where(eq(schema.user.id, s.userId)); return { data: s } } } }
  }
})
export type Session = typeof auth.$Infer.Session
