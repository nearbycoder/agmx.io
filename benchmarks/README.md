# Mail performance

Measured December 1, 2026 against commit `4ef7453`. On a 300,000-message fixture, common-word search was **over 1,800× faster** and deep cursor pagination was **181× faster** at the median. Across all 81 latency workloads, 68 had lower measured medians. The median of the per-workload speedups was **1.79×**, with each workload weighted equally. Actual traffic weights will change that number.

## Latency

Times are milliseconds per operation. A speedup of 2× means the updated operation took half as long.

| Workload | Baseline p50 | Updated p50 | Speedup | Baseline p95 | Updated p95 |
|---|---:|---:|---:|---:|---:|
| Common-word search | 594.42 | 0.329 | 1,804.50× | 1,135.34 | 0.503 |
| Deep cursor page | 72.08 | 0.399 | 180.61× | 85.55 | 0.661 |
| Two-word phrase search | 272.82 | 12.97 | 21.04× | 424.18 | 20.80 |
| Search with 200 matches | 19.7 | 9.74 | 2.02× | 22.2 | 169 |
| Starred folder | 16.17 | 0.253 | 64.00× | 19.15 | 0.301 |
| Agent reputation | 19.89 | 1.19 | 16.65× | 22.60 | 1.64 |
| Hold a first-contact send in a 100k-message inbox | 112.31 | 6.79 | 16.55× | 204.79 | 33.10 |
| Read a 2,000-message thread | 64.90 | 47.66 | 1.36× | 82.32 | 265.82 |
| Send a new message | 22.22 | 12.30 | 1.81× | 38.05 | 15.26 |
| Ingest a plain message | 5.98 | 6.52 | 0.92× | 11.02 | 8.23 |
| Default message list | 0.268 | 0.564 | 0.48× | 0.401 | 0.835 |
| Search with no matches | 0.078 | 0.392 | 0.20× | 0.185 | 0.754 |

The full-suite p95 rose on large thread reads and searches with 200 matches. We repeated just those two cases for 120 samples per revision after the write tests. At that point the large thread held 2,288 messages on both revisions. Its p95 fell from 70.7 to 58.6 ms in the repeat, and search p95 fell from 191 to 9.21 ms. The medians improved in both runs. The tail results varied enough that we cannot claim a consistent p95 improvement on these paths. [Baseline repeat](tail-baseline.json) · [Updated repeat](tail-updated.json)

## Throughput

Each measurement ran 32 concurrent workers for two seconds after warm-up. Requests per second include time to finish the last in-flight requests.

| Workload | Baseline req/s | Updated req/s | Change |
|---|---:|---:|---:|
| list-default | 4,204 | 5,513 | 1.31× |
| message-get | 15,129 | 31,519 | 2.08× |
| list-unread | 1,926 | 4,010 | 2.08× |
| ingest | 168 | 153 | 0.91× |
| send | 55 | 69 | 1.27× |

The full result files include sample counts, median, p95, p99 and mean for each latency case, plus completed requests and throughput for each concurrent case. [Baseline JSON](baseline.json) · [Updated JSON](updated.json)

## What changed

- Cursor queries seek by timestamp and ID. Partial indexes let folder and unread views skip unrelated rows.
- Search text lives in a separate table. Common queries can fill a page by reading recent text in order. The trigram index handles older and selective matches. A query that finds nothing pays for both lookups.
- Thread summaries update incrementally on ordinary inserts and flag changes. Mail writes group related changes into one database transaction. First-contact checks use indexed sender and recipient lookups. Reputation counts use an index covering the sending inbox and delivery status.
- REST, MCP and the tests call the same async services directly. The production server drains in-flight requests and worker jobs and releases its database connections on shutdown.

## Correctness

All 101 application tests passed, including concurrent deliveries, quota enforcement, draft edits, and shutdown. Type checking and the production build passed. The TypeScript SDK, Python SDK, and CLI passed smoke tests against the built HTTP server with local mail transport.

Ten reference queries on each revision checked ordered message IDs and pagination across mailbox and agent scopes. After the updated benchmarks, a full audit of 302,918 messages found zero mismatches in thread counts and last activity, inbox counts, attachment counts, or search ownership, timestamps, and content. [Audit SQL](verify-integrity.sql)

## Measurement conditions

Both revisions ran on the same shared AMD Ryzen AI Max+ 395 host with Node.js 26.11.1, PostgreSQL 18.6, a ten-connection application pool, 6 GiB of shared buffers, `fsync=on`, and `synchronous_commit=on`. Host load and commit latency varied during measurement. Small changes should be interpreted in that context.

Each run started from a separate copy of the same seeded database. The main account owned 200,000 messages across eight inboxes, including one with 100,992 messages. Twenty other accounts owned the remaining 100,000 messages. The database included unread and held mail, attachments, and threads of up to 2,000 messages. Every latency case used 120 timed samples after warm-up. Both revisions ran the same input sequence and the same number of write operations before the concurrency cases. CPU microbenchmarks report time per operation within each batch.

REST timings include request construction, the API handler, API-key authentication, SQL, response serialization and client-side JSON parsing. The harness runs in-process, uses database attachment storage and sends mail through the local log transport. Public network, SES, S3 and browser latency are outside these measurements.

The upgrade from migration 0007 to 0008 took 33–40 seconds on two copies. Before the write benchmarks, the database occupied 1.66 GiB on the baseline and 1.95 GiB after the upgrade. The migration backfills the search table, creates indexes and takes locks on mail tables. Plan the application restart and migration together when upgrading an existing instance.

## Reproduce

From the updated checkout, set the PostgreSQL client environment for a local test server and create a dedicated seed database. The environment values below match the measured setup.

```sh
export PGHOST=localhost PGPORT=54329 PGUSER=postgres
git worktree add --detach ../agmx-benchmark-baseline 4ef7453
cp scripts/bench.ts ../agmx-benchmark-baseline/scripts/bench.ts
(cd ../agmx-benchmark-baseline && bun install --frozen-lockfile)
bun install --frozen-lockfile
createdb agmx_bench_seed
(cd ../agmx-benchmark-baseline && BENCH_DATABASE_URL=postgres://localhost:54329/agmx_bench_seed ./node_modules/.bin/tsx scripts/bench.ts --seed-only)
createdb --template=agmx_bench_seed agmx_bench_before
createdb --template=agmx_bench_seed agmx_bench_after
```

Run the two revisions sequentially. The reference checks compare the ordered IDs and presence of a next page with direct SQL across ten queries. Each benchmark mutates its own copy.

```sh
(
  cd ../agmx-benchmark-baseline
  export BENCH_DATABASE_URL=postgres://localhost:54329/agmx_bench_before
  ./node_modules/.bin/tsx scripts/bench.ts --no-seed --verify-only
  ./node_modules/.bin/tsx scripts/bench.ts --no-seed --iterations 120 --label baseline --json before.json
)
export BENCH_DATABASE_URL=postgres://localhost:54329/agmx_bench_after
bun run bench --no-seed --verify-only
bun run bench --no-seed --iterations 120 --label updated --json after.json
bun run bench --compare ../agmx-benchmark-baseline/before.json after.json
psql "$BENCH_DATABASE_URL" -f benchmarks/verify-integrity.sql
```
