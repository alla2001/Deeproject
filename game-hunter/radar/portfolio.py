"""Personal dashboard. Public samples and private metrics stay out of discovery."""
import asyncio, json, logging, os, re, sqlite3, threading, time
from datetime import datetime, timedelta, timezone
from pathlib import Path
import aiohttp
from .api import Roblox
from .paths import DATA, profile
from .fit import reason, owned_creator, journey, buckets, duration_fit, USER

SEED = DATA / "portfolio-seed.json"
CACHE = DATA / "portfolio.json"
DB = DATA / "portfolio.db"
log = logging.getLogger("portfolio")
# The studio's own Analytica server, if there is one: ".../admin/games".
ANALYTICA = profile().get("analytica") or ""
METRICS = {"dau":"DailyActiveUsers", "session":"AverageSessionLengthMinutes",
           "d1":"ForwardD1Retention", "revenue":"DailyRevenue", "visits":"Visits"}
def now():
    return int(time.time())

def analytics_token():
    if not ANALYTICA:
        return None
    token = os.getenv("ANALYTICA_TOKEN")
    if token:
        return token
    try:
        s = Path(profile()["analyticaCredentials"]).expanduser().read_text()
        match = re.search(r"(?im)^\s*admin[ _-]*token\s*[:=]\s*(\S+)", s)
        return match[1] if match else None
    except (KeyError, OSError, UnicodeError):
        return None

def cloud_keys():
    keys = [os.getenv("ROBLOX_ANALYTICS_KEY")]
    file = Path.home()/".game-hunter"/"analytics.keys"
    if file.exists():
        keys.extend(file.read_text(encoding="utf-8-sig").splitlines())
    return list(dict.fromkeys(k.strip() for k in keys if k and k.strip()))

async def metric(client, key, uid, name, breakdown):
    base = "https://apis.roblox.com/analytics-query-api/"
    path = f"v1/universes/{uid}/metrics"
    end = datetime.now(timezone.utc).date()
    body = dict(metric=name, granularity="None" if name=="TotalSessionsEndedInBucket" else "OneDay", startTime=str(end-timedelta(days=14))+"T00:00:00Z",
                endTime=str(end)+"T00:00:00Z", breakdown=breakdown)
    for i in range(5):
        await asyncio.sleep(2.1 if not i else i)
        async with client.request("GET" if i else "POST", base+path, headers={"x-api-key":key},
                                  allow_redirects=False, **({} if i else {"json":body})) as r:
            r.raise_for_status()
            result = await r.json(content_type=None)
        if result.get("done"):
            return result["response"].get("values", [])
        path = result["path"]
        if not re.fullmatch(fr"v1/universes/{uid}/operations/metrics/[\w-]+",path):
            raise ValueError("Invalid operation path")
    raise TimeoutError

