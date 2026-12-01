/**
 * Reproducible benchmark for the AGMX API and mail engine.
 *
 *   bun run bench                   seed a scratch database, run every case, print a table
 *   bun run bench --json out.json   also write machine-readable results
 *   bun run bench --filter list/    only run cases whose name matches the regex
 *   bun run bench --no-seed         reuse the dataset from a previous run
 *   bun run bench --no-seed --iterations 120   measure the same number of samples for each latency case
 *   bun run bench --no-seed --verify-only      check search and pagination against reference SQL
 *   bun run bench --compare a.json b.json   print a before/after table from two result files
 *
 * Seeding expects an empty database. --reset replaces its public and drizzle schemas. The
 * database name must contain "bench". Defaults to postgres://postgres@localhost:54329/agmx_bench.
 * Requests go through the real API handler in-process, so numbers cover routing, auth, SQL and
 * serialization but not the HTTP server. BENCH_MESSAGES sets the main account's message count.
 */
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { readFileSync, writeFileSync } from "node:fs"
import { performance } from "node:perf_hooks"
import { drizzle } from "drizzle-orm/postgres-js"
import { migrate } from "drizzle-orm/postgres-js/migrator"
import postgres from "postgres"

interface Latency { name: string; n: number; mean: number; p50: number; p95: number; p99: number; min: number; max: number }
interface Throughput { name: string; n: number; requestsPerSecond: number }
type Stat = Latency | Throughput
interface Report { label: string; messages: number; results: Stat[] }
const argv = process.argv.slice(2)
const flag = (n: string) => argv.includes(`--${n}`)
const opt = (n: string) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : undefined }
const fmt = (ms: number) => (ms >= 100 ? ms.toFixed(0) : ms >= 10 ? ms.toFixed(1) : ms >= 1 ? ms.toFixed(2) : ms.toFixed(3))

if (flag("compare")) {
  const files = argv.slice(argv.indexOf("--compare") + 1)
  if (files.length !== 2) throw new Error("Pass baseline.json and updated.json after --compare.")
  const [a, b] = files.map((file) => JSON.parse(readFileSync(file, "utf8")) as Report)
  if (a.messages !== b.messages) throw new Error("Benchmark sizes differ.")
  const after = new Map(b.results.map((r) => [r.name, r]))
  if (a.results.length !== b.results.length || a.results.some((r) => !after.has(r.name)))
    throw new Error("The reports contain different workloads. Use the same --filter for both runs.")
  console.log(`| Workload | ${a.label} p50 | ${b.label} p50 | Speedup | ${a.label} p95 | ${b.label} p95 |
|---|---:|---:|---:|---:|---:|`)
  for (const r of a.results) {
    const n = after.get(r.name)
    if ("p50" in r && n && "p50" in n)
      console.log(`| ${r.name} | ${fmt(r.p50)} ms | ${fmt(n.p50)} ms | ${(r.p50 / n.p50).toFixed(2)}× | ${fmt(r.p95)} ms | ${fmt(n.p95)} ms |`)
  }
  console.log(`
| Concurrent workload | ${a.label} req/s | ${b.label} req/s | Speedup |
|---|---:|---:|---:|`)
  for (const r of a.results) {
    const n = after.get(r.name)
    if ("requestsPerSecond" in r && n && "requestsPerSecond" in n)
      console.log(`| ${r.name} | ${Math.round(r.requestsPerSecond)} | ${Math.round(n.requestsPerSecond)} | ${(n.requestsPerSecond / r.requestsPerSecond).toFixed(2)}× |`)
  }
  process.exit(0)
}

const url = process.env.BENCH_DATABASE_URL ?? "postgres://postgres@localhost:54329/agmx_bench"
if (!/bench/i.test(new URL(url).pathname)) throw new Error('The benchmark database name must contain "bench".')
Object.assign(process.env, { DATABASE_URL: url, MAIL_TRANSPORT: "log", MAIL_DOMAIN: "agmx.bench", APP_URL: "http://agmx.bench", BETTER_AUTH_SECRET: "bench-secret-bench-secret-bench-secret-1", ALERTS: "off", ATTACHMENT_STORAGE: "db", NODE_ENV: "production" })
console.info = () => {}

const S = Number(process.env.BENCH_MESSAGES ?? 200_000), GIANT = 2_000, MID = 200
if (!Number.isSafeInteger(S) || S < 20_000 || S % GIANT !== 0 || S > 10_000_000)
  throw new Error("BENCH_MESSAGES must be a multiple of 2,000 between 20,000 and 10,000,000.")
