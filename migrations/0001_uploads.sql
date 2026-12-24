-- Values the service makes or fetches itself: the key for its challenges and Mojang's public keys.
CREATE TABLE settings (
	name TEXT PRIMARY KEY,
	value TEXT NOT NULL
) WITHOUT ROWID;

-- Challenges that were used to sign in, so that none works twice.
CREATE TABLE used_challenges (
	id TEXT PRIMARY KEY,
	expires INTEGER NOT NULL
) WITHOUT ROWID;

-- Who is signed in. Holds a hash of the token, never the token.
CREATE TABLE sessions (
	token_hash TEXT PRIMARY KEY,
	account TEXT NOT NULL,
	expires INTEGER NOT NULL
) WITHOUT ROWID;

-- How often an account uploaded today. Older days are deleted.
CREATE TABLE upload_counts (
	account TEXT NOT NULL,
	day INTEGER NOT NULL,
	uploads INTEGER NOT NULL,
	PRIMARY KEY (account, day)
) WITHOUT ROWID;

CREATE TABLE uploads (
	-- The order in the list, newest last. Never used twice.
	n INTEGER PRIMARY KEY AUTOINCREMENT,
	id TEXT NOT NULL UNIQUE,
	account TEXT NOT NULL,
	username TEXT NOT NULL,
	name TEXT NOT NULL,
	description TEXT NOT NULL,
	-- JSON: [{"id": "create", "name": "Create"}]
	mods TEXT NOT NULL,
	minecraft TEXT NOT NULL,
	kubejs TEXT NOT NULL,
	mod_version TEXT NOT NULL,
	templates INTEGER NOT NULL,
	created INTEGER NOT NULL,
	-- Name and description in lower case, and the mods in lower case.
	search TEXT NOT NULL,
	search_mods TEXT NOT NULL
);

CREATE INDEX uploads_by_account ON uploads (account, n);

-- The templates themselves, apart from the list so that browsing doesn't read them. JSON: ["KJST1...."]
CREATE TABLE contents (
	n INTEGER PRIMARY KEY REFERENCES uploads (n) ON DELETE CASCADE,
	codes TEXT NOT NULL
);
