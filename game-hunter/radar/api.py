"""HTTP lane + Roblox public API client (verified endpoints, no auth)."""
import asyncio, random, logging, uuid
import aiohttp

log = logging.getLogger("api")


class HttpClient:
    """Shared async GET for one host "lane": bounded concurrency, a politeness gap after every request, timeouts,
    exponential backoff on 5xx/network errors, and a lane-wide pause when the server throttles us.

    A throttle response (429, or any status listed in `throttle_statuses`, e.g. 403 for the Steam store, which
    blocks the IP for a few minutes instead of sending 429) pauses *every* request on the lane, not just the one
    that was refused, so we stop immediately instead of retrying into the block."""

    def __init__(self, h, user_agent="SimulationRadar/1.0"):
        self.ua = user_agent
        self.sem = asyncio.Semaphore(h["concurrency"])
        self.timeout = aiohttp.ClientTimeout(total=h["timeout_s"])
        self.retries = h["max_retries"]
        self.min_gap = self.gap = h["min_interval_s"]
        self.max_gap = h.get("max_interval_s", max(self.min_gap * 4, 2.0))
        self.ok_streak = 0
        self.throttle = set(h.get("throttle_statuses") or [429])
        self.throttle_base = h.get("throttle_backoff_s", 5.0)
        self.pause_until = 0.0
        self.throttle_level = 0
        self.requests = 0
        self.rate_limited = 0
        self.errors = 0
        self.s = None

    async def __aenter__(self):
        self.s = aiohttp.ClientSession(timeout=self.timeout, headers={"User-Agent": self.ua})
        return self

    async def __aexit__(self, *a):
        await self.s.close()

    async def _respect_pause(self):
        loop = asyncio.get_running_loop()
        while (left := self.pause_until - loop.time()) > 0:
            await asyncio.sleep(left)

    def _pause(self, seconds, url, status):
        loop = asyncio.get_running_loop()
        until = loop.time() + seconds
        if until > self.pause_until:
            self.pause_until = until
            log.warning("HTTP %s from %s: pausing this lane for %.0fs, then 1 request per %.1fs", status, url.split("/")[2], seconds, self.gap)

    async def get(self, url, params=None, text=False):
        delay = 2.0
        for attempt in range(self.retries):
            await self._respect_pause()
            async with self.sem:
                await self._respect_pause()
                self.requests += 1
                try:
                    async with self.s.get(url, params=params) as r:
                        if r.status == 200:
                            data = await (r.text() if text else r.json(content_type=None))
                            self.throttle_level = 0
                            self.ok_streak += 1
                            if self.ok_streak >= 50 and self.gap > self.min_gap:   # creep back towards the configured rate
                                self.gap = max(self.min_gap, self.gap * 0.9)
                                self.ok_streak = 0
                            await asyncio.sleep(self.gap)
                            return data
                        if r.status in self.throttle:
                            self.rate_limited += 1
                            ra = r.headers.get("Retry-After")
                            wait = float(ra) if ra and ra.isdigit() else min(self.throttle_base * 2 ** self.throttle_level, 900)
                            self.throttle_level += 1
                            self.ok_streak = 0
                            self.gap = min(self.max_gap, self.gap * 1.5)          # the server's real limit is lower: slow down
                            self._pause(wait, url, r.status)
                            continue
                        if r.status >= 500:
                            wait = delay
                        else:
                            log.debug("HTTP %s %s", r.status, url)
                            return None
                except (aiohttp.ClientError, asyncio.TimeoutError) as e:
                    self.errors += 1
                    wait = delay
                    log.debug("net error %s %s", e, url)
            await asyncio.sleep(wait + random.random())
            delay = min(delay * 2, 120)
        log.warning("giving up %s", url)
        return None


class Roblox(HttpClient):
    def __init__(self, cfg):
        super().__init__(cfg["http"])
        self.session_id = str(uuid.uuid4())

    # --- discovery ---
    async def search(self, query, token=None):
        p = {"searchQuery": query, "pageType": "all", "sessionId": self.session_id}
        if token:
            p["pageToken"] = token
        d = await self.get("https://apis.roblox.com/search-api/omni-search", p)
        if not d:
            return [], None
        out = []
        for grp in d.get("searchResults") or []:
            if grp.get("contentGroupType") != "Game":
                continue
            out += [c for c in grp.get("contents") or [] if c.get("universeId")]
        return out, d.get("nextPageToken")

    async def explore(self, pages):
        """Explore charts: top-trending, up-and-coming, etc. Returns [(sortId, game)]."""
        out, token = [], None
        for _ in range(pages):
            p = {"sessionId": self.session_id}
            if token:
                p["sortsPageToken"] = token
            d = await self.get("https://apis.roblox.com/explore-api/v1/get-sorts", p)
            if not d:
                break
            for s in d.get("sorts") or []:
                for g in s.get("games") or []:
                    out.append((s.get("sortId"), g))
            token = d.get("nextSortsPageToken")
            if not token:
                break
        return out

    async def creator_games(self, ctype, cid, unlimited=False):
        base = "groups" if ctype == "Group" else "users"
        out, cursor = [], None
        seen = set()
        while cursor not in seen and (unlimited or len(seen)<3):
            seen.add(cursor)
            p = {"limit": 50, "sortOrder": "Desc"}
            if cursor:
                p["cursor"] = cursor
            d = await self.get(f"https://games.roblox.com/v2/{base}/{cid}/games", p)
            if not d:
                break
            out += d.get("data") or []
            cursor = d.get("nextPageCursor")
            if not cursor:
                break
        return out

    async def place_to_universe(self, place_id):
        d = await self.get(f"https://apis.roblox.com/universes/v1/places/{place_id}/universe")
        return d and d.get("universeId")

    # --- batched metadata (50 ids/request) ---
    async def details(self, ids):
        res = {}
        for i in range(0, len(ids), 50):
            chunk = ids[i:i + 50]
            q = ",".join(map(str, chunk))
            d, v, t = await asyncio.gather(
                self.get("https://games.roblox.com/v1/games", {"universeIds": q}),
                self.get("https://games.roblox.com/v1/games/votes", {"universeIds": q}),
                self.get("https://thumbnails.roblox.com/v1/games/icons",
                         {"universeIds": q, "size": "150x150", "format": "Png"}))
            for g in (d or {}).get("data") or []:
                res[g["id"]] = g
            for x in (v or {}).get("data") or []:
                if x["id"] in res:
                    res[x["id"]]["up"], res[x["id"]]["down"] = x["upVotes"], x["downVotes"]
            for x in (t or {}).get("data") or []:
                if x["targetId"] in res:
                    res[x["targetId"]]["thumb"] = x.get("imageUrl")
        return res
