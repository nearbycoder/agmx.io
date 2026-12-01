-- Recompute each cached value from the underlying mail after the write benchmarks.
WITH thread_totals AS (
  SELECT thread_id, count(*) AS total, max(created_at) AS latest,
    count(*) FILTER (WHERE direction = 'inbound' AND NOT is_read AND NOT is_spam) AS unread
  FROM messages
  WHERE status NOT IN ('draft', 'scheduled', 'pending_approval', 'rejected')
  GROUP BY thread_id
), inbox_totals AS (
  SELECT inbox_id, count(*) AS total,
    count(*) FILTER (WHERE direction = 'inbound' AND NOT is_read AND NOT is_spam AND NOT is_archived) AS unread
  FROM messages GROUP BY inbox_id
), attachment_totals AS (
  SELECT message_id, count(*) AS total FROM attachments GROUP BY message_id
)
SELECT 'thread counts and last activity' AS check_name, count(*) AS mismatches
FROM threads t LEFT JOIN thread_totals s ON s.thread_id = t.id
WHERE t.message_count <> coalesce(s.total, 0) OR t.unread_count <> coalesce(s.unread, 0)
  OR (s.total > 0 AND t.last_message_at IS DISTINCT FROM s.latest)
UNION ALL
SELECT 'inbox counts', count(*)
FROM inboxes i LEFT JOIN inbox_totals s ON s.inbox_id = i.id
WHERE i.message_count <> coalesce(s.total, 0) OR i.unread_count <> coalesce(s.unread, 0)
UNION ALL
SELECT 'attachment counts', count(*)
FROM messages m LEFT JOIN attachment_totals a ON a.message_id = m.id
WHERE m.attachment_count <> coalesce(a.total, 0)
UNION ALL
SELECT 'search ownership, timestamp and content', count(*)
FROM messages m FULL JOIN message_search s ON s.message_id = m.id
WHERE m.id IS NULL OR s.message_id IS NULL OR m.user_id IS DISTINCT FROM s.user_id
  OR m.created_at IS DISTINCT FROM s.created_at
  OR s.search_text IS DISTINCT FROM lower(concat_ws(' ', m.subject, m.from_address, m.from_name, m.text,
    CASE WHEN m.safe_text IS DISTINCT FROM m.text THEN m.safe_text END, m."to"::text));
