-- One row per scheduled day. `count` is the secret and never leaves the server until a player finishes that day.
CREATE TABLE IF NOT EXISTS jars (
  day     TEXT PRIMARY KEY,   -- YYYY-MM-DD in America/New_York
  jar_no  INTEGER NOT NULL,
  count   INTEGER NOT NULL,   -- multiple of 5, 1000..30000
  frames  INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS players (
  id      TEXT PRIMARY KEY,   -- random id kept in a cookie
  nick    TEXT,
  google_sub TEXT,            -- set when the player signs in with Google (we store no email or name)
  created INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_players_google ON players(google_sub) WHERE google_sub IS NOT NULL;
CREATE TABLE IF NOT EXISTS plays (
  day       TEXT NOT NULL,
  player_id TEXT NOT NULL,
  guesses   TEXT NOT NULL DEFAULT '[]',
  tries     INTEGER NOT NULL DEFAULT 0,
  solved    INTEGER NOT NULL DEFAULT 0,
  done      INTEGER NOT NULL DEFAULT 0,
  best_off  REAL,             -- % off on the solving guess
  solved_at INTEGER,
  PRIMARY KEY (day, player_id)
);
CREATE INDEX IF NOT EXISTS idx_board ON plays(day, solved, tries, best_off, solved_at);