const sha = (v: string) => createHash("sha256").update(v).digest("hex")
const KEYS = { account: "agmx_acc_benchaccountkey0000000000000000000000", firstContact: "agmx_agt_benchfirstcontact000000000000000000", agent: "agmx_agt_benchagentkey00000000000000000000000" }
const pad = (i: number) => `msg_${String(i).padStart(10, "0")}`
const WORDS = "account,update,invoice,payment,receipt,order,shipping,delivery,tracking,confirm,verify,security,login,password,reset,welcome,team,project,meeting,schedule,calendar,report,quarterly,summary,review,feedback,request,response,support,ticket,issue,resolved,pending,approved,rejected,urgent,reminder,notice,alert,system,service,status,deploy,release,version,build,failed,passed,pipeline,branch,merge,commit,pull,server,database,storage,backup,restore,network,latency,error,warning,metric,dashboard,customer,client,vendor,partner,contract,proposal,quote,estimate,budget,forecast,revenue,expense,refund,credit,balance,statement,subscription,renewal,trial,upgrade,downgrade,cancel,billing,profile,settings,preferences,notification,message,inbox,thread,reply,forward,attachment,document,file,folder,share,access,permission,invite,member,owner,admin,agent,assistant,workflow,automation,trigger,webhook,endpoint,token,secret,domain,record,verified,signature,policy,terms,privacy,compliance,audit,incident,outage,maintenance,window,scheduled,completed,started,stopped,paused,resumed,created,deleted,changed,moved,copied,archived,restored,exported,imported,synced,connected,disconnected,expired,extended,limited,unlimited,monthly,annual,weekly,daily,morning,evening,today,tomorrow,yesterday,monday,friday,weekend,holiday,travel,flight,hotel,booking,reservation,itinerary,passenger,departure,arrival,gate,seat,baggage,checkin,boarding,package,parcel,courier,warehouse,stock,inventory,catalog,product,price,discount,coupon,promo,sale,offer,deal,bundle,gift,reward,points,survey,rating,comment,question,answer,guide,tutorial,docs,changelog,roadmap,feature,bug,patch,hotfix,rollback,migration,schema,index,query,cache,queue,worker,job,batch,stream,event,log,trace,span,sample,rate,limit,quota,usage,capacity,scale,region,zone,cluster,node,instance,container,image,registry,artifact,bundle2,module,library,package2,dependency,license,notice2".split(",")

const sql = postgres(url, { max: 4, onnotice: () => {} })

