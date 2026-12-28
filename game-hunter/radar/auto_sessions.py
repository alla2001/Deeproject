"""One portfolio sweep per half hour, serialized with on-demand imports."""
import logging
import json
import threading
import time
from . import browser_sessions as reader
from .fit import reason

STATE = reader.DB.with_name('session_schedule.json')
INTERVAL = 1800


def targets(games, included, removed):
    rows = [g for g in games if g['id'] not in removed and
            (reason(g) or g['id'] in included or g.get('memberGroup'))]
    return sorted(rows, key=lambda g: (-int(bool(g.get('ccu'))), not bool(reason(g)), -(g.get('ccu') or 0), g['id']))


class Schedule:
    def __init__(self, portfolio, port):
        self.portfolio, self.port = portfolio, port
        self.lock = threading.RLock()
        self.wake = threading.Event()
        self.settings = dict(enabled=False, included=[], removed=[], next=0)
        if STATE.exists():
            self.settings.update(json.loads(STATE.read_text()))
        self.status = dict(running=False, message='Waiting for the catalog')
        self.current = None
        self.queue=set()

    def save(self):
        tmp=STATE.with_suffix('.tmp')
        tmp.write_text(json.dumps(self.settings))
        tmp.replace(STATE)

    def info(self):
        with self.lock:
            return dict(self.settings, **self.status, groups=getattr(self.portfolio,'group_count',None))

    def configure(self, body):
        with self.lock:
            for key in ('included','removed'):
                if key in body:
                    self.settings[key]=[i for i in body[key] if type(i) is int and str(i) in self.portfolio.games]
            if type(body.get('enabled')) is bool:
                self.settings['enabled']=body['enabled']
                if body['enabled'] and not self.status['running']:
                    self.settings['next']=0
                self.wake.set()
            self.save()
            return self.info()

    def sweep(self):
        with self.portfolio.lock:
            games=targets(list(self.portfolio.games.values()),self.settings['included'],self.settings['removed'])
        checked=self.settings.setdefault('checked',{})
        games.sort(key=lambda g:(bool(checked.get(str(g['id']))),not bool(g.get('ccu')),
                                 bool(reason(g)),checked.get(str(g['id']),0)))
        self.queue={g['id'] for g in games}
        with self.lock:
            self.settings['next']=int(time.time())+INTERVAL
            self.save()
            self.status=dict(running=True,total=len(games),results={},message='Waiting for the sync window')
        launch=True
        for i,g in enumerate(games):
            uid=g['id']
            if not self.settings['enabled']:
                self.status['message']='Paused'
                break
            if uid in self.settings['removed']:
                continue
            while True:
                with reader.lock:
                    if not reader.job.get('running'):
                        reader.job=dict(id=uid,running=True,message='Checking Creator Hub')
                        break
                time.sleep(1)
            self.current=uid
            self.status['message']=f"{i+1}/{len(games)} · {g['title']}"
            result=reader.collect(uid,(self.port,launch))
            self.current=None
            launch=False
            with self.lock:
                self.status['results']={**self.status['results'],str(uid):result}
                if result!='window':
                    checked[str(uid)]=int(time.time())
                    self.save()
            if result=='window':
                self.status['message']='Sync window unavailable. Open the sync window and keep it focused.'
                break
            if result in ('imported','empty','editor') and g.get('memberGroup'):
                with self.portfolio.lock:
                    g['verifiedAccess']=int(time.time())
                    self.portfolio.save()
            time.sleep(.6)
        else:
            self.status['message']='Sweep complete'
        self.status['running']=False

    def run(self):
        while True:
            self.wake.clear()
            delay=self.settings['next']-time.time()
            if not self.settings['enabled'] or delay>0:
                self.wake.wait(max(1,delay) if self.settings['enabled'] else 3600)
                continue
            if not self.portfolio.last_try or self.portfolio.busy:
                self.wake.wait(2)
                continue
            try:
                self.sweep()
            except Exception:
                logging.exception('Portfolio sweep failed')
                self.status.update(running=False,message='Sync interrupted. Previous reports kept.')
                self.current=None
            if self.settings['next']<=time.time():
                self.settings['next']=int(time.time())+60

    def page(self):
        with self.portfolio.lock:
            ids=[int(i) for i in self.portfolio.games]
        links=[]
        for uid in ids:
            base=f"https://create.roblox.com/dashboard/creations/experiences/{uid}"
            links.append(f'<a href="{base}/observability/client-sessions?breakdown=Platform">Read {uid}</a> <a href="{base}/overview">Check {uid}</a>')
        return ("""<!doctype html><title>Game Hunter sync</title>
<style>body{background:#101117;color:#eee;font:17px system-ui;padding:5vw}a{color:#61dbc1;padding:4px}section{display:grid;grid-template-columns:repeat(auto-fit,minmax(295px,1fr));gap:8px;font-size:12px}</style>
<h1>Game Hunter sync</h1><p>Keep this window focused for browser imports. Switching away interrupts the pass.</p>
<p>Use My games &rarr; Sessions to pause or check progress.</p><section>"""+''.join('<div>'+pair+'</div>' for pair in links)+'</section>').encode()

    def start(self):
        threading.Thread(target=self.run,daemon=True).start()


