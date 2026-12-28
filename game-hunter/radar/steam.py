"""Steam discovery + tracking. Same classifier, breakout detection, scoring and alerts as Roblox; separate database.

Verified public endpoints (no key, no login):
  store.steampowered.com/search/results/?infinite=1&json=1   search by tag / term / developer / filter (50 per page)
  store.steampowered.com/recommended/morelike/app/{id}/       "More like this" (HTML)
  store.steampowered.com/api/appdetails?appids={id}           metadata, one app per request, ~200 req / 5 min
  store.steampowered.com/tagdata/populartags/english          tag name -> id
  api.steampowered.com/ISteamUserStats/GetNumberOfCurrentPlayers/v1/?appid=   current CCU, one app per request
  api.steampowered.com/ISteamChartsService/GetMostPlayedGames/v1/             top 100 by CCU
  api.steampowered.com/ISteamChartsService/GetTopReleasesPages/v1/            monthly top releases
"""
import asyncio, copy, html, json, logging, re, time
from datetime import datetime
from . import db as D
from .api import HttpClient
from .classify import Classifier
from .notify import Notifier
from .tracking import snapshot, poll_interval, is_relevant, service_loop, start_background, heartbeat_loop

log = logging.getLogger("steam")
STORE = "https://store.steampowered.com"
API = "https://api.steampowered.com"
ROW = re.compile(r'<a href="[^"]*"\s+data-ds-appid="(\d+)" data-ds-itemkey="App_\d+"(.*?)</a>', re.S)
DATE_FORMATS = ("%d %b, %Y", "%b %d, %Y", "%d %B, %Y", "%B %d, %Y", "%b %Y", "%B %Y")


def parse_date(s):
    s = (s or "").strip()
    for f in DATE_FORMATS:
        try:
            return datetime.strptime(s, f).strftime("%Y-%m-%dT00:00:00")
        except ValueError:
            pass
    return None


def is_upcoming(date_text, iso):
    if iso:
        return iso[:10] > time.strftime("%Y-%m-%d")
    return bool((date_text or "").strip())          # "Coming soon", "Q1 2027", "To be announced"


def parse_id(s):
    s = str(s).strip()
    m = re.search(r"/app/(\d+)", s)
    return int(m.group(1)) if m else int(s) if s.isdigit() else None


def strip_html(s):
    return re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", " ", s or ""))).strip()


