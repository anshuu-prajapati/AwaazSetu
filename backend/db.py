"""SQLite storage for complaints. One table, no ORM.

Duplicate grouping: a new complaint of the same category near an open one
(within DUPLICATE_RADIUS_M, or the same spoken landmark) becomes a child of that
"master" ticket. Officers see one ticket with a report count; status and
escalation changes on the master are copied to every child, so each citizen
still hears updates for their own complaint number.
"""
import math
import os
import sqlite3
from datetime import datetime, timedelta, timezone
from pathlib import Path

DATA_DIR = Path(os.getenv("DATA_DIR") or Path(__file__).parent)  # Docker keeps data on a volume
DATA_DIR.mkdir(parents=True, exist_ok=True)
DB_PATH = DATA_DIR / "awaazsetu.db"
STATUSES = ["Pending", "In Progress", "Resolved"]
LEVELS = ["Ward Officer", "Senior Officer (Zonal)", "Municipal Commissioner"]

ID_OFFSET = 1000  # complaint numbers start at 1001: short and easy to say aloud
DUPLICATE_RADIUS_M = 150
DUPLICATE_WINDOW_DAYS = 30
URGENT_GROUP_SIZE = 5  # this many reports of one problem makes it high urgency

COLUMNS = {  # added to older databases automatically
    "parent_id": "INTEGER",
    "photo_path": "TEXT",
    "photo_verified": "INTEGER",
    "photo_note": "TEXT",
    "escalation_level": "INTEGER NOT NULL DEFAULT 0",
    "escalated_at": "TEXT",
}


def escalate_after() -> timedelta:
    return timedelta(hours=float(os.getenv("ESCALATE_AFTER_HOURS", "72")))


def _now():
    return datetime.now(timezone.utc)


def _conn():
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    return conn


def init_db():
    with _conn() as c:
        c.execute(
            """CREATE TABLE IF NOT EXISTS complaints (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                category TEXT NOT NULL,
                urgency TEXT NOT NULL,
                issue_hi TEXT NOT NULL,
                summary_en TEXT NOT NULL,
                location_text TEXT,
                lat REAL,
                lng REAL,
                transcript TEXT,
                status TEXT NOT NULL DEFAULT 'Pending',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            )"""
        )
        have = {r["name"] for r in c.execute("PRAGMA table_info(complaints)")}
        for name, kind in COLUMNS.items():
            if name not in have:
                c.execute(f"ALTER TABLE complaints ADD COLUMN {name} {kind}")


