"""Discovery benchmark: which known simulation games did the scanner find on its own (matched by name), and via which source.
Usage:  .venv\\Scripts\\python benchmark.py          (Roblox)
        .venv\\Scripts\\python benchmark.py steam    (Steam)"""
import sqlite3, sys, yaml

ROBLOX = ["Water Physics", "A Dusty Trip", "Natural Disaster Survival", "Plane Crazy", "Build A Boat", "Car Crash", "Ragdoll",
          "Destruction Simulator", "Tornado", "Flood", "Sinking Ship", "Power Wash", "Sand", "Snow", "Planet", "Gravity", "Cloth", "Hair"]
STEAM = ["Teardown", "BeamNG.drive", "Besiege", "Poly Bridge", "Trailmakers", "Stormworks", "PowerWash Simulator", "Kerbal Space Program",
         "Universe Sandbox", "The Powder Toy", "People Playground", "Instruments of Destruction", "Hydroneer", "Scrap Mechanic",
         "From the Depths", "Wobbly Life", "Car Mechanic Simulator", "Simplerockets", "Main Assembly", "Plasma"]

cfg = yaml.safe_load(open("config.yaml", encoding="utf-8"))
steam = len(sys.argv) > 1 and sys.argv[1] == "steam"
c = sqlite3.connect(cfg["steam"]["database"] if steam else cfg["database"])
bench = STEAM if steam else ROBLOX
thr = cfg["classification"]["relevant_threshold"]
found = rel_found = 0
for b in bench:
    r = c.execute("SELECT name,ccu,relevance,sources FROM games WHERE name LIKE ? ORDER BY ccu DESC LIMIT 1", (f"%{b}%",)).fetchone()
    found += bool(r)
    rel_found += bool(r and (r[2] or 0) >= thr)
    print(f"{b:28} -> {r if r else 'NOT FOUND'}".encode("ascii", "replace").decode())
tot, rel = c.execute(f"SELECT count(*), sum(relevance>={thr}) FROM games WHERE relevance IS NOT NULL").fetchone()
print(f"\nbenchmark: found {found}/{len(bench)}, of which classified relevant {rel_found}; classified {tot}, relevant {rel} ({(rel or 0)/max(tot,1):.1%})")
print("by source:", c.execute("SELECT substr(source,1,instr(source||':',':')-1) s,count(*) FROM discoveries GROUP BY s").fetchall())
print("discovery cycles:", [r[0] for r in c.execute("SELECT value FROM stats WHERE kind='discovery' ORDER BY ts DESC LIMIT 3")])
