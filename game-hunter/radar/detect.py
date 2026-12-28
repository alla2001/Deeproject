"""Growth metrics, session estimate, breakout detection and opportunity score."""
import time, math, statistics


def _at(snaps, ts):
    """CCU nearest to timestamp ts (snaps sorted by ts). Returns None if no snap within 40% window."""
    best = min(snaps, key=lambda s: abs(s["ts"] - ts))
    return best


def growth(snaps, hours, now):
    if len(snaps) < 2:
        return None
    target = now - hours * 3600
    if snaps[0]["ts"] > target + hours * 3600 * 0.5:   # not enough history
        return None
    old = _at(snaps, target)
    base = max(old["ccu"], 10)                          # floor avoids huge % from tiny baselines
    return round((snaps[-1]["ccu"] - old["ccu"]) / base * 100, 1)


def session_estimate(snaps, hours=24):
    """Integrated CCU (player-minutes) / visits gained over the same interval = avg minutes per visit."""
    if len(snaps) < 4:
        return None
    start = snaps[-1]["ts"] - hours * 3600
    win = [s for s in snaps if s["ts"] >= start]
    if len(win) < 4:
        return None
    pm = sum((b["ts"] - a["ts"]) / 60 * (a["ccu"] + b["ccu"]) / 2 for a, b in zip(win, win[1:]))
    dv = win[-1]["visits"] - win[0]["visits"]
    if dv < 50 or pm <= 0:
        return None                                    # insufficient data -> suppressed
    return round(pm / dv, 1)


def anomaly(snaps, now):
    """z-score of current CCU vs same hour-of-day history (daily cycle aware) or overall history."""
    if len(snaps) < 30:
        return None
    cur = snaps[-1]
    hour = time.gmtime(cur["ts"]).tm_hour
    hist = [s["ccu"] for s in snaps[:-6] if time.gmtime(s["ts"]).tm_hour == hour and s["ts"] < now - 20 * 3600]
    if len(hist) < 3:
        hist = [s["ccu"] for s in snaps[:-6]]
    if len(hist) < 10:
        return None
    mu, sd = statistics.mean(hist), statistics.pstdev(hist)
    return round((cur["ccu"] - mu) / max(sd, 3, mu * 0.15), 2)


def sustained(snaps, hours=3):
    """True if CCU stayed elevated: the median of the last `hours` beats the median of the previous 24h by 50%+."""
    now = snaps[-1]["ts"]
    rec = [s["ccu"] for s in snaps if s["ts"] >= now - hours * 3600]
    prev = [s["ccu"] for s in snaps if now - 27 * 3600 <= s["ts"] < now - hours * 3600]
    if len(rec) < 3 or len(prev) < 3:
        return False
    return statistics.median(rec) > max(statistics.median(prev) * 1.5, statistics.median(prev) + 10)


def evaluate(game, snaps, cfg):
    now = time.time()
    g = {h: growth(snaps, h, now) for h in (1, 6, 24, 72)}
    sess = session_estimate(snaps)
    z = anomaly(snaps, now)
    sus = sustained(snaps) if len(snaps) > 6 else False
    ccu = game["ccu"] or 0
    peak = max([s["ccu"] for s in snaps] + [game["peak_ccu"] or 0])
    accel = None
    if g[1] is not None and g[6] is not None:
        accel = g[1] - g[6] / 6
    w = cfg["opportunity_weights"]
    rel = (game["relevance"] or 0) / 100
    gr = 1 - math.exp(-max(g[24] or g[6] or 0, 0) / 100)
    ac = 1 - math.exp(-max(accel or 0, 0) / 20)
    tr = min(math.log10(ccu + 1) / 3, 1)              # 1000 CCU -> 1.0
    age_days = None
    try:
        age_days = (now - time.mktime(time.strptime(game["created"][:19], "%Y-%m-%dT%H:%M:%S"))) / 86400
    except Exception:
        pass
    fr = math.exp(-(age_days or 365) / 90)
    en = min((sess or 0) / 20, 1)
    opp = 100 * (w["relevance"] * rel + w["growth"] * gr + w["acceleration"] * ac + w["traffic"] * tr + w["freshness"] * fr + w["engagement"] * en)
    if ccu >= 1000 and (g[24] or 0) < 10:
        opp *= 0.85                                    # established and flat: less of an *early* opportunity
    # events
    t = cfg["alerts"]["thresholds"]
    events = []
    # Threshold alerts fire on an actual crossing (previous snapshot below, current at/above), never on the
    # first observation: a game that was already big when we found it did not "cross" anything.
    prev = snaps[-2]["ccu"] if len(snaps) >= 2 else None
    for name in ("established", "high_priority", "breakout", "emerging", "early"):
        if prev is not None and prev < t[name] <= ccu and (name != "breakout" or sus or (g[6] or 0) > 30):
            events.append(("threshold_" + name, f"crossed {name} threshold ({t[name]} CCU)"))
            break
    if ccu >= 15 and z is not None and z > 4 and sus:
        events.append(("abnormal_growth", f"abnormal sustained growth (z={z})"))
    elif ccu >= 20 and (g[6] or 0) >= 200 and sus:
        events.append(("rapid_growth", f"rapid sustained growth +{g[6]}% in 6h"))
    if age_days and age_days > 180 and ccu >= t["emerging"] and peak and len(snaps) > 30:
        older = [s["ccu"] for s in snaps if s["ts"] < now - 72 * 3600]
        if older and max(older) < ccu / 4:
            events.append(("revival", "older game suddenly revived"))
    status = "breakout" if ccu >= t["breakout"] and sus else ("growing" if (g[6] or 0) > 25 and ccu >= 15 else "")
    return dict(g1=g[1], g6=g[6], g24=g[24], g72=g[72], session_min=sess, peak_ccu=peak,
                opportunity=round(opp, 1), status=status, z=z), events