class Steam:
    def __init__(self, scfg):
        self.store = HttpClient(scfg["store_http"])     # all store.steampowered.com endpoints share one per-IP limit
        self.api = HttpClient(scfg["api_http"])

    async def __aenter__(self):
        await self.store.__aenter__(); await self.api.__aenter__()
        return self

    async def __aexit__(self, *a):
        await self.store.__aexit__(); await self.api.__aexit__()

    @property
    def requests(self):
        return self.store.requests + self.api.requests

    @property
    def rate_limited(self):
        return self.store.rate_limited + self.api.rate_limited

    async def search(self, page=0, **params):
        p = {"query": "", "start": page * 50, "count": 50, "infinite": 1, "json": 1, "cc": "us", "l": "english",
             "category1": 998}   # 998 = games only (no DLC, soundtracks, software)
        p.update({k: v for k, v in params.items() if v is not None})
        d = await self.store.get(f"{STORE}/search/results/", p)
        if not d or not d.get("results_html"):
            return []
        out = []
        for appid, body in ROW.findall(d["results_html"]):
            title = re.search(r'class="title">([^<]*)', body)
            rel = re.search(r'search_released[^>]*>\s*([^<]*?)\s*<', body)
            rev = re.search(r'(\d+)% of the ([\d,]+) user reviews', body)
            tags = re.search(r'data-ds-tagids="\[([\d,]*)\]"', body)
            date_text = rel.group(1) if rel else ""
            iso = parse_date(date_text)
            total = int(rev.group(2).replace(",", "")) if rev else None
            out.append({"appid": int(appid), "name": html.unescape(title.group(1)) if title else None,
                        "created": iso, "upcoming": int(is_upcoming(date_text, iso)),
                        "up": round(total * int(rev.group(1)) / 100) if rev else None,
                        "down": total - round(total * int(rev.group(1)) / 100) if rev else None,
                        "tagids": [int(t) for t in tags.group(1).split(",") if t] if tags else []})
        return out

    async def morelike(self, appid):
        t = await self.store.get(f"{STORE}/recommended/morelike/app/{appid}/", text=True)
        ids = dict.fromkeys(int(x) for x in re.findall(r'data-ds-appid="(\d+)"', t or ""))
        ids.pop(appid, None)
        return list(ids)

    async def appdetails(self, appid):
        d = await self.store.get(f"{STORE}/api/appdetails", {"appids": appid, "cc": "us", "l": "english"})
        e = (d or {}).get(str(appid)) or {}
        return e.get("data") if e.get("success") else None

    async def ccu(self, appid):
        d = await self.api.get(f"{API}/ISteamUserStats/GetNumberOfCurrentPlayers/v1/", {"appid": appid})
        r = (d or {}).get("response") or {}
        return r.get("player_count") if r.get("result") == 1 else None

    async def most_played(self):
        d = await self.api.get(f"{API}/ISteamChartsService/GetMostPlayedGames/v1/")
        return [x["appid"] for x in ((d or {}).get("response") or {}).get("ranks") or []]

    async def top_releases(self, months=2):
        d = await self.api.get(f"{API}/ISteamChartsService/GetTopReleasesPages/v1/")
        pages = sorted(((d or {}).get("response") or {}).get("pages") or [], key=lambda p: p.get("start_of_month", 0), reverse=True)
        return [x["appid"] for p in pages[:months] for x in p.get("item_ids") or []]

    async def popular_tags(self):
        d = await self.store.get(f"{STORE}/tagdata/populartags/english")
        return {x["name"]: x["tagid"] for x in d or []}


