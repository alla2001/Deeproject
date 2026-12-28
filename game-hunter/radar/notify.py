"""Alert history with dedup/cooldown + optional Discord webhook."""
import time, logging
import aiohttp

log = logging.getLogger("notify")


class Notifier:
    def __init__(self, cfg, conn, platform="Roblox"):
        self.cfg, self.c, self.platform = cfg, conn, platform

    async def alert(self, g, kind, msg):
        a = self.cfg["alerts"]
        if (g["relevance"] or 0) < a["min_relevance"] and g["manual"] != "relevant":
            return
        cool = time.time() - a["cooldown_hours"] * 3600
        once = kind.startswith("threshold_") or kind in ("new_relevant", "developer_release")
        q = "SELECT 1 FROM alerts WHERE universe_id=? AND kind=?" + ("" if once else " AND ts>?")
        if self.c.execute(q, (g["universe_id"], kind) + (() if once else (cool,))).fetchone():
            return
        sent = 0
        hook = a.get("discord_webhook")
        if hook:
            url = g["url"] or f"https://www.roblox.com/games/{g['root_place_id']}"
            emb = {"title": f"[{self.platform}] {g['name']} — {msg}"[:250], "url": url, "description": (g["reason"] or "")[:300],
                   "thumbnail": {"url": g["thumb"]} if g["thumb"] else None,
                   "fields": [{"name": "CCU", "value": str(g["ccu"]), "inline": True},
                              {"name": "Growth 1h/6h/24h", "value": f"{g['g1']}% / {g['g6']}% / {g['g24']}%", "inline": True},
                              {"name": "Relevance / Opp.", "value": f"{g['relevance']} / {g['opportunity']}", "inline": True},
                              {"name": "Category", "value": g["category"] or "-", "inline": True}]}
            try:
                async with aiohttp.ClientSession() as s:
                    async with s.post(hook, json={"embeds": [emb]}, timeout=aiohttp.ClientTimeout(total=15)) as r:
                        sent = int(r.status < 300)
            except Exception as e:
                log.warning("discord failed: %s", e)
        self.c.execute("INSERT INTO alerts(universe_id,kind,ts,msg,sent) VALUES(?,?,?,?,?)", (g["universe_id"], kind, time.time(), msg, sent))
        log.info("ALERT [%s] %s: %s", self.platform, g["name"], msg)
