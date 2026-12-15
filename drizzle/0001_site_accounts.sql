CREATE TABLE auth_accounts (
  username TEXT PRIMARY KEY,
  user_id TEXT NOT NULL UNIQUE REFERENCES users(id),
  role TEXT NOT NULL CHECK (role IN ('admin','member')),
  salt TEXT NOT NULL,
  password_hash TEXT NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX auth_single_owner ON auth_accounts(role) WHERE role='admin';
--> statement-breakpoint
CREATE TABLE auth_sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  expires_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX auth_sessions_expiration ON auth_sessions(expires_at);
--> statement-breakpoint
CREATE TABLE auth_attempts (
  bucket TEXT PRIMARY KEY,
  attempts INTEGER NOT NULL,
  until_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX auth_attempts_expiration ON auth_attempts(until_at);
--> statement-breakpoint
CREATE TABLE auth_invitations (
  token_hash TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  created_by TEXT NOT NULL REFERENCES users(id),
  expires_at INTEGER NOT NULL,
  claimed_by TEXT
);
--> statement-breakpoint
CREATE INDEX auth_invitations_expiration ON auth_invitations(expires_at);
