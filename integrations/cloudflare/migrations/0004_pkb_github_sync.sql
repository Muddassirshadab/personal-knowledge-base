CREATE TABLE pkb_github_commits (
  project TEXT NOT NULL, repository TEXT NOT NULL, sha TEXT NOT NULL,
  date TEXT NOT NULL, subject TEXT NOT NULL,
  PRIMARY KEY (project, repository, sha)
) WITHOUT ROWID;
CREATE INDEX pkb_github_commit_dates ON pkb_github_commits(project, date DESC, repository, sha);
CREATE TABLE pkb_github_sync_state (
  project TEXT NOT NULL, repository TEXT NOT NULL, branch TEXT NOT NULL,
  head_sha TEXT NOT NULL, scan_sha TEXT NOT NULL, next_page INTEGER NOT NULL,
  PRIMARY KEY (project, repository, branch)
) WITHOUT ROWID;
