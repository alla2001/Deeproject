"""Keyword + optional local-embedding relevance classifier (0-100) with explanation."""
import re, hashlib, logging

log = logging.getLogger("classify")

CATS = {
    "Realistic simulation": ["realistic", "water", "fluid", "flood", "wave", "ocean", "buoyancy", "snow", "sand", "mud", "lava", "fire", "smoke", "weather", "tornado", "hurricane", "earthquake", "volcano", "tsunami", "erosion", "melting", "freezing", "hair", "cloth", "fur"],
    "Physics sandbox": ["physics", "sandbox", "ragdoll", "destruction", "destroy", "deform", "soft body", "softbody", "collapse", "demolition", "crash", "explosion", "gravity", "voxel", "falling sand", "chain reaction", "wrecking"],
    "Technology-driven": ["procedural", "dynamic", "simulation", "simulated", "experiment", "editable mesh", "mesh deformation", "cellular", "particle", "evolution", "ecosystem", "orbit", "planet", "black hole", "atom", "chemistry"],
    "Engineering simulation": ["engineering", "build", "builder", "machine", "engine", "contraption", "aircraft", "plane", "boat", "ship", "rocket", "hydraulic", "crane", "excavator", "suspension", "aerodynamic", "submarine", "bridge", "robot"],
    "Interactive toy": ["toy", "satisfying", "asmr", "cleaning", "power wash", "washing", "cutting", "painting", "carving", "pottery", "slime", "domino", "marble"],
}
WEIGHTS = {"physics": 14, "realistic": 12, "simulation": 8, "sandbox": 10, "destruction": 10, "fluid": 14, "water": 8, "buoyancy": 14,
           "soft body": 16, "softbody": 16, "deform": 12, "ragdoll": 7, "procedural": 10, "voxel": 9, "experiment": 8,
           "dynamic": 5, "interactive": 4, "engineering": 10, "aerodynamic": 12, "orbit": 10, "gravity": 8, "disaster": 12, "tornado": 10, "flood": 8, "sinking": 10, "crash": 7, "boat": 5, "plane": 5, "vehicle": 4, "build": 3}
NEG_DEFAULT = ["clicker", "pet simulator", "rebirth", "tycoon", "obby", "hatch", "idle", "afk"]

PROTOS = {
    "relevant": ["realistic physics simulation sandbox with dynamic water, fluids, destruction and deformation",
                 "build and test vehicles, ships and machines with realistic engineering physics",
                 "natural disaster and weather simulation with tornadoes, floods and fire spread",
                 "soft body, cloth, rope and hair physics experiment",
                 "satisfying interactive physics toy: cutting, cleaning, painting, sand and slime",
                 "space, planets, gravity and orbital mechanics simulator"],
    "conventional": ["click to gain strength, rebirth, hatch eggs and collect pets simulator",
                     "tycoon where you buy droppers and earn cash", "roleplay town, dress up and hang out",
                     "anime fighting game with codes and auras", "obby parkour stages"],
}


class Classifier:
    def __init__(self, cfg):
        self.neg = [t.lower() for t in (cfg.get("negative_terms") or NEG_DEFAULT) if t]
        self.model = None
        if cfg["classification"].get("use_embeddings"):
            try:
                from sentence_transformers import SentenceTransformer
                self.model = SentenceTransformer("all-MiniLM-L6-v2", device="cpu")
                self.proto = {k: self.model.encode(v, normalize_embeddings=True) for k, v in PROTOS.items()}
                log.info("embedding model loaded")
            except Exception as e:
                log.info("embeddings unavailable (%s); keyword-only classification", e.__class__.__name__)

    @staticmethod
    def meta_hash(name, desc, genre):
        return hashlib.sha1(f"{name}|{desc}|{genre}".encode("utf-8", "ignore")).hexdigest()[:16]

    def classify(self, name, desc, genre="", context=""):
        name_l = (name or "").lower()
        text = f"{name_l} {(desc or '').lower()[:1500]} {(genre or '').lower()}"
        hits, score = [], 0.0
        for k, w in WEIGHTS.items():
            if re.search(r"\b" + re.escape(k), text):
                score += w * (1.6 if k in name_l else 1.0)
                hits.append(k)
        cat_scores = {}
        for cat, terms in CATS.items():
            n = sum(1 for t in terms if re.search(r"\b" + re.escape(t), text))
            cat_scores[cat] = n
            score += min(n, 5) * 3
            hits += [t for t in terms if t in name_l and t not in hits]
        negs = [t for t in self.neg if re.search(r"\b" + re.escape(t) + r"\b", text)]
        score -= 12 * len(negs)
        if context.startswith("search:"):
            score += 4
        kw = max(0.0, min(100.0, score))
        emb = None
        if self.model is not None:
            v = self.model.encode([f"{name}. {(desc or '')[:500]}"], normalize_embeddings=True)[0]
            r = float((self.proto["relevant"] @ v).max())
            c = float((self.proto["conventional"] @ v).max())
            emb = max(0.0, min(100.0, (r - max(c, 0.15)) * 250 + 50))
            final = 0.55 * kw + 0.45 * emb
        else:
            final = kw
        best = max(cat_scores, key=cat_scores.get)
        if negs and final < 40:
            cat = "Conventional simulator"
        elif final < 20:
            cat = "Irrelevant"
        else:
            cat = best if cat_scores[best] else "Technology-driven"
        reason = []
        if hits:
            reason.append("terms: " + ", ".join(dict.fromkeys(hits[:8])))
        if negs:
            reason.append("penalised: " + ", ".join(negs[:5]))
        if emb is not None:
            reason.append(f"semantic {emb:.0f}")
        return round(final, 1), cat, "; ".join(reason) or "no simulation signals"
