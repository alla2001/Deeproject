"""Read the visible Creator Hub table through Windows accessibility. Local only."""
from contextlib import closing
import hashlib
import json
import re
import sqlite3
import subprocess
import threading
import time
from datetime import datetime
from pathlib import Path
from .paths import DATA

READER = Path(__file__).with_name('session_reader.ps1')
DB = DATA / 'browser_sessions.db'
lock = threading.Lock()
job = {}


def connect():
    c = sqlite3.connect(DB)
    c.execute("""CREATE TABLE IF NOT EXISTS visits(
        game INTEGER, digest TEXT, started INTEGER, device TEXT, version TEXT,
        minutes REAL, ended INTEGER, PRIMARY KEY(game,digest))""")
    c.execute("""CREATE TABLE IF NOT EXISTS imports(
        game INTEGER PRIMARY KEY, stamp INTEGER, fetched INTEGER, available INTEGER,
        skipped INTEGER, displayed INTEGER)""")
    return c


def parse(row):
    status, sid, hardware, stamp, length, place = row
    start = int(datetime.strptime(stamp, '%b %d, %Y, %I:%M %p').timestamp())
    duration = re.fullmatch(r'([\d.]+) (min|sec|hr|hours?)', length)
    if not duration or status not in ('Ended', 'Active', 'Crashed'):
        raise ValueError()
    unit = duration[2]
    minutes = float(duration[1]) * (1 if unit == 'min' else 1/60 if unit == 'sec' else 60)
    device = next((d for d in ('Phone','Tablet','Computer','Console','VR') if d in hardware), 'Other')
    if device == 'Other' and re.search('Windows|macOS|Mac OS', hardware):
        device = 'Computer'
    version = re.search(r', (V\d+)$', place)
    return (hashlib.sha256(sid.encode()).hexdigest(), start, device,
            version[1] if version else '?', minutes, int(status != 'Active'))


def save(uid, pages):
    rows = {}
    skipped = 0
    for page in pages:
        skipped += max(0, page['last']-page['first']+1-len(page['rows']))
        for raw in page['rows']:
            try:
                item = parse(raw)
                rows[item[0]] = item
            except (ValueError, OverflowError):
                skipped += 1
    if not rows:
        raise ValueError('No readable rows')
    now = int(time.time())
    with closing(connect()) as c, c:
        c.execute('DELETE FROM visits WHERE started<?',(now-7*86400,))
        c.executemany("""INSERT INTO visits VALUES(?,?,?,?,?,?,?)
            ON CONFLICT(game,digest) DO UPDATE SET minutes=excluded.minutes, ended=excluded.ended
            WHERE visits.ended=0 AND (excluded.ended OR excluded.minutes>visits.minutes)""",
            [(uid,*r) for r in rows.values()])
        c.execute('INSERT OR REPLACE INTO imports VALUES(?,?,?,?,?,?)',
                  (uid,now,len(rows),page['available'],skipped,page['total']))
    return len(rows)


def collect(uid, worker=None):
    global job
    pages = []
    process = None
    result = 'failed'
    try:
        command = f'& ([scriptblock]::Create((Get-Content -Raw -LiteralPath .\\radar\\session_reader.ps1))) {int(uid)}'
        if worker:
            port, launch = worker
            command = f'& ([scriptblock]::Create((Get-Content -Raw .\\radar\\worker.ps1))) {int(uid)} {int(port)} ${str(launch).lower()}'
        process = subprocess.Popen(['powershell.exe','-NoProfile','-NonInteractive','-Command',
            command],
            cwd=READER.parents[1], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
            encoding='utf-8-sig', creationflags=subprocess.CREATE_NO_WINDOW)
        outcome = None
        timeout = threading.Timer(180, process.kill)
        timeout.start()
        try:
            for line in process.stdout:
                p = json.loads(line)
                if 'result' in p:
                    outcome=p['result']
                    continue
                if p['first'] != (pages[-1]['last']+1 if pages else 1):
                    raise ValueError()
                pages.append(p)
                job = dict(id=uid, running=True, message=f"Reading {p['last']} of {p['total']} rows")
            if process.wait() or (not outcome and (not pages or pages[-1]['last'] != pages[-1]['total'])):
                raise ValueError()
        finally:
            timeout.cancel()
            if process.poll() is None:
                process.kill()
                process.wait()
        if outcome:
            result=outcome
            message={'empty':'No sessions today.', 'window':'Sync window unavailable.', 'editor':'Edit access confirmed. No sessions imported.'}.get(result,'Access could not be verified.')
        else:
            count = save(uid,pages)
            result='imported'
            message = f'Imported {count} distinct sessions.'
    except Exception:
        import logging; logging.exception("Session import failed")
        message = ('Import failed. Keep the English Sessions page visible in signed-in Chrome with '
                   'Last 1 day selected. Check that it has rows and retry. Previous data kept.')
    job = dict(id=uid,running=False,message=message)
    return result


def start(uid):
    global job
    with lock:
        if not job.get('running'):
            job = dict(id=uid,running=True,message='Waiting for the Chrome Sessions window…')
            threading.Thread(target=collect,args=(uid,),daemon=True).start()
        return job


def curves():
    """A common, mature sample for all 31 points, using displayed minutes."""
    result={}
    with closing(connect()) as c, c:
        for uid,stamp in c.execute("SELECT game,stamp FROM imports"):
            rows=c.execute("""SELECT minutes,ended FROM visits WHERE game=?
                AND started BETWEEN ? AND ? AND (ended OR minutes>=30)""",
                (uid,stamp-86400,stamp-2100)).fetchall()
            if not rows:
                continue
            n=len(rows)
            ended=[m for m,e in rows if e]
            result[uid]=dict(source="Chrome · all sessions",browser=True,stamp=stamp,
                eligible=[n]*31,reached=[sum(m>=t for m,_ in rows) for t in range(31)],
                capped=sum(min(m,30) for m,_ in rows)/n,
                avg=sum(ended)/len(ended) if ended else None)
    return result


def report(uid):
    with closing(connect()) as c, c:
        meta = c.execute('SELECT stamp,fetched,available,skipped,displayed FROM imports WHERE game=?',(uid,)).fetchone()
        if not meta:
            return dict(job=job)
        stamp = meta[0]
        rows = c.execute("""SELECT device,version,minutes,ended,started FROM visits
            WHERE game=? AND started BETWEEN ? AND ?""",(uid,stamp-86400,stamp)).fetchall()
    cohort = [r for r in rows if r[4] <= stamp-35*60]
    def stats(label, group):
        finished = [m for _,_,m,e,_ in group if e]
        counts = []
        for threshold in (1,5,10,20,30):
            reached = sum(m>=threshold for _,_,m,_,_ in group)
            eligible = sum(bool(e or m>=threshold) for _,_,m,e,_ in group)
            counts.append([reached,eligible])
        return dict(label=label,n=len(group),ended=len(finished),
                    avg=sum(finished)/len(finished) if finished else None, counts=counts)
    groups = [stats('All devices',cohort)]
    for column in (0,1):
        for key in sorted({r[column] for r in cohort}):
            groups.append(stats(key,[r for r in cohort if r[column]==key]))
    return dict(job=job,meta=meta,total=len(rows),groups=groups,
                recent=len(rows)-len(cohort),active=sum(not r[3] for r in cohort))