const seed = async () => {
  const t0 = performance.now(), q = (text: string) => sql.unsafe(text)
  const [state] = await sql`select exists (select 1 from pg_tables where schemaname in ('public', 'drizzle')) as populated`
  if (state.populated && !flag("reset")) throw new Error("Benchmark tables exist. Pass --no-seed to reuse them or --reset to replace them.")
  if (flag("reset")) await q("drop schema if exists public cascade; drop schema if exists drizzle cascade; create schema public;")
  await migrate(drizzle(sql), { migrationsFolder: new URL("../drizzle", import.meta.url).pathname })
  // Bulk-load without the trigram index, then rebuild it: row-at-a-time GIN maintenance would dominate seeding.
  const gin = await sql<{ indexname: string; indexdef: string }[]>`select indexname, indexdef from pg_indexes where schemaname = 'public' and indexdef ilike '%using gin%'`
  for (const g of gin) await q(`drop index "${g.indexname}"`)
  // bw(seed, n): n deterministic pseudo-random words. bh(m, k): the k-th independent 16-bit hash of a row.
  await q(`create function bw(seed int, n int) returns text language sql immutable as $$ select string_agg((array[${WORDS.map((w) => `'${w}'`).join(",")}])[1 + ((hashint4(seed * 131 + k) & 2147483647) % ${WORDS.length})], ' ') from generate_series(1, n) k $$`)
  await q(`create function bh(m text, k int) returns int language sql immutable as $$ select ('x' || substr(m, k * 4 + 1, 4))::bit(16)::int $$`)
  await q(`insert into "user" (id, name, email, role, plan) select 'usr_' || n, 'Bench ' || n, n || '@owner.example', 'user', 'unlimited' from unnest(array['bench', ${Array.from({ length: 20 }, (_, i) => `'n${i + 1}'`).join(",")}]) n`)
  await q(`insert into agents (id, user_id, name, webhook_secret, send_policy) select 'agt_b' || n, 'usr_bench', 'Agent ' || n, 'whsec_bench', case when n = 1 then 'first_contact' else 'auto' end from generate_series(1, 4) n`)
  await q(`insert into agents (id, user_id, name, webhook_secret) select 'agt_n' || n, 'usr_n' || n, 'Noise ' || n, 'whsec_bench' from generate_series(1, 20) n`)
  await q(`insert into inboxes (id, user_id, agent_id, local_part, domain, address, display_name) select 'inb_b' || n, 'usr_bench', 'agt_b' || ((n + 1) / 2), 'bench' || n, 'agmx.bench', 'bench' || n || '@agmx.bench', 'Bench ' || n from generate_series(1, 8) n`)
  await q(`insert into inboxes (id, user_id, agent_id, local_part, domain, address) select 'inb_n' || n, 'usr_n' || n, 'agt_n' || n, 'noise' || n, 'agmx.bench', 'noise' || n || '@agmx.bench' from generate_series(1, 20) n`)
  await q(`insert into inbox_rules (id, user_id, inbox_id, position, field, value, action, target) values ('rul_b1', 'usr_bench', 'inb_b2', 0, 'domain', 'sender1.example', 'label', 'vip'), ('rul_b2', 'usr_bench', 'inb_b2', 1, 'subject', 'unsubscribe-me', 'block', null), ('rul_b3', 'usr_bench', 'inb_b2', 2, 'sender', 'boss@corp.example', 'label', 'boss')`)
  await q(`insert into api_keys (id, user_id, agent_id, name, prefix, key_hash) values ('key_acc', 'usr_bench', null, 'bench', 'agmx_acc', '${sha(KEYS.account)}'), ('key_fc', 'usr_bench', 'agt_b1', 'bench fc', 'agmx_agt', '${sha(KEYS.firstContact)}'), ('key_agt', 'usr_bench', 'agt_b2', 'bench agent', 'agmx_agt', '${sha(KEYS.agent)}')`)
  await q(`insert into suppressions (id, address, reason) select 'sup_' || n, 'bounced' || n || '@gone.example', 'bounce' from generate_series(1, 500) n`)
  await q(`insert into usage_daily (user_id, day, sent, received) select u.id, (current_date - d)::date, 40 + d, 300 + d from "user" u, generate_series(0, 59) d`)

  // One row per message: owner, inbox, thread, state and timestamp. The main account's messages
  // and the 20 noise accounts' messages interleave across the same ~${Math.round((S * 1.5 * 51) / 86_400)} days.
  await q(`
    create unlogged table bench_src as
    with base as (
      select i, i * 3 as pos, 'usr_bench'::text as user_id,
        case when i % ${S / GIANT} = 0 or i % ${S / MID} = 7 or (hashint4(i * 3) & 1023) < 512 then 1 else 2 + ((hashint4(i * 5) & 2147483647) % 7) end as ib
      from generate_series(1, ${S}) i
      union all
      select ${S} + i, i * 6 - 1, 'usr_n' || (1 + i % 20), 100 + (1 + i % 20) from generate_series(1, ${S / 2}) i
    )
    select i, user_id, md5(i::text) as m, case when ib > 100 then 'inb_n' || (ib - 100) else 'inb_b' || ib end as inbox_id,
      case when user_id = 'usr_bench' and i % ${S / GIANT} = 0 then 'thr_giant' when user_id = 'usr_bench' and i % ${S / MID} = 7 then 'thr_mid' else 'thr_' || ib || '_' || (i / 6) end as thread_id,
      case when user_id = 'usr_bench' and i % ${S / 25} = 3 then 'draft' when user_id = 'usr_bench' and i % ${Math.floor(S / 6)} = 4 then 'scheduled' when user_id = 'usr_bench' and i % ${Math.floor(S / 12)} = 5 then 'pending_approval' when user_id = 'usr_bench' and i % ${S / 4} = 9 then 'rejected'
        when bh(md5(i::text), 0) % 10 < 7 then 'received' when bh(md5(i::text), 1) % 100 < 1 then 'bounced' when bh(md5(i::text), 1) % 100 < 10 then 'delivered' else 'sent' end as status,
      now() - ((${S * 3} - pos) * interval '25.5 seconds') as created_at
    from base`)
  await q(`insert into threads (id, user_id, inbox_id, subject, created_at, last_message_at) select thread_id, min(user_id), min(inbox_id), 'seed', min(created_at), max(created_at) from bench_src group by thread_id`)
  for (let lo = 0; lo < S + S / 2; lo += 5_000) {
    await q(`
      insert into messages (id, user_id, inbox_id, thread_id, direction, status, rfc_message_id, from_address, from_name, "to", subject, text, html, snippet, security, safe_text, send_at, held_reason, labels, is_read, is_starred, is_archived, is_spam, provider_message_id, error, size_bytes, created_at)
      select 'msg_' || lpad(s.i::text, 10, '0'), s.user_id, s.inbox_id, s.thread_id, d.dir, s.status, '<' || s.i || '@mail.example>',
        case when d.dir = 'inbound' then d.ext else ib.address end, case when d.dir = 'inbound' then 'Sender ' || (bh(s.m, 2) % 2000) else ib.display_name end,
        jsonb_build_array(jsonb_build_object('name', null, 'address', case when d.dir = 'inbound' then ib.address else d.ext end)),
        case when s.i % 6 = 0 then '' else 'Re: ' end || bw(s.i / 6, 5), b.body, case when bh(s.m, 3) % 5 < 2 then '<div><p>' || replace(b.body, ' ref-', '</p><p>ref-') || '</p></div>' end, left(b.body, 200),
        case when d.dir = 'inbound' then '{"risk":"low","score":0,"reasons":[],"hiddenContent":false,"sender":"verified"}'::jsonb end, case when d.dir = 'inbound' then b.body end,
        case when s.status = 'scheduled' then now() + interval '20 days' end, case when s.status = 'pending_approval' then 'Requires approval.' end,
        case when bh(s.m, 4) % 20 = 0 then '["vip"]'::jsonb else '[]'::jsonb end,
        d.dir = 'outbound' or bh(s.m, 5) % 100 < 97, bh(s.m, 6) % 500 = 0, bh(s.m, 7) % 20 = 0, d.dir = 'inbound' and bh(s.m, 4) % 64 = 1,
        case when d.dir = 'outbound' and s.status in ('sent', 'delivered', 'bounced') then 'prov_' || s.i end, case when s.status = 'bounced' then 'Permanent/General: user unknown' end, length(b.body), s.created_at
      from bench_src s join inboxes ib on ib.id = s.inbox_id
        cross join lateral (select case when s.status = 'received' then 'inbound' else 'outbound' end as dir, 'user' || (bh(s.m, 2) % 2000) || '@sender' || (bh(s.m, 2) % 40) || '.example' as ext) d
        cross join lateral (select bw(s.i, 110) || ' ref-' || lpad(s.i::text, 10, '0') || ' inv-' || lpad((s.i % 1000)::text, 4, '0') as body) b
      where s.i > ${lo} and s.i <= ${lo + 5_000}`)
  }
  await q(`insert into attachments (id, user_id, message_id, filename, content_type, size, content) select 'att_' || i, user_id, 'msg_' || lpad(i::text, 10, '0'), 'report-' || i || '.txt', 'text/plain', 1024, decode(repeat('61', 1024), 'hex') from bench_src where bh(m, 3) % 25 = 0`)
  await q(`
    update threads t set subject = s.subject, snippet = s.snippet, message_count = s.n, unread_count = s.unread, participants = s.parts from (
      select thread_id, (array_agg(subject order by created_at))[1] as subject, (array_agg(snippet order by created_at desc))[1] as snippet,
        count(*) filter (where status not in ('draft','scheduled','pending_approval','rejected'))::int as n,
        count(*) filter (where direction = 'inbound' and not is_read and not is_spam)::int as unread,
        jsonb_build_array(jsonb_build_object('name', min(from_name), 'address', min(from_address))) as parts
      from messages group by thread_id) s where t.id = s.thread_id`)
  await q(`insert into webhook_deliveries (id, user_id, agent_id, event, url, payload, status, attempts, delivered_at) select 'evt_' || n, 'usr_bench', 'agt_b1', 'message.received', 'https://hooks.example/agmx', '{}'::jsonb, 'success', 1, now() from generate_series(1, 5000) n`)
  await q("drop table bench_src; drop function bw(int, int); drop function bh(text, int)")
  for (const g of gin) await q(g.indexdef)
  await q("vacuum analyze")
  console.log(`seeded ${(S * 1.5).toLocaleString()} messages in ${((performance.now() - t0) / 1000).toFixed(1)}s`)
}