def _distance_m(lat1, lng1, lat2, lng2):
    r = 6371000
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = p2 - p1, math.radians(lng2 - lng1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(math.sqrt(a))


def _norm(text):
    return " ".join((text or "").lower().replace(",", " ").split())


def _find_master(c, data):
    since = (_now() - timedelta(days=DUPLICATE_WINDOW_DAYS)).isoformat()
    rows = c.execute(
        """SELECT * FROM complaints WHERE parent_id IS NULL AND status != 'Resolved'
           AND category = ? AND created_at >= ? ORDER BY id""",
        (data["category"], since),
    ).fetchall()
    lat, lng, place = data.get("lat"), data.get("lng"), _norm(data.get("location_text"))
    best, best_d = None, None
    for r in rows:
        if lat is not None and r["lat"] is not None:
            d = _distance_m(lat, lng, r["lat"], r["lng"])
            if d <= DUPLICATE_RADIUS_M and (best_d is None or d < best_d):
                best, best_d = r, d
        elif place and _norm(r["location_text"]) and (
            place in _norm(r["location_text"]) or _norm(r["location_text"]) in place
        ):
            best = best or r
    return best


def _group_size(c, master_id):
    return 1 + c.execute("SELECT COUNT(*) FROM complaints WHERE parent_id=?", (master_id,)).fetchone()[0]


def _row(c, r):
    d = dict(r)
    d["complaint_no"] = d["id"] + ID_OFFSET
    master_id = d["parent_id"] or d["id"]
    d["master_no"] = master_id + ID_OFFSET
    d["group_size"] = _group_size(c, master_id)
    d["assigned_to"] = LEVELS[min(d["escalation_level"] or 0, len(LEVELS) - 1)]
    if d["parent_id"] is None and not d["photo_path"]:
        # Show officers a photo from any duplicate report if the first one had none.
        p = c.execute(
            """SELECT photo_path, photo_verified, photo_note FROM complaints
               WHERE parent_id=? AND photo_path IS NOT NULL ORDER BY photo_verified DESC LIMIT 1""",
            (d["id"],),
        ).fetchone()
        if p:
            d.update(dict(p))
    return d


def add_complaint(data: dict, created_at: datetime | None = None) -> dict:
    now = (created_at or _now()).isoformat()
    with _conn() as c:
        master = _find_master(c, data)
        cur = c.execute(
            """INSERT INTO complaints
               (category, urgency, issue_hi, summary_en, location_text, lat, lng, transcript,
                status, created_at, updated_at, parent_id, escalation_level, escalated_at)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (
                data["category"], data["urgency"], data["issue_hi"], data["summary_en"],
                data.get("location_text"), data.get("lat"), data.get("lng"), data.get("transcript"),
                master["status"] if master else "Pending", now, now,
                master["id"] if master else None,
                master["escalation_level"] if master else 0,
                master["escalated_at"] if master else None,
            ),
        )
        if master:
            # Fill in a location the first report lacked, and raise urgency for big groups.
            if master["lat"] is None and data.get("lat") is not None:
                c.execute("UPDATE complaints SET lat=?, lng=? WHERE id=?", (data["lat"], data["lng"], master["id"]))
            if data["urgency"] == "high" or _group_size(c, master["id"]) >= URGENT_GROUP_SIZE:
                c.execute("UPDATE complaints SET urgency='high' WHERE id=? OR parent_id=?", (master["id"], master["id"]))
        row = c.execute("SELECT * FROM complaints WHERE id=?", (cur.lastrowid,)).fetchone()
        return _row(c, row)


def escalate_overdue() -> int:
    """Move unresolved tickets up one level each time they sit too long. Returns how many moved."""
    moved = 0
    now = _now()
    with _conn() as c:
        rows = c.execute(
            "SELECT * FROM complaints WHERE parent_id IS NULL AND status != 'Resolved' AND escalation_level < ?",
            (len(LEVELS) - 1,),
        ).fetchall()
        for r in rows:
            since = datetime.fromisoformat(r["escalated_at"] or r["created_at"])
            steps = int((now - since) / escalate_after())
            if steps >= 1:
                level = min(len(LEVELS) - 1, r["escalation_level"] + steps)
                c.execute(
                    """UPDATE complaints SET escalation_level=?, escalated_at=?, updated_at=?
                       WHERE id=? OR parent_id=?""",
                    (level, now.isoformat(), now.isoformat(), r["id"], r["id"]),
                )
                moved += 1
    return moved


def get_by_numbers(numbers: list[int]) -> list[dict]:
    ids = [n - ID_OFFSET for n in numbers if n > ID_OFFSET]
    if not ids:
        return []
    marks = ",".join("?" * len(ids))
    with _conn() as c:
        rows = c.execute(f"SELECT * FROM complaints WHERE id IN ({marks})", ids).fetchall()
        return [_row(c, r) for r in rows]


def get_one(number: int) -> dict | None:
    rows = get_by_numbers([number])
    return rows[0] if rows else None


def list_tickets() -> list[dict]:
    """Master tickets only (duplicates are folded in), most pressing first."""
    with _conn() as c:
        rows = c.execute("SELECT * FROM complaints WHERE parent_id IS NULL").fetchall()
        out = [_row(c, r) for r in rows]
    rank = {"high": 0, "medium": 1, "low": 2}
    out.sort(key=lambda d: (d["status"] == "Resolved", -d["escalation_level"], rank.get(d["urgency"], 1),
                            -d["group_size"], -d["id"]))
    return out


def map_points() -> list[list[float]]:
    """[lat, lng, weight] for every open report, duplicates included, for the heatmap."""
    with _conn() as c:
        rows = c.execute(
            "SELECT lat, lng, urgency FROM complaints WHERE lat IS NOT NULL AND status != 'Resolved'"
        ).fetchall()
    weight = {"high": 1.0, "medium": 0.6, "low": 0.3}
    return [[r["lat"], r["lng"], weight.get(r["urgency"], 0.6)] for r in rows]


def set_status(number: int, status: str) -> dict | None:
    """Status changes always apply to the whole duplicate group."""
    row = get_one(number)
    if not row:
        return None
    master_id = row["master_no"] - ID_OFFSET
    now = _now().isoformat()
    with _conn() as c:
        c.execute("UPDATE complaints SET status=?, updated_at=? WHERE id=? OR parent_id=?",
                  (status, now, master_id, master_id))
    return get_one(number)


def set_photo(number: int, path: str, verified: bool | None, note: str) -> dict | None:
    with _conn() as c:
        c.execute(
            "UPDATE complaints SET photo_path=?, photo_verified=?, photo_note=? WHERE id=?",
            (path, None if verified is None else int(verified), note, number - ID_OFFSET),
        )
    return get_one(number)


# --- Learning from confirmed complaints --------------------------------------
# Every complaint here was read back and confirmed ("haan") by the citizen, so the
# raw speech-recognition text paired with the final reading is a correct example
# of how people in this area talk. These are fed back into the next parse.

DEMO = "(demo data)"


def recent_examples(limit: int = 8) -> list[dict]:
    with _conn() as c:
        rows = c.execute(
            """SELECT transcript, category, issue_hi, location_text FROM complaints
               WHERE transcript IS NOT NULL AND transcript != '' AND transcript != ?
               ORDER BY id DESC LIMIT ?""",
            (DEMO, limit * 3),
        ).fetchall()
    out, seen = [], set()
    for r in rows:
        key = (r["transcript"], r["category"])
        if key in seen:
            continue
        seen.add(key)
        out.append({"heard": r["transcript"][:200], "category": r["category"],
                    "issue_hi": r["issue_hi"], "place": r["location_text"] or ""})
        if len(out) >= limit:
            break
    return out


def known_places(limit: int = 25) -> list[str]:
    """Most-reported landmarks, used to help speech recognition and understanding of local names."""
    with _conn() as c:
        rows = c.execute(
            """SELECT location_text, COUNT(*) n FROM complaints
               WHERE location_text IS NOT NULL AND TRIM(location_text) != ''
               GROUP BY location_text ORDER BY n DESC LIMIT ?""",
            (limit,),
        ).fetchall()
    return [r["location_text"] for r in rows]