class SteamScanner:
    def __init__(self, cfg, stop):
        s = cfg["steam"]
        self.scfg = s
        # Same criteria as Roblox: shared thresholds, weights, classification; Steam-specific polling and negatives.
        self.cfg = copy.deepcopy(cfg)
        self.cfg["tracking"] = {**cfg["tracking"], **s["tracking"]}
        self.cfg["negative_terms"] = list(cfg.get("negative_terms") or []) + list(s.get("extra_negative_terms") or [])
        from .scanner import ROOT, keyword_list
        import os
        self.c = D.connect(os.path.join(ROOT, s["database"]))
        self.cls = Classifier(self.cfg)
        self.notifier = Notifier(self.cfg, self.c, "Steam")
        self.kw = keyword_list(cfg)
        self.thr = cfg["classification"]["relevant_threshold"]
        self.prefilter = self.thr - 15     # search-row score needed before we spend an appdetails request
        self.stop = stop
        self.tag_names, self.tag_ids = {}, {}

    # ---------- persistence ----------
    def record(self, appid, source, detail, hit=None):
        h = hit or {}
        tags = ", ".join(self.tag_names.get(t, "") for t in h.get("tagids") or [] if t in self.tag_names) or None
        new = self.c.execute("SELECT 1 FROM games WHERE universe_id=?", (appid,)).fetchone() is None
        if new:
            rel = cat = reason = None
            if h.get("name"):
                rel, cat, reason = self.cls.classify(h["name"], "", tags or "", source)
            self.c.execute("""INSERT INTO games(universe_id,platform,name,url,thumb,created,upcoming,up,down,tags,relevance,category,reason,
                              first_seen,next_poll,sources) VALUES(?,'steam',?,?,?,?,?,?,?,?,?,?,?,?,0,?)""",
                           (appid, h.get("name"), f"{STORE}/app/{appid}", f"https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/{appid}/capsule_sm_120.jpg",
                            h.get("created"), h.get("upcoming", 0), h.get("up"), h.get("down"), tags, rel, cat, reason, time.time(), source))
        else:
            self.c.execute("UPDATE games SET sources=sources||? WHERE universe_id=? AND instr(sources,?)=0", ("," + source, appid, source))
            if h.get("up") is not None:
                self.c.execute("UPDATE games SET up=?,down=? WHERE universe_id=?", (h["up"], h["down"], appid))
            if tags:
                self.c.execute("UPDATE games SET tags=? WHERE universe_id=? AND tags IS NULL", (tags, appid))
        self.c.execute("INSERT OR IGNORE INTO discoveries VALUES(?,?,?,?)", (appid, source, detail, time.time()))
        return new

    async def load_tags(self, st):
        cached = json.loads(D.kv_get(self.c, "tags", "{}"))
        if not cached or time.time() - float(D.kv_get(self.c, "tags_ts", 0)) > 7 * 86400:
            fresh = await st.popular_tags()
            if fresh:
                cached = fresh
                D.kv_set(self.c, "tags", json.dumps(cached)); D.kv_set(self.c, "tags_ts", time.time())
        self.tag_ids = cached
        self.tag_names = {v: k for k, v in cached.items()}

    # ---------- discovery ----------
    async def discover(self, st):
        t0, req0, new = time.time(), st.requests, 0
        dc = self.scfg["discovery"]
        await self.load_tags(st)

        async def run_search(source, detail, pages, **params):
            n = 0
            for p in range(pages):
                rows = await st.search(p, **params)
                for r in rows:
                    n += self.record(r["appid"], source, detail, r)
                if len(rows) < 50:
                    break
            self.c.commit()
            return n

        # 1. tags: newest releases, popular new releases, popular upcoming (idea mining before launch)
        jobs = []
        for name in dc["tags"]:
            tid = self.tag_ids.get(name)
            if not tid:
                log.warning("unknown Steam tag %r", name); continue
            jobs += [run_search("tag", f"{name}:popularnew", dc["tag_pages"], tags=tid, filter="popularnew"),
                     run_search("upcoming", f"{name}:popularcomingsoon", 1, tags=tid, filter="popularcomingsoon"),
                     run_search("tag", f"{name}:new", dc["tag_pages"], tags=tid, sort_by="Released_DESC")]
        new += sum(await asyncio.gather(*jobs))
        if self.stop.is_set():
            return
        # 2. broad: all popular new releases, classified regardless of tags/keywords
        new += await run_search("broad", "popularnew", 4, filter="popularnew")
        # 3. charts
        for src, ids in (("chart:mostplayed", await st.most_played()), ("chart:topreleases", await st.top_releases())):
            for a in ids:
                new += self.record(a, src, src)
        self.c.commit()
        # 4. keyword rotation (shared keyword list)
        pos = int(D.kv_get(self.c, "kw_pos", 0)) % len(self.kw)
        batch = [self.kw[(pos + i) % len(self.kw)] for i in range(dc["keywords_per_cycle"])]
        D.kv_set(self.c, "kw_pos", (pos + len(batch)) % len(self.kw))
        new += sum(await asyncio.gather(*(run_search("search", q, 1, term=q) for q in batch)))
        # 5. "More like this" recursion from seeds, favourites, manually relevant and top-opportunity games
        for s in dc.get("seed_games") or []:
            a = parse_id(s)
            if a:
                self.record(a, "seed", str(s))
                self.c.execute("UPDATE games SET manual='relevant' WHERE universe_id=? AND manual=''", (a,))
        roots = [r[0] for r in self.c.execute(
            f"""SELECT universe_id FROM games WHERE ignored=0 AND (manual='relevant' OR favorite=1 OR (manual!='irrelevant' AND relevance>=?))
                ORDER BY (manual='relevant' OR favorite=1) DESC, opportunity DESC LIMIT ?""", (self.thr + 15, dc["morelike_per_cycle"]))]
        seen, frontier = set(), roots
        for depth in range(dc["morelike_depth"]):
            nxt = []
            for a in frontier:
                if a in seen:
                    continue
                seen.add(a)
                for b in await st.morelike(a):
                    new += self.record(b, "morelike", str(a))
                    nxt.append(b)
            self.c.commit()
            frontier = nxt
        # 6. developers: watched + developers of relevant games; detect new releases
        for name in dc.get("watched_developers") or []:
            self.c.execute("INSERT OR IGNORE INTO creators VALUES(?,?,?,1,0)", (name, "SteamDev", name))
        self.c.execute("""INSERT OR IGNORE INTO creators SELECT DISTINCT creator_name,'SteamDev',creator_name,0,0 FROM games
                          WHERE creator_name IS NOT NULL AND (relevance>=? OR manual='relevant') AND ccu>=5""", (self.thr + 10,))
        due = self.c.execute("SELECT * FROM creators WHERE last_scan<? ORDER BY watched DESC, last_scan LIMIT 15", (time.time() - 24 * 3600,)).fetchall()
        for cr in due:
            first = cr["last_scan"] == 0
            for r in await st.search(0, developer=cr["name"], sort_by="Released_DESC"):
                if self.record(r["appid"], "developer", cr["name"], r):
                    new += 1
                    if not first:
                        self.c.execute("INSERT INTO kv VALUES(?,?) ON CONFLICT(k) DO NOTHING", (f"newdev:{r['appid']}", cr["name"]))
            self.c.execute("UPDATE creators SET last_scan=? WHERE creator_id=? AND creator_type='SteamDev'", (time.time(), cr["creator_id"]))
        self.c.commit()
        dt = time.time() - t0
        D.stat(self.c, "discovery", json.dumps({"new": new, "secs": round(dt, 1), "requests": st.requests - req0, "keywords": batch[:3] + ["..."], "rate_limited": st.rate_limited}))
        self.c.commit()
        log.info("steam discovery: %d new apps in %.0fs, %d requests", new, dt, st.requests - req0)

    # ---------- metadata ----------
    async def refresh_metadata(self, st, limit=25):
        now = time.time()
        stale = now - self.scfg["tracking"]["metadata_refresh_days"] * 86400
        rows = self.c.execute("""SELECT universe_id FROM games WHERE ignored=0 AND (
                name IS NULL
                OR (last_meta=0 AND (relevance>=? OR manual='relevant' OR favorite=1))
                OR (last_meta<? AND (relevance>=? OR manual='relevant' OR favorite=1))
                OR (upcoming=1 AND last_meta<? AND relevance>=?))
              ORDER BY (manual='relevant' OR favorite=1) DESC, name IS NULL, relevance DESC LIMIT ?""",
                              (self.prefilter, stale, self.thr, now - 86400, self.thr, limit)).fetchall()
        for (appid,) in rows:
            d = await st.appdetails(appid)
            if self.stop.is_set():
                break
            if not d:
                self.c.execute("UPDATE games SET last_meta=?, name=COALESCE(name,'(unavailable)'), relevance=COALESCE(relevance,0) WHERE universe_id=?", (now, appid))
                continue
            if d.get("type") != "game":   # DLC, demos, soundtracks reached via charts / "more like this"
                self.c.execute("UPDATE games SET name=?, relevance=0, category=?, reason=?, last_meta=?, next_poll=? WHERE universe_id=?",
                               (d.get("name"), "Not a game", f"Steam type: {d.get('type')}", now, now + 365 * 86400, appid))
                continue
            g = self.c.execute("SELECT * FROM games WHERE universe_id=?", (appid,)).fetchone()
            genres = ", ".join(x["description"] for x in d.get("genres") or [])
            desc = f"{d.get('short_description') or ''} {strip_html(d.get('about_the_game'))[:1500]}"
            classify_genre = f"{g['tags'] or ''} {genres}"
            h = Classifier.meta_hash(d.get("name"), desc, classify_genre)
            rel, cat, reason = g["relevance"], g["category"], g["reason"]
            if h != g["meta_hash"]:
                rel, cat, reason = self.cls.classify(d.get("name"), desc, classify_genre, g["sources"] or "")
            rd = d.get("release_date") or {}
            iso = parse_date(rd.get("date"))
            devs = d.get("developers") or []
            self.c.execute("""UPDATE games SET name=?,description=?,creator_name=?,creator_type='SteamDev',genre=?,created=COALESCE(?,created),
                              upcoming=?,relevance=?,category=?,reason=?,meta_hash=?,last_meta=?,next_poll=0 WHERE universe_id=?""",
                           (d.get("name"), desc[:4000], devs[0] if devs else None, genres, iso, int(bool(rd.get("coming_soon"))),
                            rel, cat, reason, h, now, appid))
        self.c.commit()
        return len(rows)

    # ---------- CCU tracking ----------
    async def track(self, st):
        now = time.time()
        rows = self.c.execute("SELECT * FROM games WHERE next_poll<=? AND name IS NOT NULL ORDER BY next_poll LIMIT 300", (now,)).fetchall()
        poll = [g for g in rows if (is_relevant(g, self.thr) or g["favorite"]) and not g["ignored"] and not g["upcoming"] and g["last_meta"]]
        polled = {g["universe_id"] for g in poll}
        skip = [g for g in rows if g["universe_id"] not in polled]
        for g in skip:   # irrelevant / upcoming / not yet described: no CCU history, revisit later
            mins = 1440 if g["upcoming"] or not g["last_meta"] else self.cfg["tracking"]["irrelevant_min"]
            self.c.execute("UPDATE games SET next_poll=? WHERE universe_id=?", (now + mins * 60, g["universe_id"]))
        counts = await asyncio.gather(*(st.ccu(g["universe_id"]) for g in poll))
        for g, n in zip(poll, counts):
            if n is None:
                self.c.execute("UPDATE games SET next_poll=? WHERE universe_id=?", (now + 3600, g["universe_id"]))
                continue
            self.c.execute("UPDATE games SET ccu=?, last_polled=? WHERE universe_id=?", (n, now, g["universe_id"]))
            g = await snapshot(self.c, self.cfg, self.notifier, g["universe_id"], now)
            self.c.execute("UPDATE games SET next_poll=? WHERE universe_id=?",
                           (now + poll_interval(g, self.cfg["tracking"], self.thr) * 60, g["universe_id"]))
        self.c.commit()
        return len(rows)

    async def add_manual(self):
        pending = json.loads(D.kv_get(self.c, "manual_add", "[]"))
        if not pending:
            return
        D.kv_set(self.c, "manual_add", "[]")
        for s in pending:
            a = parse_id(s)
            if a:
                self.record(a, "manual", s)
                self.c.execute("UPDATE games SET manual='relevant', next_poll=0, last_meta=0 WHERE universe_id=?", (a,))
        self.c.commit()

    def retention(self):
        cut = time.time() - self.cfg["tracking"]["retention_days"] * 86400
        self.c.execute("DELETE FROM snaps WHERE ts<?", (cut,))
        self.c.execute("DELETE FROM stats WHERE ts<?", (cut,))
        self.c.commit()

    async def run(self):
        async with Steam(self.scfg) as st:
            state = {"last_disc": float(D.kv_get(self.c, "last_discovery", 0)), "last_ret": 0, "task": None}

            async def step():
                if time.time() - state["last_ret"] > 86400:
                    self.retention(); state["last_ret"] = time.time()
                await self.add_manual()
                force = D.kv_get(self.c, "scan_now") == "1"
                due = time.time() - state["last_disc"] > self.scfg["discovery"]["interval_min"] * 60
                if (force or due) and (state["task"] is None or state["task"].done()):
                    D.kv_set(self.c, "scan_now", "0")
                    state["last_disc"] = time.time()
                    D.kv_set(self.c, "last_discovery", state["last_disc"])
                    state["task"] = start_background(self.discover(st), "steam discovery")
                return await self.refresh_metadata(st) + await self.track(st)

            hb = asyncio.create_task(heartbeat_loop(self.c, self.stop, lambda: {
                "requests": st.requests, "rate_limited": st.rate_limited, "errors": st.store.errors + st.api.errors,
                "store_interval_s": round(st.store.gap, 2)}))
            await service_loop("steam", self.stop, step)
            await hb
            if state["task"] and not state["task"].done():
                state["task"].cancel()
        self.c.close()
        log.info("steam scanner stopped")