if (!flag("no-seed")) await seed()
// A reused dataset may predate newer migrations: bring it up to date the way a deploy would.
else {
  await migrate(drizzle(sql), { migrationsFolder: new URL("../drizzle", import.meta.url).pathname })
  await sql.unsafe("vacuum analyze")
}
if (flag("seed-only")) { await sql.end(); process.exit(0) }
await sql`update api_keys set last_used_at = null`

const [{ handleApiRequest }, { mailService }, mime, { analyzeSecurity }, { extract }, mcp, { stopWorkers }, { sqlClient }] = await Promise.all([
  import("../src/server/http/web-handler"), import("../src/server/services/Mail"), import("../src/server/mail/compose"), import("../src/server/mail/security"),
  import("../src/server/mail/extract"), import("../src/server/mcp"), import("../src/server/runtime"), import("../src/server/services/Db")
])
await stopWorkers()
// The baseline revision exported its native async implementation as handleRpcAsync.
const handleRpc = "handleRpcAsync" in mcp ? mcp.handleRpcAsync as typeof mcp.handleRpc : mcp.handleRpc

const call = async (method: string, path: string, body?: unknown, key = KEYS.account) => {
  const res = await handleApiRequest(new Request(`http://agmx.bench/api/v1${path}`, { method, headers: { authorization: `Bearer ${key}`, ...(body === undefined ? {} : { "content-type": "application/json" }) }, body: body === undefined ? undefined : JSON.stringify(body) }))
  const text = await res.text()
  if (res.status >= 400) throw new Error(`${method} ${path} -> ${res.status} ${text.slice(0, 300)}`)
  return text ? JSON.parse(text) : null
}

const results: Stat[] = [], only = opt("filter") ? new RegExp(opt("filter")!) : null, budget = Number(opt("budget") ?? 1500)
const iterations = opt("iterations") === undefined ? undefined : Number(opt("iterations"))
if (iterations !== undefined && (!Number.isSafeInteger(iterations) || iterations < 1)) throw new Error("--iterations requires a positive integer.")
interface Case { setup?: (i: number) => Promise<unknown>; run: (i: number, ctx: any) => Promise<unknown> | unknown; teardown?: (i: number, ctx: any, out: any) => Promise<unknown>; min?: number; max?: number; warm?: number; reps?: number }
const bench = async (name: string, c: Case | Case["run"]) => {
  if (only && !only.test(name)) return
  const k: Case = typeof c === "function" ? { run: c } : c, min = iterations ?? k.min ?? 30, max = iterations ?? k.max ?? 5_000, reps = k.reps ?? 1, times: number[] = []
  const once = async (i: number, record: boolean) => {
    const ctx = k.setup ? await k.setup(i) : undefined, t = performance.now(), out = await k.run(i, ctx), dt = performance.now() - t
    if (record) times.push(dt)
    if (k.teardown) await k.teardown(i, ctx, out)
  }
  // Exclude warm-up calls from latency samples.
  const warm = k.warm ?? 24
  for (let i = 0; i < warm; i++) await once(i, false)
  for (let i = warm, start = performance.now(); times.length < max && (times.length < min || performance.now() - start < budget); i++) await once(i, true)
  times.sort((a, b) => a - b)
  const q = (p: number) => times[Math.min(times.length - 1, Math.floor(times.length * p))]! / reps
  const r: Latency = { name, n: times.length, mean: times.reduce((a, b) => a + b, 0) / times.length / reps, p50: q(0.5), p95: q(0.95), p99: q(0.99), min: times[0]! / reps, max: times[times.length - 1]! / reps }
  results.push(r)
  console.log(`${name.padEnd(44)} n=${String(r.n).padStart(5)}  p50 ${fmt(r.p50).padStart(8)} ms  p95 ${fmt(r.p95).padStart(8)} ms  mean ${fmt(r.mean).padStart(8)} ms`)
}