class Portfolio:
    def __init__(self, cfg):
        self.cfg = cfg
        self.lock = threading.RLock()
        self.event = threading.Event()
        self.busy = False
        self.private_busy = False
        self.cloud_event = threading.Event()
        self.cloud_busy = False
        self.cloud_state = "Checking Roblox API"
        self.cloud_results = {}
        self.cloud_configured = False
        self.last_try = self.last_private = self.last_discover = 0
        self.status = "Starting"
        self.private_status = "Waiting for sources"
        DB.parent.mkdir(parents=True, exist_ok=True)
        seed = json.loads(SEED.read_text(encoding="utf-8")) if SEED.exists() else {}
        self.games = json.loads(CACHE.read_text(encoding="utf-8")) if CACHE.exists() else dict(seed)
        for uid, initial in seed.items():
            game=self.games.setdefault(uid,initial)
            for field in ("devices","daily","baseline","officialFit"):
                if field in initial:
                    game.setdefault(field,initial[field])
        self.db = sqlite3.connect(DB, check_same_thread=False)
        with self.db:
            self.db.execute("CREATE TABLE IF NOT EXISTS samples (id INTEGER, ts INTEGER, ccu INTEGER, visits INTEGER, PRIMARY KEY(id,ts))")
            self.db.execute("CREATE INDEX IF NOT EXISTS sample_time ON samples(ts)")
            self.sample(list(self.games.values()))
    def sample(self, games):
        self.db.executemany("INSERT OR IGNORE INTO samples VALUES(?,?,?,?)",
            [(g['id'],g['at'],g['ccu'],g['visits']) for g in games if g.get('at')])
    def save(self):
        tmp = CACHE.with_suffix(".tmp")
        tmp.write_text(json.dumps(self.games),encoding="utf-8")
        tmp.replace(CACHE)
    def import_reports(self):
        """Accept aggregate reports from a one-time sync without reusing its credential."""
        for path in CACHE.parent.glob("cloud-sync-*.json"):
            stamp = path.stat().st_mtime_ns
            if getattr(self,"imported",{}).get(path)==stamp:
                continue
            try:
                reports=json.loads(path.read_text(encoding="utf8"))
                for uid, report in reports.items():
                    if uid not in self.games or not report:
                        continue
                    game=self.games[uid]
                    for field in ("daily","devices"):
                        if report.get(field) and max(report[field])>max(game.get(field,{}),default=""):
                            game[field]=report[field]
                    if report.get("officialFit") and report["officialFit"]["last"]>game.get("officialFit",{}).get("last",""):
                        game["officialFit"]=report["officialFit"]
                self.save()
                if not hasattr(self,"imported"):
                    self.imported={}
                self.imported[path]=stamp
            except (ValueError,KeyError,OSError,TypeError):
                log.warning("Could not import %s",path.name)
    def snapshot(self):
        with self.lock:
            self.import_reports()
            rows = []
            day = now()-86400
            for g in self.games.values():
                row = dict(g, ownership=reason(g),cloudResult=self.cloud_results.get(str(g["id"])))
                prev = self.db.execute("SELECT ts,ccu,visits FROM samples WHERE id=? AND ts BETWEEN ? AND ? ORDER BY abs(ts-?) LIMIT 1",
                                       (g["id"],day-900,day+900,day)).fetchone()
                if prev and g.get("at",0)>now()-600:
                    row.update(delta=g["ccu"]-prev[1],gain=g["visits"]-prev[2])
                rows.append(row)
            history = list(self.db.execute("SELECT ts,sum(ccu) FROM samples WHERE ts>=? GROUP BY ts HAVING count(*)=? ORDER BY ts",
                                           (now()-604800,len(rows))))
            return dict(games=rows, history=history, status=self.status, durations=getattr(self,"duration_status","Checking session data?"), private=self.private_status,
                        cloudStatus=self.cloud_state, cloudConfigured=self.cloud_configured,
                        cloudBusy=self.cloud_busy or self.cloud_event.is_set(),
                        busy=self.busy or self.event.is_set(),pending=self.private_busy,checked=self.last_try)
    def history(self, uid):
        with self.lock:
            return list(self.db.execute("SELECT ts,ccu,visits FROM samples WHERE id=? AND ts>=? ORDER BY ts",(uid,now()-2592000)))
    async def public(self):
        self.busy = True
        self.last_try = now()
        try:
            async with Roblox(self.cfg) as api:
                ids = [int(i) for i in self.games]
                discover = self.last_discover < now()-1800
                if discover:
                    self.last_discover = now()
                if ids:
                    await self.update(api, ids)
                if discover and USER:
                    memberships = await api.get(f"https://groups.roblox.com/v2/users/{USER}/groups/roles")
                    if not memberships or "data" not in memberships:
                        self.status += " · Group scan unavailable"
                        return
                    groups = {r["group"]["id"]:r["role"]["rank"] for r in memberships["data"]}
                    owners = [("User",USER)] + [("Group",gid) for gid in groups]
                    extra = set()
                    for kind,cid in owners:
                        for game in await api.creator_games(kind,cid,unlimited=True):
                            if str(game["id"]) not in self.games:
                                extra.add(game["id"])
                    if extra:
                        await self.update(api,list(extra))
                    with self.lock:
                        for g in self.games.values():
                            kind,cid=g["creator"]
                            if kind=="Group":
                                g["memberGroup"]=cid in groups
                                g["groupOwner"]=groups.get(cid)==255
                        self.save()
                        self.group_count=len(groups)
                        self.status=f"Scanned {len(groups)} groups · {len(self.games)} candidates"
        except Exception as e:
            self.status = "Refresh failed • cached values"
            log.warning("portfolio refresh %s",type(e).__name__)
        finally:
            self.busy = False

    async def update(self, api, ids):
        details = await api.details(ids)
        ts = now()
        with self.lock, self.db:
            changed = []
            for uid,g in details.items():
                c = g["creator"]
                row = self.games.setdefault(str(uid),dict(id=uid,title=g["name"],place=g["rootPlaceId"]))
                row.update(name=g["name"],owner=c["name"],creator=[c["type"],c["id"]],ccu=g["playing"],
                           visits=g["visits"],favorites=g.get("favoritedCount"),updated=g["updated"],at=ts)
                for k in ("up","down","thumb"):
                    if g.get(k) is not None:
                        row[k]=g[k]
                changed.append(row)
            self.sample(changed)
            self.db.execute("DELETE FROM samples WHERE ts<?",(ts-90*86400,))
            self.save()
            self.status = f"{len(changed)} of {len(self.games)} refreshed"


    async def private(self):
        self.private_busy = True
        self.last_private = now()
        try:
            token = analytics_token()
            self.private_status = "Checking private sources"
            async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=18)) as client:
                results = await asyncio.gather(self.analytics(client,token),return_exceptions=True)
                self.private_status = " · ".join(v if isinstance(v,str) else "Source unavailable" for v in results)
        except Exception:
            self.private_status = "Private refresh failed • check local setup"
        finally:
            self.private_busy = False

    async def analytics(self,client,token):
        if not token:
            return "Analytica disconnected"
        async def read(path):
            async with client.get(ANALYTICA+path,timeout=aiohttp.ClientTimeout(total=75),headers={"Authorization":"Bearer "+token},allow_redirects=False) as r:
                r.raise_for_status()
                return await r.json()
        games = await read("")
        count = 0
        for g in sorted(games,key=lambda g: not self.games.get(str(g["universe_id"]),{}).get("insights")):
            uid = str(g["universe_id"])
            if uid not in self.games or not re.fullmatch(r"[\w-]+",g["id"]):
                continue
            for days in (7,1):
                try:
                    d = await read(f"/{g['id']}/insights?days={days}&audience=new_players")
                    rows = d["segments"]["platform"]
                    if not rows:
                        break
                    with self.lock:
                        fit = journey(d,str(datetime.now(timezone.utc).date()),days)
                        if fit:
                            if days==7 or not self.games[uid].get('fit'):
                                self.games[uid]['fit']=fit
                            else:
                                self.games[uid]['recentFit']=fit
                        self.games[uid]['insights']=dict(platform=rows,days=days,date=str(datetime.now(timezone.utc).date()),
                          overview=d['overview'],funnels=[dict(labels=f['labels'],rows=f['byPlatform']) for f in d['funnels']])
                        self.save()
                    count+=1
                    break
                except Exception as error:
                    log.info("Insights unavailable for %s (%d days): %s",uid,days,type(error).__name__)
                    continue
        return f"Analytica refreshed {count} games"

    def cloud_loop(self):
        previous=None
        due=0
        while True:
            manual=self.cloud_event.is_set()
            self.cloud_event.clear()
            try:
                keys=cloud_keys()
                if manual or keys!=previous or time.time()>=due:
                    previous=keys
                    self.cloud_configured=bool(keys)
                    self.cloud_results={}
                    if keys:
                        self.cloud_busy=True
                        self.cloud_state=asyncio.run(self.pull_cloud(keys))
                    else:
                        self.cloud_state="No Roblox analytics key. Showing saved Roblox reports only."
                    due=time.time()+21600
            except Exception:
                self.cloud_state="Roblox refresh failed. Saved reports retained."
                due=time.time()+300
            finally:
                self.cloud_busy=False
            self.cloud_event.wait(15)

    async def pull_cloud(self,keys):
        async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=40)) as client:
            return await self.cloud(client,keys)

    async def cloud(self,client,keys):
        if not keys:
            return "Roblox snapshots only ? replacement key needed for scheduled refresh"
        count = 0
        with self.lock:
            ids=sorted((i for i in self.games if int(i)>0),key=lambda i: (
                not reason(self.games[i]),bool(self.games[i].get("daily")),-(self.games[i].get("ccu") or 0)))
        for pos,uid in enumerate(ids,1):
            self.cloud_state=f"Roblox API · {pos}/{len(ids)} · {self.games[uid]['title']}"
            self.cloud_results[uid]="Checking"
            for key in keys:
                try:
                    first = await metric(client,key,uid,"DailyActiveUsers",[])
                except aiohttp.ClientResponseError as e:
                    if e.status==429:
                        return "Roblox rate limit • retry next cycle"
                    self.cloud_results[uid]="Key access required" if e.status in (401,403) else f"Roblox HTTP {e.status}"
                    continue
                except Exception:
                    self.cloud_results[uid]="Request failed"
                    continue
                with self.lock:
                    self.games[uid]["verifiedAccess"]=now()
                daily,devices={},{}
                fit = None
                for field, name in list(METRICS.items())+[("devices","AverageSessionLengthMinutes"),("fit","TotalSessionsEndedInBucket")]:
                    try:
                        if field=="fit":
                            fit = buckets(await metric(client,key,uid,name,["SessionTimeBucket"]))
                            if fit:
                                fit["last"] = str(datetime.fromisoformat(fit["first"]).date()+timedelta(days=13))
                            continue
                        values = first if field=="dau" else await metric(client,key,uid,name,["Platform"] if field=="devices" else [])
                        for series in values:
                            for pt in series["dataPoints"]:
                                if pt.get("value") is None:
                                    continue
                                date=pt["time"][:10]
                                if field=="devices":
                                    devices.setdefault(date,{})[series["breakdowns"][0]["value"]]=pt["value"]
                                else:
                                    daily.setdefault(date,{})[field]=pt["value"]
                    except aiohttp.ClientResponseError as e:
                        if e.status==429:
                            return "Roblox rate limit • retry next cycle"
                    except Exception:
                        continue
                if daily:
                    with self.lock:
                        game=self.games[uid]
                        if fit:
                            game['officialFit']=fit
                        for field,report in (('daily',daily),('devices',devices)):
                            history=game.setdefault(field,{})
                            for date,values in report.items():
                                history.setdefault(date,{}).update(values)
                            game[field]={date:history[date] for date in sorted(history)[-14:]}
                        self.save()
                    count+=1
                self.cloud_results[uid]="Updated" if daily else "No report returned"
                break
        return f"Roblox analytics refreshed {count} games"

    async def sync_durations(self):
        token = analytics_token()
        if not token:
            return "Analytica not connected"
        async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=45),
                headers={"Authorization":"Bearer "+token}) as client:
            async with client.get(ANALYTICA, allow_redirects=False) as r:
                r.raise_for_status()
                catalog=await r.json()
            count=failed=0
            for g in catalog:
                uid=str(g["universe_id"])
                if uid not in self.games or not re.fullmatch(r"[a-zA-Z0-9_-]+",g["id"]):
                    continue
                try:
                    url=ANALYTICA+"/"+g["id"]+"/first-durations?days=14"
                    async with client.get(url,allow_redirects=False) as r:
                        if r.status==404:
                            return "Session durations unavailable. The Analytica API update is pending deployment."
                        r.raise_for_status()
                        curve=duration_fit(await r.json())
                    with self.lock:
                        if curve:
                            self.games[uid]["durationFit"]=curve
                            count+=1
                        else:
                            self.games[uid].pop("durationFit",None)
                        self.save()
                except Exception:
                    failed+=1
            return f"14-day session calculations refreshed for {count} games. {failed} requests failed."

    def duration_loop(self):
        while True:
            try:
                self.duration_status=asyncio.run(self.sync_durations())
            except Exception:
                self.duration_status="Duration refresh failed. Previously saved data may be stale."
            time.sleep(900)

    def start(self):
        threading.Thread(target=self.cloud_loop,daemon=True).start()
        threading.Thread(target=self.duration_loop,daemon=True).start()
        def run():
            while True:
                if self.last_private<now()-21600:
                    threading.Thread(target=lambda:asyncio.run(self.private()),daemon=True).start()
                asyncio.run(self.public())
                self.event.wait(300)
                self.event.clear()
        threading.Thread(target=run,daemon=True).start()

