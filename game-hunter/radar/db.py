import sqlite3, time, os

SCHEMA = """
CREATE TABLE IF NOT EXISTS games(
  universe_id INTEGER PRIMARY KEY, root_place_id INTEGER, name TEXT, description TEXT,
  creator_name TEXT, creator_id INTEGER, creator_type TEXT, genre TEXT,
  created TEXT, updated TEXT, first_seen REAL, last_polled REAL DEFAULT 0, next_poll REAL DEFAULT 0,
  ccu INTEGER DEFAULT 0, visits INTEGER DEFAULT 0, favorites INTEGER DEFAULT 0,
  up INTEGER DEFAULT 0, down INTEGER DEFAULT 0, thumb TEXT,
  relevance REAL, category TEXT, reason TEXT, meta_hash TEXT,
  sources TEXT DEFAULT '', manual TEXT DEFAULT '',  -- manual: relevant|irrelevant
  favorite INTEGER DEFAULT 0, ignored INTEGER DEFAULT 0,
  peak_ccu INTEGER DEFAULT 0, opportunity REAL DEFAULT 0, g1 REAL, g6 REAL, g24 REAL, g72 REAL,
  session_min REAL, status TEXT DEFAULT ''
);
CREATE INDEX IF NOT EXISTS ix_games_next ON games(next_poll);
CREATE INDEX IF NOT EXISTS ix_games_opp ON games(opportunity);
CREATE TABLE IF NOT EXISTS snaps(universe_id INTEGER, ts REAL, ccu INTEGER, visits INTEGER, favorites INTEGER);
CREATE INDEX IF NOT EXISTS ix_snaps ON snaps(universe_id, ts);
CREATE TABLE IF NOT EXISTS alerts(id INTEGER PRIMARY KEY, universe_id INTEGER, kind TEXT, ts REAL, msg TEXT, sent INTEGER);
CREATE INDEX IF NOT EXISTS ix_alerts ON alerts(universe_id, kind, ts);
CREATE TABLE IF NOT EXISTS discoveries(universe_id INTEGER, source TEXT, detail TEXT, ts REAL, PRIMARY KEY(universe_id, source));
CREATE TABLE IF NOT EXISTS creators(creator_id INTEGER, creator_type TEXT, name TEXT, watched INTEGER DEFAULT 0, last_scan REAL DEFAULT 0, PRIMARY KEY(creator_id, creator_type));
CREATE TABLE IF NOT EXISTS stats(ts REAL, kind TEXT, value TEXT);
CREATE TABLE IF NOT EXISTS kv(k TEXT PRIMARY KEY, v TEXT);
"""


# Columns added after v1 (applied automatically to existing databases)
MIGRATIONS = [
    ("platform", "TEXT DEFAULT 'roblox'"),   # roblox | steam (each platform has its own DB file)
    ("url", "TEXT"),                          # store / experience link
    ("tags", "TEXT"),                         # Steam user tags
    ("upcoming", "INTEGER DEFAULT 0"),        # Steam: not released yet (no CCU available)
    ("last_meta", "REAL DEFAULT 0"),          # Steam: last appdetails refresh
]


def connect(path):
    os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
    c = sqlite3.connect(path, timeout=30, check_same_thread=False)
    c.row_factory = sqlite3.Row
    c.execute("PRAGMA journal_mode=WAL")
    c.execute("PRAGMA synchronous=NORMAL")
    c.executescript(SCHEMA)
    have = {r[1] for r in c.execute("PRAGMA table_info(games)")}
    for col, decl in MIGRATIONS:
        if col not in have:
            c.execute(f"ALTER TABLE games ADD COLUMN {col} {decl}")
    c.execute("UPDATE games SET url='https://www.roblox.com/games/'||root_place_id WHERE url IS NULL AND root_place_id IS NOT NULL AND platform='roblox'")
    c.commit()
    return c


def kv_get(c, k, d=None):
    r = c.execute("SELECT v FROM kv WHERE k=?", (k,)).fetchone()
    return r[0] if r else d


def kv_set(c, k, v):
    c.execute("INSERT OR REPLACE INTO kv VALUES(?,?)", (k, str(v)))
    c.commit()


def stat(c, kind, value):
    c.execute("INSERT INTO stats VALUES(?,?,?)", (time.time(), kind, str(value)))