// ---- Fixtures ---------------------------------------------------------------
const midMsg = pad(S / 2 + 1), giantMsgs = Array.from({ length: 40 }, (_, i) => pad((S / GIANT) * (i + 5)))
const smallThreadMsg = (await sql<{ id: string; thread_id: string; rfc: string }[]>`select m.id, m.thread_id, m.rfc_message_id as rfc from messages m join threads t on t.id = m.thread_id where m.inbox_id = 'inb_b3' and m.direction = 'inbound' and t.message_count between 2 and 4 order by m.created_at desc limit 1`)[0]!
const giantInbound = (await sql<{ id: string; rfc: string }[]>`select id, rfc_message_id as rfc from messages where thread_id = 'thr_giant' and direction = 'inbound' and is_read order by created_at desc limit 1`)[0]!
const unreadIds = (await sql<{ id: string }[]>`select id from messages where user_id = 'usr_bench' and direction = 'inbound' and is_read order by created_at desc limit 200`).map((r) => r.id)
const knownContact = (await sql<{ a: string }[]>`select from_address as a from messages where inbox_id = 'inb_b1' and direction = 'inbound' order by created_at asc limit 1`)[0]!.a
const page2 = (await call("GET", `/messages?limit=100`)).nextCursor as string
const midAt = (await sql<{ at: string }[]>`select to_char(created_at at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as at from messages where id = ${pad(S / 2 + 1)}`)[0]!.at
const recentCutoff = (await sql<{ at: string }[]>`select max(created_at) - interval '1 hour' as at from messages where user_id = 'usr_bench'`)[0]!.at
const since = encodeURIComponent(new Date(recentCutoff).toISOString())
const deepCursor = Buffer.from(`${midAt}|${pad(S / 2 + 1)}`).toString("base64url")
const principal = { userId: "usr_bench", email: "bench@owner.example", role: "user", plan: "unlimited", kind: "account_key" as const, agentId: null, apiKeyId: "key_acc" }
// Compare the API with a direct, unindexed description of the mailbox. In particular,
// a fast search must still find old matches and keep the created_at/id tie-breaker.
if (flag("verify-only")) {
  const checks = [
    { q: "ACCOUNT" }, { q: "account update" }, { q: "inv-0017" }, { q: "ref-0000000001" },
    { q: "zzyyxxwwvv" }, { q: "_%" }, { q: "user1@sender", inbox: "inb_b1" },
    { q: "account", agent: "agt_b2" }, { q: "account", deep: true }, { deep: true }
  ]
  for (const { q, inbox, agent, deep } of checks) {
    const pattern = q ? "%" + q.replace(/[\\%_]/g, "\\$&") + "%" : null
    const expected = await sql`
      select m.id from messages m join inboxes i on i.id = m.inbox_id
      where m.user_id = 'usr_bench' and m.status not in ('draft','scheduled','pending_approval','rejected')
      and (${inbox ?? null}::text is null or i.id = ${inbox ?? null})
      and (${agent ?? null}::text is null or i.agent_id = ${agent ?? null})
      and (${!deep} or (m.created_at, m.id) < (${midAt}::timestamptz, ${midMsg}))
      and (${pattern}::text is null or concat_ws(' ', m.subject, m.from_address, m.from_name, m.text,
        case when m.safe_text is distinct from m.text then m.safe_text end, m."to"::text) ilike ${pattern})
      order by m.created_at desc, m.id desc limit 26`
    const params = new URLSearchParams({ limit: "25" })
    if (q) params.set("q", q)
    if (inbox) params.set("inboxId", inbox)
    if (deep) params.set("cursor", deepCursor)
    const page = await call("GET", `/messages?${params}`, undefined, agent ? KEYS.agent : KEYS.account)
    assert.deepEqual(page.messages.map((m: { id: string }) => m.id), expected.slice(0, 25).map((m) => m.id), String(params))
    assert.equal(Boolean(page.nextCursor), expected.length > 25, String(params))
  }
  console.log(`Verified ordered IDs and pagination in ${checks.length} mailbox queries.`)
  await Promise.all([sql.end(), sqlClient.end()])
  process.exit(0)
}
let seq = 0
const uniq = () => `${Date.now().toString(36)}${(seq++).toString(36)}`
const rawMail = (o: { to: string; subject: string; inReplyTo?: string; html?: boolean; attachKb?: number }) => {
  const id = `<${uniq()}@ext.example>`, head = `From: "Dana Reyes" <dana@partner.example>\r\nTo: ${o.to}\r\nSubject: ${o.subject}\r\nMessage-ID: ${id}\r\n${o.inReplyTo ? `In-Reply-To: ${o.inReplyTo}\r\nReferences: ${o.inReplyTo}\r\n` : ""}Date: ${new Date().toUTCString()}\r\nMIME-Version: 1.0\r\n`
  const text = "Hi team,\r\n\r\nYour verification code is 482913. It expires in 10 minutes.\r\nOpen https://app.partner.example/verify?token=abc123 to confirm your login.\r\n\r\nThanks,\r\nDana\r\n"
  if (!o.html && !o.attachKb) return Buffer.from(`${head}Content-Type: text/plain; charset=utf-8\r\n\r\n${text}`)
  const html = `<html><head><style>.pre{display:none}</style></head><body><div class="pre">Preview text for the inbox list</div><table><tr><td><h1>Confirm your login</h1><p>Your verification code is <b>482913</b>. It expires in 10 minutes.</p><p><a href="https://app.partner.example/verify?token=abc123">Verify email</a> · <a href="https://app.partner.example/unsubscribe?u=1">Unsubscribe</a></p>${"<p>Quarterly report summary and account update for your records.</p>".repeat(40)}</td></tr></table></body></html>`
  const alt = `--alt\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n${text}\r\n--alt\r\nContent-Type: text/html; charset=utf-8\r\n\r\n${html}\r\n--alt--`
  if (!o.attachKb) return Buffer.from(`${head}Content-Type: multipart/alternative; boundary="alt"\r\n\r\n${alt}\r\n`)
  const b64 = Buffer.alloc(o.attachKb * 1024, "report data ").toString("base64").replace(/.{76}/g, "$&\r\n")
  return Buffer.from(`${head}Content-Type: multipart/mixed; boundary="mix"\r\n\r\n--mix\r\nContent-Type: multipart/alternative; boundary="alt"\r\n\r\n${alt}\r\n--mix\r\nContent-Type: text/csv; name="report.csv"\r\nContent-Disposition: attachment; filename="report.csv"\r\nContent-Transfer-Encoding: base64\r\n\r\n${b64}\r\n--mix--\r\n`)
}
const htmlMail = rawMail({ to: "bench3@agmx.bench", subject: "Confirm your login", html: true }), bigMail = rawMail({ to: "bench3@agmx.bench", subject: "Report", attachKb: 256 })
const parsedHtml = await mime.parseMime(htmlMail)

