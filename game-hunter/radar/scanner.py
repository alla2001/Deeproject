"""Background scanner: discovery + adaptive tracking + breakout alerts. Run: python -m radar.scanner"""
import asyncio, json, logging, logging.handlers, os, re, signal, socket, sys, time, itertools
import yaml
from . import db as D
from .api import Roblox
from .classify import Classifier
from .tracking import snapshot, poll_interval, is_relevant, service_loop, start_background, heartbeat_loop
from .notify import Notifier
from .paths import HOME, config_file

ROOT = str(HOME)
log = logging.getLogger("scanner")


def load_cfg():
    with open(config_file(), encoding="utf-8") as f:
        return yaml.safe_load(f)


def keyword_list(cfg):
    k = cfg["keywords"]
    base = list(dict.fromkeys(k["tech"] + k["phenomena"] + k["materials"] + k["activities"]))
    combos = [f"{m} {w}".strip() for w in k["materials"] + k["phenomena"] for m in k["modifiers"] if m]
    return list(dict.fromkeys(base + combos))


def parse_id(s):
    s = str(s).strip()
    m = re.search(r"/games/(\d+)", s)
    return ("place", int(m.group(1))) if m else ("universe", int(s)) if s.isdigit() else None


class Scanner:
    def __init__(self, cfg):
        self.cfg = cfg
        self.c = D.connect(os.path.join(ROOT, cfg["database"]))
        self.cls = Classifier(cfg)
        self.notifier = Notifier(cfg, self.c)
        self.kw = keyword_list(cfg)
        self.stop = asyncio.Event()
        log.info("%d search keywords configured", len(self.kw))

    # ---------- persistence ----------
    def record(self, uid, source, detail, hint=None):
        """Register a discovered universe. Returns True if new."""
        new = self.c.execute("SELECT 1 FROM games WHERE universe_id=?", (uid,)).fetchone() is None
        if new:
            h = hint or {}
            self.c.execute("INSERT INTO games(universe_id,name,root_place_id,ccu,first_seen,next_poll,sources) VALUES(?,?,?,?,?,0,?)",
                           (uid, h.get("name"), h.get("rootPlaceId"), h.get("playerCount") or 0, time.time(), source))
        else:
            self.c.execute("UPDATE games SET sources=sources||? WHERE universe_id=? AND instr(sources,?)=0", ("," + source, uid, source))
        self.c.execute("INSERT OR IGNORE INTO discoveries VALUES(?,?,?,?)", (uid, source, detail, time.time()))
        return new

    # ---------- discovery ----------
    async def discover(self, rb):
        t0, req0, new = time.time(), rb.requests, 0
        cfg = self.cfg["discovery"]
        # 1. trending / explore charts (broad: everything there is classified, not keyword-filtered)
        for sort_id, g in await rb.explore(cfg["explore_pages"]):
            new += self.record(g["universeId"], "explore:" + sort_id, sort_id, g)
        self.c.commit()
        # 2. keyword rotation
        pos = int(D.kv_get(self.c, "kw_pos", 0)) % len(self.kw)
        batch = list(itertools.islice(itertools.cycle(self.kw), pos, pos + cfg["keywords_per_cycle"]))
        D.kv_set(self.c, "kw_pos", (pos + len(batch)) % len(self.kw))

        async def one(q):
            n, tok = 0, None
            for _ in range(cfg["search_pages"]):
                res, tok = await rb.search(q, tok)
                for g in res:
                    n += self.record(g["universeId"], "search", q, g)
                if not tok:
                    break
            return n
        new += sum(await asyncio.gather(*(one(q) for q in batch)))
        self.c.commit()
        # 3. seeds -> related via search by seed name (recommendation API returns empty; see README)
        for s in cfg.get("seed_games") or []:
            p = parse_id(s)
            if not p:
                continue
            uid = p[1] if p[0] == "universe" else await rb.place_to_universe(p[1])
            if uid:
                self.record(uid, "seed", str(s))
        seeds = self.c.execute("SELECT name FROM games WHERE (sources LIKE '%seed%' OR manual='relevant' OR favorite=1) AND name IS NOT NULL").fetchall()
        for r in seeds[:20]:
            words = re.sub(r"[\[\(].*?[\]\)]|[^\w\s]", " ", r["name"]).split()
            q = " ".join(words[:3])
            if q:
                res, _ = await rb.search(q)
                for g in res:
                    new += self.record(g["universeId"], "related", r["name"], g)
        # 4. developers: creators of relevant games + watched groups/users
        for gid in cfg.get("watched_groups") or []:
            self.c.execute("INSERT OR IGNORE INTO creators VALUES(?,?,?,1,0)", (gid, "Group", None))
        for uid in cfg.get("watched_users") or []:
            self.c.execute("INSERT OR IGNORE INTO creators VALUES(?,?,?,1,0)", (uid, "User", None))
        self.c.execute("""INSERT OR IGNORE INTO creators SELECT DISTINCT creator_id, creator_type, creator_name, 0, 0 FROM games
                          WHERE creator_id IS NOT NULL AND (relevance>=? OR manual='relevant') AND ccu>=5""",
                       (self.cfg["classification"]["relevant_threshold"] + 10,))
        due = self.c.execute("SELECT * FROM creators WHERE last_scan < ? ORDER BY watched DESC, last_scan LIMIT 25", (time.time() - 6 * 3600,)).fetchall()
        for cr in due:
            first = cr["last_scan"] == 0
            for g in await rb.creator_games(cr["creator_type"], cr["creator_id"]):
                if self.record(g["id"], "developer", f"{cr['creator_type']}:{cr['creator_id']}", {"name": g.get("name")}):
                    new += 1
                    if not first:
                        self.c.execute("INSERT INTO kv VALUES(?,?) ON CONFLICT(k) DO NOTHING", (f"newdev:{g['id']}", cr["name"] or ""))
            self.c.execute("UPDATE creators SET last_scan=? WHERE creator_id=? AND creator_type=?", (time.time(), cr["creator_id"], cr["creator_type"]))
        self.c.commit()
        dt = time.time() - t0
        D.stat(self.c, "discovery", json.dumps({"new": new, "secs": round(dt, 1), "requests": rb.requests - req0, "keywords": batch[:3] + ["..."], "rate_limited": rb.rate_limited}))
        self.c.commit()
        log.info("discovery: %d new games in %.0fs, %d requests", new, dt, rb.requests - req0)

    # ---------- tracking ----------
    def interval(self, g):
        return poll_interval(g, self.cfg["tracking"], self.cfg["classification"]["relevant_threshold"])

    async def track(self, rb):
        now = time.time()
        rows = self.c.execute("SELECT universe_id FROM games WHERE next_poll<=? ORDER BY next_poll LIMIT 500", (now,)).fetchall()
        if not rows:
            return 0
        ids = [r[0] for r in rows]
        det = await rb.details(ids)
        thr = self.cfg["classification"]["relevant_threshold"]
        for uid in ids:
            d = det.get(uid)
            if not d:
                self.c.execute("UPDATE games SET next_poll=? WHERE universe_id=?", (now + 86400, uid))
                continue
            g = self.c.execute("SELECT * FROM games WHERE universe_id=?", (uid,)).fetchone()
            cr = d.get("creator") or {}
            h = Classifier.meta_hash(d.get("name"), d.get("description"), d.get("genre"))
            rel, cat, reason = g["relevance"], g["category"], g["reason"]
            if h != g["meta_hash"]:
                rel, cat, reason = self.cls.classify(d.get("name"), d.get("description"), (d.get("genre") or "") + " " + (d.get("genre_l1") or ""), g["sources"] or "")
            self.c.execute("""UPDATE games SET root_place_id=?,name=?,description=?,creator_name=?,creator_id=?,creator_type=?,genre=?,created=?,updated=?,
                ccu=?,visits=?,favorites=?,up=?,down=?,thumb=COALESCE(?,thumb),relevance=?,category=?,reason=?,meta_hash=?,last_polled=?,url=? WHERE universe_id=?""",
                (d.get("rootPlaceId"), d.get("name"), d.get("description"), cr.get("name"), cr.get("id"), cr.get("type"), d.get("genre_l1") or d.get("genre"),
                 d.get("created"), d.get("updated"), d.get("playing") or 0, d.get("visits") or 0, d.get("favoritedCount") or 0,
                 d.get("up"), d.get("down"), d.get("thumb"), rel, cat, reason, h, now, f"https://www.roblox.com/games/{d.get('rootPlaceId')}", uid))
            g = self.c.execute("SELECT * FROM games WHERE universe_id=?", (uid,)).fetchone()
            if is_relevant(g, thr) or g["favorite"]:
                g = await snapshot(self.c, self.cfg, self.notifier, uid, now)
            self.c.execute("UPDATE games SET next_poll=? WHERE universe_id=?", (now + self.interval(g) * 60, uid))
        self.c.commit()
        return len(ids)

    def retention(self):
        days = self.cfg["tracking"]["retention_days"]
        cut = time.time() - days * 86400
        self.c.execute("DELETE FROM snaps WHERE ts<?", (cut,))
        self.c.execute("DELETE FROM stats WHERE ts<?", (cut,))
        self.c.commit()

    async def add_manual(self, rb):
        pending = json.loads(D.kv_get(self.c, "manual_add", "[]"))
        if not pending:
            return
        D.kv_set(self.c, "manual_add", "[]")
        for s in pending:
            p = parse_id(s)
            if p:
                uid = p[1] if p[0] == "universe" else await rb.place_to_universe(p[1])
                if uid:
                    self.record(uid, "manual", s)
                    self.c.execute("UPDATE games SET manual='relevant',next_poll=0 WHERE universe_id=?", (uid,))
        self.c.commit()

    async def run(self):
        async with Roblox(self.cfg) as rb:
            st = {"last_disc": float(D.kv_get(self.c, "last_discovery", 0)), "last_ret": 0, "task": None}

            async def step():
                await self.add_manual(rb)
                force = D.kv_get(self.c, "scan_now") == "1"
                due = time.time() - st["last_disc"] > self.cfg["discovery"]["interval_min"] * 60
                if (force or due) and (st["task"] is None or st["task"].done()):
                    D.kv_set(self.c, "scan_now", "0")
                    st["last_disc"] = time.time()
                    D.kv_set(self.c, "last_discovery", st["last_disc"])
                    st["task"] = start_background(self.discover(rb), "roblox discovery")
                n = await self.track(rb)
                if time.time() - st["last_ret"] > 86400:
                    self.retention(); st["last_ret"] = time.time()
                return n

            hb = asyncio.create_task(heartbeat_loop(self.c, self.stop, lambda: {
                "requests": rb.requests, "rate_limited": rb.rate_limited, "errors": rb.errors, "pid": os.getpid(), "interval_s": round(rb.gap, 2)}))
            await service_loop("roblox", self.stop, step)
            await hb
            if st["task"] and not st["task"].done():
                st["task"].cancel()
        self.c.close()
        log.info("scanner stopped")


