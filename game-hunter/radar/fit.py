"""New-player survival. Keep source windows and observed denominators explicit."""
import time
from .paths import profile

# Whose account, groups and projects count as yours. Membership alone isn't
# ownership. Read from profile.json; see the README.
_who = profile()
USER = int(_who.get("user") or 0)
OWNED_GROUPS = set(_who.get("ownedGroups") or [])
PROJECTS = set(_who.get("projects") or [])

def owned_creator(kind, cid):
    return (kind=="User" and cid==USER) or (kind=="Group" and cid in OWNED_GROUPS)

def reason(game):
    if game.get("groupOwner",owned_creator(*game["creator"])):
        return "Owned account or group"
    if game["id"] in PROJECTS:
        return "Known studio project"
    if game.get("memberGroup") and game.get("verifiedAccess"):
        if game["verifiedAccess"] > time.time()-86400:
            return "Verified Creator Hub access"
        return "Previously verified group project"
    return ""

def buckets(values):
    """Require matching days. A missing bucket isn't proof of zero survivors."""
    counts = {}
    for series in values:
        label = next((b["value"] for b in series.get("breakdowns",[]) if b["dimension"]=="SessionTimeBucket"),None)
        if label is None or not str(label).isdigit() or int(label)%60:
            continue
        counts[int(label)//60] = {p["time"][:10]:int(p["value"]) for p in series["dataPoints"] if p.get("value") is not None}
    start=counts.get(0,{})
    if not sum(start.values()):
        return None
    hits=[sum(counts[m].values()) if counts.get(m,{}).keys()==start.keys() else None for m in range(31)]
    known=[v for v in hits if v is not None]
    if any(b>a or b<0 for a,b in zip(known,known[1:])):
        return None
    return dict(source="Roblox",first=min(start),last=max(start),reached=hits,eligible=[hits[0]]*31)

def journey(report, date, days):
    s=report.get("survival",{})
    if not s.get("minutes") or report.get("audience")!="new_players":
        return None
    reached,eligible=[None]*31,[None]*31
    for m,h,n in zip(s["minutes"],s["reached"],s["eligible"]):
        if isinstance(m,int) and 0<=m<=30 and 0<=h<=n:
            reached[m],eligible[m]=h,n
    if not eligible[0]:
        return None
    exact=report.get("audienceFit") or {}
    if exact.get("eligible30",0)>0:
        reached=exact["reached"]
        eligible=[exact["eligible30"]]*31
    return dict(source="Analytica",last=date,days=days,reached=reached,eligible=eligible,
                avg=exact.get("averageMinutes",report["overview"].get("avgSessionMinutes")),
                d1S10=exact.get("d1S10"),from10=exact.get("from10"))


def duration_fit(payload):
    """Compute first-session outcomes locally from anonymous ms frequencies."""
    from datetime import datetime, timezone
    if payload.get("version") != 1:
        raise ValueError("Unsupported duration data")
    # Reverse cumulative frequencies avoid one loop per player per checkpoint.
    counts=[0]*31
    total=finished=elapsed=capped=eligible=back=0
    for ms,done,mature,returned,n in payload["bins"]:
        if not (type(ms) is int and ms>=0 and type(n) is int and n>0 and
                done in (0,1) and mature in (0,1) and returned in (0,1) and returned<=mature):
            raise ValueError("Invalid duration group")
        if not done and ms < 1800000:
            continue
        total+=n
        counts[min(30,ms//60000)]+=n
        capped+=min(1800000,ms)*n
        if done:
            elapsed+=ms*n
            finished+=n
        if ms>=600000 and mature:
            eligible+=n
            back+=returned*n
    if not total:
        return None
    for m in reversed(range(30)):
        counts[m]+=counts[m+1]
    return dict(source="Analytica sessions",last=str(datetime.fromtimestamp(payload["at"]/1000,timezone.utc).date()),
                days=payload["days"],reached=counts,eligible=[total]*31,
                avg=elapsed/finished/60000 if finished else None,capped=capped/total/60000,
                d1S10=dict(eligible=eligible,returned=back),from10=counts[30]/counts[10] if counts[10] else None)

