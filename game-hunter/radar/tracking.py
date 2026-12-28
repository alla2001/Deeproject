"""Platform-independent part of tracking: store a snapshot, compute metrics, raise alerts."""
import asyncio, logging, time
from . import db as D
from .detect import evaluate


NEW_GAME_DAYS = 365   # "new relevant game discovered" alerts only for games released within this window


def age_days(created):
    try:
        return (time.time() - time.mktime(time.strptime(created[:19], "%Y-%m-%dT%H:%M:%S"))) / 86400
    except (TypeError, ValueError):
        return None


def is_relevant(g, threshold):
    return g["manual"] == "relevant" or (g["manual"] != "irrelevant" and (g["relevance"] or 0) >= threshold)


def poll_interval(g, tcfg, threshold):
    """Minutes until the next poll: fast for growing/favourite/busy games, slow for quiet ones."""
    if g["ignored"] or not is_relevant(g, threshold):
        return tcfg["irrelevant_min"]
    if g["status"] in ("growing", "breakout") or g["favorite"] or (g["ccu"] or 0) >= 100:
        return tcfg["fast_min"]
    return tcfg["normal_min"] if (g["ccu"] or 0) >= 5 else tcfg["slow_min"]


async def snapshot(c, cfg, notifier, uid, now):
    """Record the game's current CCU, update growth metrics and send any alerts. Call after the games row is refreshed."""
    g = c.execute("SELECT * FROM games WHERE universe_id=?", (uid,)).fetchone()
    c.execute("INSERT INTO snaps VALUES(?,?,?,?,?)", (uid, now, g["ccu"], g["visits"], g["favorites"]))
    snaps = [dict(r) for r in c.execute("SELECT ts,ccu,visits FROM snaps WHERE universe_id=? AND ts>? ORDER BY ts", (uid, now - 30 * 86400))]
    m, events = evaluate(g, snaps, cfg)
    c.execute("UPDATE games SET g1=?,g6=?,g24=?,g72=?,session_min=?,peak_ccu=?,opportunity=?,status=? WHERE universe_id=?",
              (m["g1"], m["g6"], m["g24"], m["g72"], m["session_min"], m["peak_ccu"], m["opportunity"], m["status"], uid))
    g = c.execute("SELECT * FROM games WHERE universe_id=?", (uid,)).fetchone()
    if len(snaps) == 1 and g["ccu"] >= cfg["alerts"]["thresholds"]["early"] and (age_days(g["created"]) or 0) <= NEW_GAME_DAYS:
        events.append(("new_relevant", f"new relevant game discovered with {g['ccu']} CCU"))
    nd = D.kv_get(c, f"newdev:{uid}")
    if nd is not None:
        events.append(("developer_release", f"tracked developer {nd} published a relevant game"))
        c.execute("DELETE FROM kv WHERE k=?", (f"newdev:{uid}",))
    if not g["ignored"]:
        for kind, msg in events:
            await notifier.alert(g, kind, msg)
    return g


async def heartbeat_loop(c, stop, stats):
    """Write the scanner heartbeat every 30 s on its own, so a long wait on a paused HTTP lane is not mistaken for a dead scanner."""
    import json
    while not stop.is_set():
        D.kv_set(c, "heartbeat", json.dumps({"ts": time.time(), **stats()}))
        try:
            await asyncio.wait_for(stop.wait(), timeout=30)
        except asyncio.TimeoutError:
            pass


async def service_loop(name, stop, step):
    """Call step() until stop is set. Idle 15 s when it reports no work; on an unexpected error log it and retry after 60 s."""
    log = logging.getLogger(name)
    while not stop.is_set():
        try:
            wait = 0 if await step() else 15
        except Exception:
            log.exception("%s loop error, retrying in 60s", name)
            wait = 60
        if wait:
            try:
                await asyncio.wait_for(stop.wait(), timeout=wait)
            except asyncio.TimeoutError:
                pass


def start_background(coro, name):
    """Run a discovery cycle as a task and make sure its failure is logged rather than silently dropped."""
    task = asyncio.create_task(coro)

    def done(t):
        if not t.cancelled() and t.exception():
            logging.getLogger(name).error("%s failed", name, exc_info=t.exception())
    task.add_done_callback(done)
    return task
