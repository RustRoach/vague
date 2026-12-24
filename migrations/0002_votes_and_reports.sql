-- One vote for each account and upload: 1 is a heart, -1 is coal.
CREATE TABLE votes (
	n INTEGER NOT NULL,
	account TEXT NOT NULL,
	vote INTEGER NOT NULL,
	PRIMARY KEY (n, account)
) WITHOUT ROWID;

-- One report for each account and upload.
CREATE TABLE upload_reports (
	n INTEGER NOT NULL,
	account TEXT NOT NULL,
	reason TEXT NOT NULL,
	created INTEGER NOT NULL,
	PRIMARY KEY (n, account)
) WITHOUT ROWID;

-- One report for each account and uploader. Goes by the uploader's account, so a new name or a new upload changes nothing.
CREATE TABLE uploader_reports (
	uploader TEXT NOT NULL,
	account TEXT NOT NULL,
	reason TEXT NOT NULL,
	created INTEGER NOT NULL,
	PRIMARY KEY (uploader, account)
) WITHOUT ROWID;

-- Accounts that can't be reported, like the one of whoever runs the service. See the README.
CREATE TABLE exempt_accounts (
	account TEXT PRIMARY KEY
) WITHOUT ROWID;

-- How often an account voted and reported today. Older days are deleted.
CREATE TABLE action_counts (
	account TEXT NOT NULL,
	day INTEGER NOT NULL,
	kind TEXT NOT NULL,
	actions INTEGER NOT NULL,
	PRIMARY KEY (account, day, kind)
) WITHOUT ROWID;

ALTER TABLE uploads ADD COLUMN hearts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE uploads ADD COLUMN coals INTEGER NOT NULL DEFAULT 0;
-- 1 when enough accounts reported the upload, or its uploader.
ALTER TABLE uploads ADD COLUMN reported INTEGER NOT NULL DEFAULT 0;
ALTER TABLE uploads ADD COLUMN uploader_reported INTEGER NOT NULL DEFAULT 0;
-- What the lists are sorted by. Everything that was reported has standing 0 and comes last, however a list is sorted.
ALTER TABLE uploads ADD COLUMN standing INTEGER GENERATED ALWAYS AS (CASE WHEN reported + uploader_reported > 0 THEN 0 ELSE 1 END) VIRTUAL;
ALTER TABLE uploads ADD COLUMN score INTEGER GENERATED ALWAYS AS (hearts - coals) VIRTUAL;

CREATE INDEX uploads_by_newest ON uploads (standing, n);
CREATE INDEX uploads_by_score ON uploads (standing, score, n);
