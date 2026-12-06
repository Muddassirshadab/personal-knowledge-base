CREATE TABLE pkb_owner (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  salt TEXT NOT NULL,
  verifier TEXT NOT NULL
);

CREATE TABLE pkb_sessions (
  token_hash TEXT PRIMARY KEY,
  expires_at INTEGER NOT NULL
);
CREATE INDEX pkb_sessions_expiry ON pkb_sessions(expires_at);

CREATE TABLE pkb_signin_limit (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  started_at INTEGER NOT NULL,
  hits INTEGER NOT NULL
);
