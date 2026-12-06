-- Manual project capture inbox. Only the authenticated owner can review drafts.
CREATE TABLE pkb_capture_drafts (
  project TEXT NOT NULL,
  id TEXT NOT NULL CHECK (length(id)=24),
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 120),
  body TEXT NOT NULL CHECK (length(CAST(body AS BLOB)) BETWEEN 1 AND 16384),
  source TEXT NOT NULL CHECK (length(source)<=800),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  created_at TEXT NOT NULL,
  reviewed_at TEXT,
  PRIMARY KEY (project,id)
);

CREATE INDEX pkb_capture_pending ON pkb_capture_drafts(project,status,created_at,id);

-- The review and the resulting memory document are one SQLite statement. A
-- conflicting path rolls back the review instead of silently overwriting data.
CREATE TRIGGER pkb_capture_approved AFTER UPDATE OF status ON pkb_capture_drafts
WHEN OLD.status='pending' AND NEW.status='approved'
BEGIN
  INSERT INTO pkb_documents (project,kind,path,markdown,revision,updated_at)
  VALUES (
    NEW.project,'memory','captures/' || NEW.id || '.md',
    '# ' || NEW.title || char(10) || char(10) ||
    'Captured: ' || NEW.created_at || char(10) ||
    'Source: ' || CASE WHEN NEW.source='' THEN 'Manual capture' ELSE NEW.source END || char(10) || char(10) ||
    NEW.body,
    1,NEW.reviewed_at
  );
END;
