"""Lightweight local dashboard (stdlib only). Run: python -m radar.dashboard"""
import json, os, time, threading, http.server, urllib.parse
from . import db as D
from .portfolio import Portfolio
from . import browser_sessions
from .auto_sessions import Schedule
from .scanner import load_cfg, ROOT
from .paths import CODE

cfg = load_cfg()
portfolio = Portfolio(cfg)
schedule = Schedule(portfolio,cfg['dashboard_port'])
# One database per platform; every request names its platform with p=roblox|steam.
DBS = {"roblox": D.connect(os.path.join(ROOT, cfg["database"]))}
if (cfg.get("steam") or {}).get("enabled"):
    DBS["steam"] = D.connect(os.path.join(ROOT, cfg["steam"]["database"]))
LOCK = threading.Lock()   # sqlite connections are shared by the server threads
THR = cfg["classification"]["relevant_threshold"]
REL = f"(manual='relevant' OR (manual!='irrelevant' AND relevance>={THR}))"
VIEWS = {
    "emerging": f"{REL} AND ignored=0 AND ccu>=10 ORDER BY opportunity DESC",
    "new": f"{REL} AND ignored=0 ORDER BY first_seen DESC",
    "fastest": f"{REL} AND ignored=0 AND ccu>=15 AND g6 IS NOT NULL ORDER BY g6 DESC",
    "all": f"1=1 ORDER BY relevance DESC",
    "favorites": "favorite=1 ORDER BY opportunity DESC",
    "ignored": "(ignored=1 OR manual='irrelevant') ORDER BY name",
    "upcoming": f"{REL} AND ignored=0 AND upcoming=1 ORDER BY (COALESCE(up,0)+COALESCE(down,0)) DESC, relevance DESC",
}
COLS = "universe_id,root_place_id,name,thumb,ccu,g1,g6,g24,created,first_seen,session_min,relevance,opportunity,category,reason,creator_name,favorite,ignored,manual,status,peak_ccu,visits,sources,url,upcoming,up,down,tags"


def api(path, q):
    C = DBS.get(q.get("p"), DBS["roblox"])
    if path == "/api/platforms":
        return list(DBS)
    if path == "/api/games":
        v = q.get("view", "emerging")
        where = VIEWS.get(v, VIEWS["emerging"])
        filt, args = [], []
        for k, col, op in (("minccu", "ccu", ">="), ("maxccu", "ccu", "<="), ("minrel", "relevance", ">="), ("minopp", "opportunity", ">="), ("ming", "g24", ">=")):
            if q.get(k):
                filt.append(f"{col}{op}?"); args.append(float(q[k]))
        if q.get("maxage"):
            filt.append("julianday('now')-julianday(substr(created,1,19))<=?"); args.append(float(q["maxage"]))
        if q.get("cat"):
            filt.append("category=?"); args.append(q["cat"])
        if q.get("status") == "growing+":
            filt.append("status IN ('growing','breakout')")
        elif q.get("status"):
            filt.append("status=?"); args.append(q["status"])
        if q.get("text"):
            filt.append("(name LIKE ? OR description LIKE ?)"); args += [f"%{q['text']}%"] * 2
        if filt:
            w, _, order = where.partition(" ORDER BY ")
            where = f"{w} AND {' AND '.join(filt)} ORDER BY {order}"
        if q.get("sort"):
            col = q["sort"] if q["sort"] in COLS.split(",") else "opportunity"
            where = where.split(" ORDER BY ")[0] + f" ORDER BY {col} {'ASC' if q.get('asc') else 'DESC'} NULLS LAST"
        rows = C.execute(f"SELECT {COLS} FROM games WHERE name IS NOT NULL AND {where} LIMIT 300", args).fetchall()
        return [dict(r) for r in rows]
    if path == "/api/history":
        rows = C.execute("SELECT ts,ccu,visits FROM snaps WHERE universe_id=? ORDER BY ts", (int(q["id"]),)).fetchall()
        return [list(r) for r in rows]
    if path == "/api/health":
        hb = json.loads(D.kv_get(C, "heartbeat", "{}") or "{}")
        disc = [json.loads(r[0]) | {"ts": r[1]} for r in C.execute("SELECT value,ts FROM stats WHERE kind='discovery' ORDER BY ts DESC LIMIT 10")]
        counts = dict(C.execute(f"SELECT 'games',count(*) FROM games UNION ALL SELECT 'relevant',count(*) FROM games WHERE {REL} UNION ALL SELECT 'snapshots',count(*) FROM snaps UNION ALL SELECT 'alerts',count(*) FROM alerts").fetchall())
        src = C.execute("SELECT substr(source,1,instr(source||':',':')-1) s,count(*) FROM discoveries GROUP BY s").fetchall()
        alerts = [dict(r) for r in C.execute("SELECT a.ts,a.kind,a.msg,g.name FROM alerts a JOIN games g USING(universe_id) ORDER BY a.ts DESC LIMIT 30")]
        return {"heartbeat": hb, "alive": time.time() - hb.get("ts", 0) < 120, "discovery": disc, "counts": counts, "sources": dict(src), "alerts": alerts}
    if path == "/api/developers":
        return [dict(r) for r in C.execute("""SELECT c.*, (SELECT count(*) FROM games g WHERE g.creator_id=c.creator_id OR (c.creator_type='SteamDev' AND g.creator_name=c.name)) n,
            (SELECT max(relevance) FROM games g WHERE g.creator_id=c.creator_id OR (c.creator_type='SteamDev' AND g.creator_name=c.name)) best FROM creators c ORDER BY watched DESC, best DESC LIMIT 300""")]
    if path == "/api/cats":
        return [r[0] for r in C.execute("SELECT DISTINCT category FROM games WHERE category IS NOT NULL")]
    return None