// ---- Reads ------------------------------------------------------------------
await bench("read/health", () => call("GET", "/health"))
await bench("read/me", () => call("GET", "/me"))
await bench("read/agents", () => call("GET", "/agents"))
await bench("read/inboxes", () => call("GET", "/inboxes"))
await bench("read/agent", () => call("GET", "/agents/agt_b1"))
await bench("read/usage", () => call("GET", "/usage?days=30"))
await bench("read/api-keys", () => call("GET", "/api-keys"))
await bench("read/inbox-rules", () => call("GET", "/inboxes/inb_b2/rules"))
await bench("read/webhook-deliveries", () => call("GET", "/agents/agt_b1/webhook-deliveries"))
await bench("read/reputation", () => call("GET", "/agents/agt_b1/reputation"))
await bench("read/approvals", () => call("GET", "/approvals"))
await bench("list/default", () => call("GET", "/messages"))
await bench("list/limit-100", () => call("GET", "/messages?limit=100"))
await bench("list/cursor-page-2", () => call("GET", `/messages?limit=100&cursor=${page2}`))
await bench("list/cursor-deep", () => call("GET", `/messages?limit=40&cursor=${deepCursor}`))
await bench("list/folder-inbox", () => call("GET", "/messages?folder=inbox&limit=40"))
await bench("list/folder-inbox-one-inbox", () => call("GET", "/messages?folder=inbox&inboxId=inb_b5&limit=40"))
await bench("list/folder-sent", () => call("GET", "/messages?folder=sent&limit=40"))
await bench("list/folder-drafts", () => call("GET", "/messages?folder=drafts&limit=40"))
await bench("list/folder-scheduled", () => call("GET", "/messages?folder=scheduled&limit=40"))
await bench("list/folder-pending", () => call("GET", "/messages?folder=pending&limit=40"))
await bench("list/folder-starred", () => call("GET", "/messages?folder=starred&limit=40"))
await bench("list/folder-archived", () => call("GET", "/messages?folder=archived&limit=40"))
await bench("list/folder-spam", () => call("GET", "/messages?folder=spam&limit=40"))
await bench("list/unread", () => call("GET", "/messages?unread=true&limit=40"))
await bench("list/inbox-unread", () => call("GET", "/messages?folder=inbox&unread=true&limit=40"))
await bench("list/unread-one-inbox", () => call("GET", "/messages?inboxId=inb_b5&unread=true&limit=40"))
await bench("list/by-agent", () => call("GET", "/messages?agentId=agt_b3&limit=40"))
await bench("list/by-thread", () => call("GET", "/messages?threadId=thr_mid&limit=40"))
await bench("list/since-recent", () => call("GET", `/messages?since=${since}`))
await bench("list/agent-key", () => call("GET", "/messages?limit=40", undefined, KEYS.agent))
await bench("list/agent-key-unread", () => call("GET", "/messages?unread=true&limit=40", undefined, KEYS.agent))
await bench("search/unique-token", (i) => call("GET", `/messages?q=ref-${String(1 + (1000 + (i % 5000) * 17) % S).padStart(10, "0")}`))
await bench("search/200-matches", (i) => call("GET", `/messages?q=inv-${String(i % 1000).padStart(4, "0")}`))
await bench("search/common-word", (i) => call("GET", `/messages?q=${WORDS[i % 40]}`))
await bench("search/two-words", (i) => call("GET", `/messages?q=${WORDS[i % 40]}%20${WORDS[(i + 1) % 40]}`))
await bench("search/no-match", () => call("GET", "/messages?q=zzyyxxwwvv"))
await bench("search/in-inbox-folder", (i) => call("GET", `/messages?folder=inbox&q=inv-${String(i % 1000).padStart(4, "0")}`))
await bench("search/sender-address", (i) => call("GET", `/messages?q=user${i % 2000}@sender`))
await bench("message/get", () => call("GET", `/messages/${midMsg}`))
await bench("message/get-agent-key", () => call("GET", `/messages/${smallThreadMsg.id}`, undefined, KEYS.agent))
await bench("threads/list", () => call("GET", "/threads"))
await bench("threads/list-one-inbox", () => call("GET", "/threads?inboxId=inb_b5"))
await bench("threads/get-small", () => call("GET", `/threads/${smallThreadMsg.thread_id}`))
await bench("threads/get-200-messages", { run: () => call("GET", "/threads/thr_mid"), min: 15 })
await bench("threads/get-2000-messages", { run: () => call("GET", "/threads/thr_giant"), min: 10, warm: 12 })
await bench("mcp/list_messages", () => handleRpc(principal, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "list_messages", arguments: { folder: "inbox", unread: true } } }))
await bench("mcp/get_message", () => handleRpc(principal, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "get_message", arguments: { messageId: midMsg, markRead: false } } }))

