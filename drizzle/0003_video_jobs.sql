CREATE TABLE video_jobs (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  model_id TEXT NOT NULL REFERENCES models(id) ON DELETE CASCADE,
  config_hash TEXT NOT NULL,
  output_field TEXT NOT NULL,
  remote_id TEXT,
  result_url TEXT,
  callback_hash TEXT,
  next_poll_at INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER NOT NULL
);
