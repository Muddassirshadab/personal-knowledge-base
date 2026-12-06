-- Initial PKB Cloudflare schema. Do not run against another app's database.
CREATE TABLE pkb_documents (
  project TEXT NOT NULL CHECK (length(project) BETWEEN 1 AND 64),
  kind TEXT NOT NULL CHECK (kind IN ('note', 'memory', 'soul')),
  path TEXT NOT NULL CHECK (length(path) BETWEEN 1 AND 240),
  markdown TEXT NOT NULL CHECK (length(CAST(markdown AS BLOB)) <= 131072),
  revision INTEGER NOT NULL CHECK (revision >= 1),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (project, kind, path)
);

CREATE TABLE pkb_document_revisions (
  project TEXT NOT NULL,
  kind TEXT NOT NULL,
  path TEXT NOT NULL,
  revision INTEGER NOT NULL,
  markdown TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (project, kind, path, revision)
);

CREATE TRIGGER pkb_documents_created AFTER INSERT ON pkb_documents
BEGIN
  INSERT INTO pkb_document_revisions (project, kind, path, revision, markdown, updated_at)
  VALUES (NEW.project, NEW.kind, NEW.path, NEW.revision, NEW.markdown, NEW.updated_at);
END;

CREATE TRIGGER pkb_documents_revised AFTER UPDATE ON pkb_documents
BEGIN
  INSERT INTO pkb_document_revisions (project, kind, path, revision, markdown, updated_at)
  VALUES (NEW.project, NEW.kind, NEW.path, NEW.revision, NEW.markdown, NEW.updated_at);
END;