def action(path, body):
    C = DBS.get(body.get("p"), DBS["roblox"])
    if path == "/api/scan":
        D.kv_set(C, "scan_now", "1")
    elif path == "/api/add":
        cur = json.loads(D.kv_get(C, "manual_add", "[]")); cur.append(body["url"]); D.kv_set(C, "manual_add", json.dumps(cur))
    elif path == "/api/mark":
        f, uid, val = body["field"], int(body["id"]), body["value"]
        if f in ("favorite", "ignored", "manual"):
            C.execute(f"UPDATE games SET {f}=?, next_poll=0 WHERE universe_id=?", (val, uid)); C.commit()
    elif path == "/api/watch":
        C.execute("UPDATE creators SET watched=? WHERE creator_id=? AND creator_type=?", (body["value"], body["id"], body["type"])); C.commit()
    return {"ok": True}


class H(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def send(self, obj, ctype="application/json"):
        b = obj if isinstance(obj, bytes) else json.dumps(obj).encode()
        self.send_response(200); self.send_header("Content-Type", ctype); self.send_header("Content-Length", len(b)); self.end_headers(); self.wfile.write(b)

    def do_GET(self):
        u = urllib.parse.urlparse(self.path)
        if u.path in ("/session-worker","/api/portfolio/schedule","/api/portfolio/worker","/api/portfolio/browser", "/browser.js", "/audience.js", "/my-games", "/api/portfolio", "/api/portfolio/history"):
            if self.headers.get("Host") not in {f"{h}:{cfg['dashboard_port']}" for h in ("127.0.0.1","localhost")}:
                return self.send_error(403)
            if u.path == "/session-worker":
                return self.send(schedule.page(),"text/html; charset=utf-8")
            if u.path == "/api/portfolio/worker":
                return self.send(dict(id=schedule.current))
            if u.path == "/api/portfolio/schedule":
                return self.send(schedule.info())
            if u.path in ("/audience.js","/browser.js"):
                with open(os.path.join(CODE,"radar",u.path[1:]),"rb") as f:
                    return self.send(f.read(),"text/javascript; charset=utf-8")
            if u.path == "/my-games":
                with open(os.path.join(CODE,"radar","portfolio.html"),"rb") as f:
                    return self.send(f.read(),"text/html; charset=utf-8")
            if u.path == "/api/portfolio":
                snapshot=portfolio.snapshot()
                curves=browser_sessions.curves()
                sync=schedule.info()
                for game in snapshot["games"]:
                    uid=game["id"]
                    game["browserFit"]=curves.get(uid)
                    game["importState"]=sync.get("results",{}).get(str(uid),
                        "reading" if schedule.current==uid else "queued" if sync["running"] and uid in schedule.queue else None)
                return self.send(snapshot)
            uid = dict(urllib.parse.parse_qsl(u.query)).get("id")
            if uid not in portfolio.games:
                return self.send_error(404)
            if u.path == "/api/portfolio/browser":
                return self.send(browser_sessions.report(int(uid)))
            return self.send(portfolio.history(int(uid)))
        if u.path == "/":
            with open(os.path.join(CODE, "radar", "index.html"), "rb") as f:
                return self.send(f.read(), "text/html; charset=utf-8")
        with LOCK:
            r = api(u.path, dict(urllib.parse.parse_qsl(u.query)))
        if r is None:
            self.send_error(404)
        else:
            self.send(r)

    def do_POST(self):
        u = urllib.parse.urlparse(self.path)
        if u.path in ("/api/portfolio/refresh", "/api/portfolio/browser","/api/portfolio/schedule"):
            host = self.headers.get("Host")
            if host not in {f"{h}:{cfg['dashboard_port']}" for h in ("127.0.0.1","localhost")} or self.headers.get("Origin")!="http://"+host:
                return self.send_error(403)
            if u.path == "/api/portfolio/schedule":
                n=int(self.headers.get("Content-Length",0))
                if not 0<n<=65536:
                    return self.send_error(400)
                return self.send(schedule.configure(json.loads(self.rfile.read(n))))
            if u.path == "/api/portfolio/browser":
                uid = dict(urllib.parse.parse_qsl(u.query)).get("id")
                if uid not in portfolio.games:
                    return self.send_error(404)
                return self.send(browser_sessions.start(int(uid)))
            if not portfolio.cloud_busy:
                portfolio.cloud_event.set()
            if not portfolio.busy and time.time()-portfolio.last_try>=30:
                portfolio.event.set()
            return self.send(portfolio.snapshot())
        n = int(self.headers.get("Content-Length", 0))
        body = json.loads(self.rfile.read(n) or b"{}")
        with LOCK:
            r = action(self.path, body)
        self.send(r)


if __name__ == "__main__":
    import logging, sys
    os.makedirs(os.path.join(ROOT, "logs"), exist_ok=True)
    logging.basicConfig(filename=os.path.join(ROOT, "logs", "dashboard.log"), level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    sys.excepthook = lambda t, v, tb: logging.critical("dashboard crashed", exc_info=(t, v, tb))
    class Server(http.server.ThreadingHTTPServer):
        def handle_error(self, request, client_address):   # default writes to stderr, which pythonw does not have
            logging.exception("request from %s failed", client_address)
    s = Server(("127.0.0.1", cfg["dashboard_port"]), H)
    print(f"dashboard on http://127.0.0.1:{cfg['dashboard_port']}")
    portfolio.start()
    schedule.start()
    s.serve_forever()
