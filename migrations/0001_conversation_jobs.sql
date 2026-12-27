CREATE TABLE IF NOT EXISTS conversation_jobs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'completed', 'failed', 'delivered')),
  result TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS conversation_jobs_user_status_created
  ON conversation_jobs (user_id, status, created_at);