def main():
    os.chdir(ROOT)
    os.makedirs("logs", exist_ok=True)
    os.makedirs("data", exist_ok=True)
    h = logging.handlers.RotatingFileHandler("logs/scanner.log", maxBytes=5_000_000, backupCount=3, encoding="utf-8")
    logging.basicConfig(level=logging.INFO, handlers=[h, logging.StreamHandler()],
                        format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    # pythonw has no console: make sure a fatal error still ends up in logs/scanner.log
    sys.excepthook = lambda t, v, tb: log.critical("scanner crashed", exc_info=(t, v, tb))
    cfg = load_cfg()
    lock = socket.socket()
    try:
        lock.bind(("127.0.0.1", cfg["lock_port"]))      # OS releases it automatically if we die
    except OSError:
        log.error("another scanner instance is already running"); sys.exit(1)
    with open("data/scanner.pid", "w") as f:
        f.write(str(os.getpid()))
    sc = Scanner(cfg)
    loop = asyncio.new_event_loop()
    for s in (signal.SIGINT, signal.SIGTERM, getattr(signal, "SIGBREAK", signal.SIGTERM)):
        try:
            signal.signal(s, lambda *a: loop.call_soon_threadsafe(sc.stop.set))
        except Exception:
            pass
    scanners = [sc]
    if (cfg.get("steam") or {}).get("enabled"):
        from .steam import SteamScanner
        scanners.append(SteamScanner(cfg, sc.stop))

    async def run_all():
        # Platforms run side by side; if one ends with an error the other keeps running until shutdown.
        for r in await asyncio.gather(*(s.run() for s in scanners), return_exceptions=True):
            if isinstance(r, BaseException):
                log.error("scanner task failed", exc_info=r)
    loop.run_until_complete(run_all())


if __name__ == "__main__":
    main()
