CREATE TABLE IF NOT EXISTS shares (
  id TEXT PRIMARY KEY,
  ip_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  chunk_count INTEGER NOT NULL,
  card_count INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS shares_by_ip_time ON shares(ip_hash, created_at);
CREATE INDEX IF NOT EXISTS shares_by_expiry ON shares(expires_at);
CREATE TABLE IF NOT EXISTS share_chunks (
  share_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  contents TEXT NOT NULL,
  PRIMARY KEY (share_id, seq)
);
