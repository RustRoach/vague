-- Reports of something that doesn't work. Apart from the others, because an account can send both.
CREATE TABLE broken_reports (
	n INTEGER NOT NULL,
	account TEXT NOT NULL,
	created INTEGER NOT NULL,
	PRIMARY KEY (n, account)
) WITHOUT ROWID;

-- What an uploader is called in lists, so that a player can hide everything from them. Random, so it says nothing about the account.
CREATE TABLE uploader_ids (
	account TEXT PRIMARY KEY,
	id TEXT NOT NULL UNIQUE
) WITHOUT ROWID;

INSERT INTO uploader_ids (account, id) SELECT account, lower(hex(randomblob(9))) FROM (SELECT DISTINCT account FROM uploads);

-- 1 when enough accounts said that it doesn't work.
ALTER TABLE uploads ADD COLUMN broken INTEGER NOT NULL DEFAULT 0;
-- Where it stands in every list: 2 for most, 1 for what doesn't work, 0 for what was reported.
ALTER TABLE uploads ADD COLUMN place INTEGER GENERATED ALWAYS AS (CASE WHEN reported + uploader_reported > 0 THEN 0 WHEN broken > 0 THEN 1 ELSE 2 END) VIRTUAL;

CREATE INDEX uploads_newest ON uploads (place, n);
CREATE INDEX uploads_best ON uploads (place, score, n);

-- What "place" takes over from.
DROP INDEX uploads_by_newest;
DROP INDEX uploads_by_score;
ALTER TABLE uploads DROP COLUMN standing;
