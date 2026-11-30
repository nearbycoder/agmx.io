CREATE EXTENSION IF NOT EXISTS pg_trgm;
--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN IF NOT EXISTS "search_text" text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN IF NOT EXISTS "attachment_count" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "inboxes" ADD COLUMN IF NOT EXISTS "message_count" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "inboxes" ADD COLUMN IF NOT EXISTS "unread_count" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION agmx_messages_search_text() RETURNS trigger AS $$
BEGIN
  NEW.search_text := concat_ws(
    ' ',
    NEW.subject,
    NEW.from_address,
    NEW.from_name,
    NEW.text,
    CASE WHEN NEW.safe_text IS DISTINCT FROM NEW.text THEN NEW.safe_text END,
    NEW."to"::text
  );
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
DROP TRIGGER IF EXISTS messages_search_text_sync ON messages;
--> statement-breakpoint
CREATE TRIGGER messages_search_text_sync
  BEFORE INSERT OR UPDATE OF subject, from_address, from_name, text, safe_text, "to" ON messages
  FOR EACH ROW EXECUTE FUNCTION agmx_messages_search_text();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION agmx_sync_inbox_counts() RETURNS trigger AS $$
DECLARE
  old_u int;
  new_u int;
BEGIN
  IF TG_OP = 'INSERT' THEN
    new_u := CASE WHEN NEW.direction = 'inbound' AND NOT NEW.is_read AND NOT NEW.is_archived AND NOT NEW.is_spam THEN 1 ELSE 0 END;
    UPDATE inboxes SET message_count = message_count + 1, unread_count = unread_count + new_u WHERE id = NEW.inbox_id;
  ELSIF TG_OP = 'DELETE' THEN
    old_u := CASE WHEN OLD.direction = 'inbound' AND NOT OLD.is_read AND NOT OLD.is_archived AND NOT OLD.is_spam THEN 1 ELSE 0 END;
    UPDATE inboxes SET message_count = GREATEST(message_count - 1, 0), unread_count = GREATEST(unread_count - old_u, 0) WHERE id = OLD.inbox_id;
  ELSIF TG_OP = 'UPDATE' THEN
    old_u := CASE WHEN OLD.direction = 'inbound' AND NOT OLD.is_read AND NOT OLD.is_archived AND NOT OLD.is_spam THEN 1 ELSE 0 END;
    new_u := CASE WHEN NEW.direction = 'inbound' AND NOT NEW.is_read AND NOT NEW.is_archived AND NOT NEW.is_spam THEN 1 ELSE 0 END;
    IF OLD.inbox_id <> NEW.inbox_id THEN
      UPDATE inboxes SET message_count = GREATEST(message_count - 1, 0), unread_count = GREATEST(unread_count - old_u, 0) WHERE id = OLD.inbox_id;
      UPDATE inboxes SET message_count = message_count + 1, unread_count = unread_count + new_u WHERE id = NEW.inbox_id;
    ELSIF old_u <> new_u THEN
      UPDATE inboxes SET unread_count = GREATEST(unread_count + (new_u - old_u), 0) WHERE id = NEW.inbox_id;
    END IF;
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
DROP TRIGGER IF EXISTS messages_inbox_counts_sync ON messages;
--> statement-breakpoint
CREATE TRIGGER messages_inbox_counts_sync
  AFTER INSERT OR DELETE OR UPDATE OF inbox_id, direction, is_read, is_archived, is_spam ON messages
  FOR EACH ROW EXECUTE FUNCTION agmx_sync_inbox_counts();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION agmx_sync_attachment_count() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    UPDATE messages SET attachment_count = attachment_count + 1 WHERE id = NEW.message_id;
  ELSIF TG_OP = 'DELETE' THEN
    UPDATE messages SET attachment_count = GREATEST(attachment_count - 1, 0) WHERE id = OLD.message_id;
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
DROP TRIGGER IF EXISTS attachments_count_sync ON attachments;
--> statement-breakpoint
CREATE TRIGGER attachments_count_sync
  AFTER INSERT OR DELETE ON attachments
  FOR EACH ROW EXECUTE FUNCTION agmx_sync_attachment_count();
--> statement-breakpoint
UPDATE messages SET
  search_text = concat_ws(' ', subject, from_address, from_name, text, CASE WHEN safe_text IS DISTINCT FROM text THEN safe_text END, "to"::text),
  attachment_count = (SELECT count(*)::int FROM attachments a WHERE a.message_id = messages.id)
WHERE search_text = '';
--> statement-breakpoint
UPDATE inboxes i SET
  message_count = COALESCE(s.total, 0),
  unread_count = COALESCE(s.unread, 0)
FROM (
  SELECT inbox_id,
    count(*)::int AS total,
    count(*) FILTER (WHERE direction = 'inbound' AND is_read = false AND is_archived = false AND is_spam = false)::int AS unread
  FROM messages GROUP BY inbox_id
) s
WHERE i.id = s.inbox_id;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "messages_search_trgm_idx" ON "messages" USING gin ("search_text" gin_trgm_ops) WITH (fastupdate = off);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "messages_user_created_id_idx" ON "messages" ("user_id", "created_at" DESC, "id" DESC);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "messages_inbox_created_id_idx" ON "messages" ("inbox_id", "created_at" DESC, "id" DESC);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "messages_inbox_rfc_in_idx" ON "messages" ("inbox_id", "rfc_message_id") WHERE direction = 'inbound' AND rfc_message_id IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "messages_inbox_from_in_idx" ON "messages" ("inbox_id", "from_address") WHERE direction = 'inbound';
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "messages_pending_idx" ON "messages" ("user_id", "created_at" ASC) WHERE status = 'pending_approval';
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "threads_user_active_idx" ON "threads" ("user_id", "last_message_at" DESC, "id" DESC) WHERE message_count > 0;