// ---- Writes -----------------------------------------------------------------
const flip = (id: string) => ({ setup: () => call("PATCH", `/messages/${id}`, { isRead: false }), run: () => call("GET", `/messages/${id}?markRead=true`) })
await bench("write/mark-read (small thread)", flip(smallThreadMsg.id))
await bench("write/mark-read (2000-message thread)", flip(giantInbound.id))
await bench("write/toggle-read", (i) => call("PATCH", `/messages/${unreadIds[Math.floor(i / 2) % unreadIds.length]}`, { isRead: i % 2 === 0 }))
await bench("write/star (2000-message thread)", (i) => call("PATCH", `/messages/${giantMsgs[Math.floor(i / 2) % giantMsgs.length]}`, { isStarred: i % 2 === 0 }))
await bench("write/archive", (i) => call("PATCH", `/messages/${unreadIds[Math.floor(i / 2) % unreadIds.length]}`, { isArchived: i % 2 === 0 }))
await bench("write/labels", (i) => call("PATCH", `/messages/${unreadIds[Math.floor(i / 2) % unreadIds.length]}`, { labels: i % 2 ? ["todo"] : [] }))
await bench("write/draft-create", { run: () => call("POST", "/drafts", { from: "bench3@agmx.bench", to: "dana@partner.example", subject: "Draft", text: "Working on it." }), teardown: (_i, _c, out) => call("DELETE", `/drafts/${out.id}`) })
await bench("write/draft-update", { setup: () => call("POST", "/drafts", { from: "bench3@agmx.bench", to: "dana@partner.example", subject: "Draft", text: "v1" }), run: (_i, d) => call("PATCH", `/drafts/${d.id}`, { text: "v2 of the draft body" }), teardown: (_i, d) => call("DELETE", `/drafts/${d.id}`) })
await bench("write/draft-send", { setup: () => call("POST", "/drafts", { from: "bench3@agmx.bench", to: "dana@partner.example", subject: "Draft", text: "Ready." }), run: (_i, d) => call("POST", `/drafts/${d.id}/send`, {}) })
await bench("write/delete-message", { setup: () => call("POST", "/drafts", { from: "bench3@agmx.bench", to: "dana@partner.example", subject: "Draft", text: "Bye." }), run: (_i, d) => call("DELETE", `/messages/${d.id}`) })
await bench("send/new-thread", () => call("POST", "/messages", { from: "bench3@agmx.bench", to: "dana@partner.example", subject: `Status ${uniq()}`, text: "All systems nominal." }))
await bench("send/with-idempotency-key", () => call("POST", "/messages", { from: "bench3@agmx.bench", to: "dana@partner.example", subject: "Status", text: "All systems nominal.", idempotencyKey: uniq() }))
await bench("send/three-recipients-html", () => call("POST", "/messages", { from: "bench3@agmx.bench", to: ["dana@partner.example", "lee@partner.example"], cc: "ops@partner.example", subject: "Weekly report", text: "Report attached inline.", html: "<p>Report <b>attached</b> inline.</p>" }))
await bench("send/reply (small thread)", () => call("POST", `/messages/${smallThreadMsg.id}/reply`, { text: "Thanks, got it." }))
await bench("send/reply (2000-message thread)", () => call("POST", `/messages/${giantInbound.id}/reply`, { text: "Thanks, got it." }))
await bench("send/to-local-inbox", () => call("POST", "/messages", { from: "bench3@agmx.bench", to: "bench5@agmx.bench", subject: `Handoff ${uniq()}`, text: "Passing this to you." }))
await bench("send/agent-key", () => call("POST", "/messages", { from: "bench3@agmx.bench", to: "dana@partner.example", subject: "Status", text: "All systems nominal." }, KEYS.agent))
await bench("send/first-contact-check (100k inbox)", () => call("POST", "/messages", { from: "bench1@agmx.bench", to: knownContact, subject: "Following up", text: "Checking in." }, KEYS.firstContact))
await bench("send/first-contact-held (100k inbox)", { run: () => call("POST", "/messages", { from: "bench1@agmx.bench", to: `stranger-${uniq()}@nowhere.example`, subject: "Hello", text: "Cold outreach." }, KEYS.firstContact), teardown: (_i, _c, out) => call("DELETE", `/messages/${out.id}`) })
await bench("wait/already-arrived", () => call("GET", `/messages/wait?timeout=1&since=${since}`))
await bench("ingest/plain (new thread)", () => mailService.ingestRaw(rawMail({ to: "bench3@agmx.bench", subject: `Hello ${uniq()}` }), ["bench3@agmx.bench"], { dmarc: "PASS" }))
await bench("ingest/html (new thread)", () => mailService.ingestRaw(rawMail({ to: "bench3@agmx.bench", subject: `Login ${uniq()}`, html: true }), ["bench3@agmx.bench"], { dmarc: "PASS" }))
await bench("ingest/reply (small thread)", () => mailService.ingestRaw(rawMail({ to: "bench3@agmx.bench", subject: "Re: thread", inReplyTo: smallThreadMsg.rfc }), ["bench3@agmx.bench"], { dmarc: "PASS" }))
await bench("ingest/reply (2000-message thread)", () => mailService.ingestRaw(rawMail({ to: "bench1@agmx.bench", subject: "Re: thread", inReplyTo: giantInbound.rfc }), ["bench1@agmx.bench"], { dmarc: "PASS" }))
await bench("ingest/with-rules", () => mailService.ingestRaw(rawMail({ to: "bench2@agmx.bench", subject: `Hello ${uniq()}` }), ["bench2@agmx.bench"], { dmarc: "PASS" }))
await bench("ingest/256kb-attachment", () => mailService.ingestRaw(rawMail({ to: "bench3@agmx.bench", subject: `Report ${uniq()}`, attachKb: 256 }), ["bench3@agmx.bench"], { dmarc: "PASS" }))
await bench("ingest/unknown-recipient", () => mailService.ingestRaw(rawMail({ to: "nobody@agmx.bench", subject: "Hello" }), ["nobody@agmx.bench"], {}))

