"""Where things live. The code is read-only; everything written goes under HOME.

Deeproject sets GAME_HUNTER_HOME to a folder in its own data directory. Without
it the two are the same folder, which is how the standalone version ran.
"""
import json, os
from pathlib import Path

CODE = Path(__file__).resolve().parents[1]
HOME = Path(os.getenv("GAME_HUNTER_HOME") or CODE)
DATA = HOME / "data"
LOGS = HOME / "logs"


def config_file():
    """Your own copy wins over the one that ships."""
    own = HOME / "config.yaml"
    return own if own.exists() else CODE / "config.yaml"


def profile():
    """Whose games these are. Private, so it is kept out of the repository."""
    try:
        return json.loads((HOME / "profile.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
