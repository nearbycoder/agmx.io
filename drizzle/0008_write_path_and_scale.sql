CREATE EXTENSION IF NOT EXISTS btree_gin;
--> statement-breakpoint
-- Search text lives beside messages, lower-cased and scoped by account, so status and flag
-- updates never rewrite trigram entries and a search only weighs one account's mail.
CREATE TABLE "message_search" (
	"message_id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"created_at" timestamptz(3) NOT NULL,
	"search_text" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "message_search" ADD CONSTRAINT "message_search_message_id_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."messages"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
INSERT INTO "message_search" (message_id, user_id, created_at, search_text)
SELECT id, user_id, created_at, lower(search_text) FROM messages ORDER BY user_id, created_at, id;
--> statement-breakpoint
DROP TRIGGER messages_search_text_sync ON messages;
--> statement-breakpoint
DROP FUNCTION agmx_messages_search_text();
--> statement-breakpoint
DROP INDEX "messages_search_trgm_idx";
--> statement-breakpoint
ALTER TABLE "messages" DROP COLUMN "search_text";
--> statement-breakpoint
CREATE INDEX "message_search_trgm_idx" ON "message_search" USING gin ("user_id", "search_text" gin_trgm_ops);
--> statement-breakpoint
CREATE INDEX "message_search_user_created_idx" ON "message_search" ("user_id", "created_at" DESC, "message_id" DESC);
--> statement-breakpoint
CREATE FUNCTION agmx_sync_message_search() RETURNS trigger AS $$
DECLARE
  v text := lower(concat_ws(' ', NEW.subject, NEW.from_address, NEW.from_name, NEW.text,
    CASE WHEN NEW.safe_text IS DISTINCT FROM NEW.text THEN NEW.safe_text END, NEW."to"::text));
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO message_search (message_id, user_id, created_at, search_text) VALUES (NEW.id, NEW.user_id, NEW.created_at, v);
  ELSE
    UPDATE message_search SET user_id = NEW.user_id, created_at = NEW.created_at, search_text = v
    WHERE message_id = NEW.id AND (user_id, created_at, search_text) IS DISTINCT FROM (NEW.user_id, NEW.created_at, v);
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER messages_search_sync
  AFTER INSERT OR UPDATE OF user_id, created_at, subject, from_address, from_name, text, safe_text, "to" ON messages
  FOR EACH ROW EXECUTE FUNCTION agmx_sync_message_search();
--> statement-breakpoint
-- Thread summaries (count, unread, snippet, last activity, participants) are kept by the database.
-- A thread counts every message that has left the outbox: drafts, scheduled, held and rejected mail don't.
-- agmx_refresh_thread rebuilds one from its messages; the trigger below applies the common changes
-- (a newer message, a read or spam flag, a send finishing) in place and falls back to the rebuild.
CREATE FUNCTION agmx_merge_participants(cur jsonb, sender_address text, sender_name text, recipients jsonb) RETURNS jsonb AS $$
  SELECT coalesce(jsonb_agg(e ORDER BY pos), '[]'::jsonb) FROM (
    SELECT e, pos FROM (
      SELECT DISTINCT ON (addr) addr, e, pos FROM (
        SELECT c.e->>'address' AS addr, c.pos,
          CASE WHEN c.e->>'address' = sender_address THEN jsonb_build_object('name', sender_name, 'address', sender_address) ELSE c.e END AS e
        FROM jsonb_array_elements(cur) WITH ORDINALITY AS c(e, pos)
        UNION ALL SELECT sender_address, 100000, jsonb_build_object('name', sender_name, 'address', sender_address)
        UNION ALL SELECT r.e->>'address', 100000 + r.pos, r.e FROM jsonb_array_elements(recipients) WITH ORDINALITY AS r(e, pos)
      ) x ORDER BY addr, pos
    ) d ORDER BY pos LIMIT 20
  ) f
$$ LANGUAGE sql IMMUTABLE;
--> statement-breakpoint
CREATE FUNCTION agmx_refresh_thread(tid text) RETURNS void AS $$
  WITH rows AS (
    SELECT from_address, from_name, "to", snippet, created_at, direction, is_read, is_spam, row_number() OVER (ORDER BY created_at, id) AS rn
    FROM messages WHERE thread_id = tid AND status NOT IN ('draft', 'scheduled', 'pending_approval', 'rejected')
  ), occ AS (
    SELECT rn, 0 AS k, from_address AS addr, jsonb_build_object('name', from_name, 'address', from_address) AS e, true AS sender FROM rows
    UNION ALL
    SELECT r.rn, t.k::int, t.e->>'address', t.e, false FROM rows r CROSS JOIN LATERAL jsonb_array_elements(r."to") WITH ORDINALITY AS t(e, k)
  ), parts AS (
    -- Position is where an address first appears; a sender's latest name wins over how others addressed them.
    SELECT min(rn * 100000 + k) AS pos, coalesce((array_agg(e ORDER BY rn DESC) FILTER (WHERE sender))[1], (array_agg(e ORDER BY rn, k))[1]) AS e
    FROM occ GROUP BY addr ORDER BY 1 LIMIT 20
  ), agg AS (
    SELECT count(*)::int AS n, count(*) FILTER (WHERE direction = 'inbound' AND NOT is_read AND NOT is_spam)::int AS unread FROM rows
  )
  UPDATE threads t SET message_count = agg.n, unread_count = agg.unread,
    snippet = CASE WHEN agg.n > 0 THEN (SELECT snippet FROM rows WHERE rn = agg.n) ELSE t.snippet END,
    last_message_at = CASE WHEN agg.n > 0 THEN (SELECT created_at FROM rows WHERE rn = agg.n) ELSE t.last_message_at END,
    participants = CASE WHEN agg.n > 0 THEN (SELECT jsonb_agg(e ORDER BY pos) FROM parts) ELSE t.participants END
  FROM agg WHERE t.id = tid
$$ LANGUAGE sql;
--> statement-breakpoint
CREATE FUNCTION agmx_sync_thread() RETURNS trigger AS $$
DECLARE
  was boolean := TG_OP <> 'INSERT' AND OLD.status NOT IN ('draft', 'scheduled', 'pending_approval', 'rejected');
  now_in boolean := TG_OP <> 'DELETE' AND NEW.status NOT IN ('draft', 'scheduled', 'pending_approval', 'rejected');
  unread int := 0;
BEGIN
  IF TG_OP = 'DELETE' THEN
    -- Lock before taking the snapshot for the rebuild. Account and retention
    -- cascades may already have removed the parent thread.
    PERFORM 1 FROM threads WHERE id = OLD.thread_id FOR NO KEY UPDATE;
    IF NOT FOUND THEN RETURN NULL; END IF;
    IF NOT EXISTS (SELECT 1 FROM messages WHERE thread_id = OLD.thread_id) THEN
      -- An inserting reply holds a foreign-key lock on its thread. Wait for
      -- it and read again before a cascading deletion can remove the reply.
      PERFORM 1 FROM threads WHERE id = OLD.thread_id FOR UPDATE;
      IF NOT EXISTS (SELECT 1 FROM messages WHERE thread_id = OLD.thread_id) THEN
        DELETE FROM threads WHERE id = OLD.thread_id;
        RETURN NULL;
      END IF;
    END IF;
    IF was THEN PERFORM agmx_refresh_thread(OLD.thread_id); END IF;
    RETURN NULL;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.thread_id <> NEW.thread_id THEN
    PERFORM 1 FROM threads WHERE id IN (OLD.thread_id, NEW.thread_id) ORDER BY id FOR NO KEY UPDATE;
    IF was THEN PERFORM agmx_refresh_thread(OLD.thread_id); END IF;
    IF now_in THEN PERFORM agmx_refresh_thread(NEW.thread_id); END IF;
    RETURN NULL;
  END IF;
  IF NOT now_in THEN
    IF was THEN
      PERFORM 1 FROM threads WHERE id = NEW.thread_id FOR NO KEY UPDATE;
      PERFORM agmx_refresh_thread(NEW.thread_id);
    END IF;
    RETURN NULL;
  END IF;
  IF NEW.direction = 'inbound' AND NOT NEW.is_read AND NOT NEW.is_spam THEN unread := 1; END IF;

  IF was THEN
    IF OLD.direction = 'inbound' AND NOT OLD.is_read AND NOT OLD.is_spam THEN unread := unread - 1; END IF;
    IF OLD.direction = NEW.direction AND OLD.snippet = NEW.snippet AND OLD.from_address = NEW.from_address
       AND OLD.from_name IS NOT DISTINCT FROM NEW.from_name AND OLD."to" = NEW."to" THEN
      IF OLD.created_at = NEW.created_at THEN
        -- Only flags or status changed.
        IF unread <> 0 THEN UPDATE threads SET unread_count = greatest(unread_count + unread, 0) WHERE id = NEW.thread_id; END IF;
        RETURN NULL;
      END IF;
      -- A send finished and moved the thread's newest message later: nothing else can have changed place.
      IF NEW.created_at > OLD.created_at AND NOT EXISTS (
        SELECT 1 FROM messages m WHERE m.thread_id = NEW.thread_id AND m.created_at >= OLD.created_at AND m.id <> NEW.id
          AND m.status NOT IN ('draft', 'scheduled', 'pending_approval', 'rejected')) THEN
        UPDATE threads SET last_message_at = NEW.created_at, unread_count = greatest(unread_count + unread, 0)
        WHERE id = NEW.thread_id AND last_message_at = OLD.created_at;
        IF FOUND THEN RETURN NULL; END IF;
      END IF;
    END IF;
    PERFORM 1 FROM threads WHERE id = NEW.thread_id FOR NO KEY UPDATE;
    PERFORM agmx_refresh_thread(NEW.thread_id);
    RETURN NULL;
  END IF;

  -- A message joined the thread. When it is the newest, add it in place.
  UPDATE threads SET message_count = message_count + 1, unread_count = CASE WHEN message_count = 0 THEN 0 ELSE unread_count END + unread,
    snippet = NEW.snippet, last_message_at = NEW.created_at,
    participants = agmx_merge_participants(CASE WHEN message_count = 0 THEN '[]'::jsonb ELSE participants END, NEW.from_address, NEW.from_name, NEW."to")
  WHERE id = NEW.thread_id AND (message_count = 0 OR last_message_at < NEW.created_at);
  IF NOT FOUND THEN
    PERFORM 1 FROM threads WHERE id = NEW.thread_id FOR NO KEY UPDATE;
    PERFORM agmx_refresh_thread(NEW.thread_id);
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER messages_thread_sync
  AFTER INSERT OR DELETE OR UPDATE OF thread_id, status, direction, is_read, is_spam, created_at, snippet, from_address, from_name, "to" ON messages
  FOR EACH ROW EXECUTE FUNCTION agmx_sync_thread();
--> statement-breakpoint
-- The previous application kept thread counters in separate queries. Repair
-- any that drifted before applying incremental updates to those balances.
WITH totals AS (
  SELECT thread_id, count(*)::int AS n,
    count(*) FILTER (WHERE direction = 'inbound' AND NOT is_read AND NOT is_spam)::int AS unread,
    max(created_at) AS latest
  FROM messages WHERE status NOT IN ('draft', 'scheduled', 'pending_approval', 'rejected')
  GROUP BY thread_id
)
SELECT count(agmx_refresh_thread(t.id))
FROM threads t LEFT JOIN totals s ON s.thread_id = t.id
WHERE t.message_count <> coalesce(s.n, 0) OR t.unread_count <> coalesce(s.unread, 0)
   OR (s.n > 0 AND t.last_message_at IS DISTINCT FROM s.latest);
--> statement-breakpoint
-- A receive can be retried on another worker, or reach several inboxes of
-- the same account. Recheck the mutable admission criteria inside the batch
-- that writes the message and increments usage. A rejected batch rolls back
-- all of its statements, including its new thread and queued webhooks.
CREATE FUNCTION agmx_finish_inbound(new_id text, owner_id text, box_id text, rfc_id text, monthly_limit integer, today date, arrived_at timestamptz)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  existing text;
  cap integer;
  inbound integer;
  previous_days bigint := 0;
BEGIN
  -- The message insert's inbox-count trigger already holds the inbox row
  -- lock. This later statement sees any delivery it waited for as well.
  IF rfc_id IS NOT NULL THEN
    SELECT id INTO existing FROM messages
    WHERE inbox_id = box_id AND direction = 'inbound' AND rfc_message_id = rfc_id AND id <> new_id LIMIT 1;
    IF FOUND THEN RAISE EXCEPTION 'Already received' USING ERRCODE = 'AG001', DETAIL = existing; END IF;
  END IF;
  SELECT i.max_messages INTO cap FROM inboxes i JOIN agents a ON a.id = i.agent_id
  WHERE i.id = box_id AND i.status = 'active' AND a.status = 'active' AND (i.expires_at IS NULL OR i.expires_at > now());
  IF NOT FOUND THEN RAISE EXCEPTION 'Inbox unavailable' USING ERRCODE = 'AG002'; END IF;
  IF cap IS NOT NULL THEN
    SELECT count(*) INTO inbound FROM messages WHERE inbox_id = box_id AND direction = 'inbound';
    IF inbound > cap THEN RAISE EXCEPTION 'Inbox full' USING ERRCODE = 'AG002'; END IF;
  END IF;
  IF monthly_limit IS NOT NULL THEN
    SELECT coalesce(sum(received), 0) INTO previous_days FROM usage_daily
    WHERE user_id = owner_id AND day >= date_trunc('month', today)::date AND day < today;
  END IF;
  INSERT INTO usage_daily (user_id, day, received)
    SELECT owner_id, today, 1 WHERE monthly_limit IS NULL OR previous_days < monthly_limit
  ON CONFLICT (user_id, day) DO UPDATE SET received = usage_daily.received + 1
    WHERE monthly_limit IS NULL OR previous_days + usage_daily.received < monthly_limit;
  IF NOT FOUND THEN RAISE EXCEPTION 'Receive quota reached' USING ERRCODE = 'AG003'; END IF;
  UPDATE inboxes SET last_message_at = greatest(last_message_at, arrived_at),
    status = CASE WHEN inbound >= cap THEN 'closed' ELSE status END WHERE id = box_id;
END;
$$;
--> statement-breakpoint
-- Indexes. Each message insert used to maintain thirteen b-trees and the trigram index; the ones
-- below are either needed for every message or only hold the few rows they are for.
DROP INDEX "messages_user_created_idx";
--> statement-breakpoint
DROP INDEX "messages_inbox_created_idx";
--> statement-breakpoint
DROP INDEX "messages_rfc_idx";
--> statement-breakpoint
DROP INDEX "messages_inbox_rfc_in_idx";
--> statement-breakpoint
DROP INDEX "messages_alt_idx";
--> statement-breakpoint
DROP INDEX "messages_provider_idx";
--> statement-breakpoint
DROP INDEX "messages_idempotency_idx";
--> statement-breakpoint
DROP INDEX "messages_status_send_at_idx";
--> statement-breakpoint
DROP INDEX "messages_pending_idx";
--> statement-breakpoint
DROP INDEX "webhook_deliveries_due_idx";
--> statement-breakpoint
CREATE INDEX "messages_inbox_rfc_idx" ON "messages" USING btree ("inbox_id","rfc_message_id") WHERE "messages"."rfc_message_id" is not null;
--> statement-breakpoint
CREATE INDEX "messages_inbox_alt_idx" ON "messages" USING btree ("inbox_id","alt_message_id") WHERE "messages"."alt_message_id" is not null;
--> statement-breakpoint
CREATE INDEX "messages_provider_idx" ON "messages" USING btree ("provider_message_id") WHERE "messages"."provider_message_id" is not null;
--> statement-breakpoint
CREATE UNIQUE INDEX "messages_idempotency_idx" ON "messages" USING btree ("user_id","idempotency_key") WHERE "messages"."idempotency_key" is not null;
--> statement-breakpoint
CREATE INDEX "messages_scheduled_idx" ON "messages" USING btree ("send_at") WHERE "messages"."status" = 'scheduled';
--> statement-breakpoint
CREATE INDEX "messages_sending_idx" ON "messages" USING btree ("id") WHERE "messages"."status" = 'sending';
--> statement-breakpoint
CREATE INDEX "messages_user_unsent_idx" ON "messages" USING btree ("user_id","created_at" DESC,"id" DESC) WHERE "messages"."status" in ('draft', 'scheduled', 'pending_approval', 'rejected');
--> statement-breakpoint
CREATE INDEX "messages_user_unread_idx" ON "messages" USING btree ("user_id","created_at" DESC,"id" DESC) WHERE not "messages"."is_read";
--> statement-breakpoint
CREATE INDEX "messages_inbox_unread_idx" ON "messages" USING btree ("inbox_id","created_at" DESC,"id" DESC) WHERE not "messages"."is_read";
--> statement-breakpoint
CREATE INDEX "messages_user_starred_idx" ON "messages" USING btree ("user_id","created_at" DESC,"id" DESC) WHERE "messages"."is_starred";
--> statement-breakpoint
CREATE INDEX "messages_user_archived_idx" ON "messages" USING btree ("user_id","created_at" DESC,"id" DESC) WHERE "messages"."is_archived";
--> statement-breakpoint
CREATE INDEX "messages_user_spam_idx" ON "messages" USING btree ("user_id","created_at" DESC,"id" DESC) WHERE "messages"."is_spam";
--> statement-breakpoint
CREATE INDEX "messages_recipients_idx" ON "messages" USING gin ("inbox_id",("to" || "cc" || "bcc") jsonb_path_ops) WHERE "messages"."direction" = 'outbound';
--> statement-breakpoint
CREATE INDEX "webhook_deliveries_due_idx" ON "webhook_deliveries" USING btree ("next_attempt_at") WHERE "webhook_deliveries"."status" = 'pending';
--> statement-breakpoint
CREATE INDEX "messages_reputation_idx" ON "messages" ("inbox_id", "status", "created_at")
  WHERE "direction" = 'outbound' AND "provider_message_id" IS NOT NULL;
