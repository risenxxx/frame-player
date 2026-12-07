-- The index of what the player sent (feedback/index.ts). The bodies are in R2,
-- under `reports/<id>.json`; nothing here is text a viewer wrote.
CREATE TABLE reports (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  version TEXT NOT NULL,
  os TEXT NOT NULL,
  received TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'new',
  message_bytes INTEGER NOT NULL,
  report_bytes INTEGER NOT NULL,
  has_email INTEGER NOT NULL
);
CREATE INDEX reports_received ON reports (received);

-- An address to answer, kept apart from the report and deleted with it.
CREATE TABLE emails (
  id TEXT PRIMARY KEY REFERENCES reports (id) ON DELETE CASCADE,
  email TEXT NOT NULL
);

-- The day's rate limit: one random salt per UTC day, and per salted hash of an
-- address how many it sent that day. Yesterday's rows go when today's salt is made.
CREATE TABLE salts (
  day TEXT PRIMARY KEY,
  salt TEXT NOT NULL
);
CREATE TABLE seen (
  day TEXT NOT NULL,
  hash TEXT NOT NULL,
  n INTEGER NOT NULL,
  PRIMARY KEY (day, hash)
);