// ---- Concurrency ------------------------------------------------------------
const throughput = async (name: string, fn: (i: number) => Promise<unknown>, workers = 32, ms = 2_000) => {
  if (only && !only.test(name)) return
  for (let i = 0; i < 50; i++) await fn(i)
  let n = 0; const end = performance.now() + ms, t0 = performance.now()
  await Promise.all(Array.from({ length: workers }, async (_, w) => { for (let i = w; performance.now() < end; i += workers) { await fn(i); n++ } }))
  const per = (performance.now() - t0) / n
  results.push({ name, n, requestsPerSecond: 1000 / per })
  console.log(`${name.padEnd(44)} n=${String(n).padStart(5)}  ${(1000 / per).toFixed(0).padStart(8)} req/s  (${fmt(per)} ms per request across ${workers} workers)`)
}
await throughput("concurrent/list-default x32", () => call("GET", "/messages"))
await throughput("concurrent/message-get x32", () => call("GET", `/messages/${midMsg}`))
await throughput("concurrent/list-unread x32", () => call("GET", "/messages?folder=inbox&unread=true&limit=40"))
await throughput("concurrent/ingest x32", () => mailService.ingestRaw(rawMail({ to: "bench4@agmx.bench", subject: `Hello ${uniq()}` }), ["bench4@agmx.bench"], { dmarc: "PASS" }))
await throughput("concurrent/send x32", () => call("POST", "/messages", { from: "bench4@agmx.bench", to: "dana@partner.example", subject: `Status ${uniq()}`, text: "All systems nominal." }))

// ---- CPU --------------------------------------------------------------------
const cpu = (name: string, fn: () => unknown, reps = 200) => bench(name, { run: async () => { for (let i = 0; i < reps; i++) await fn() }, min: 20, max: 400, warm: 5, reps })
await cpu("cpu/parseMime html", () => mime.parseMime(htmlMail))
await cpu("cpu/parseMime 256kb attachment", () => mime.parseMime(bigMail), 20)
await cpu("cpu/composeMime", () => mime.composeMime({ from: { name: "Bench", address: "bench3@agmx.bench" }, to: [{ name: "Dana", address: "dana@partner.example" }], cc: [], bcc: [], replyTo: [], subject: "Weekly report", text: parsedHtml.text, html: parsedHtml.html, messageId: "<x@agmx.bench>", attachments: [] }))
await cpu("cpu/analyzeSecurity html", () => analyzeSecurity(parsedHtml.subject, parsedHtml.text, parsedHtml.html))
await cpu("cpu/extract html", () => extract(parsedHtml.subject, parsedHtml.text, parsedHtml.html))
await cpu("cpu/htmlToText", () => mime.htmlToText(parsedHtml.html!))

if (opt("json")) writeFileSync(opt("json")!, JSON.stringify({ label: opt("label") ?? "run", messages: S * 1.5, node: process.version, postgres: (await sql`show server_version`)[0].server_version, results }, null, 2))
await Promise.all([sql.end(), sqlClient.end()])
process.exit(0)
