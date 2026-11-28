"""AwaazSetu API. Run: uvicorn main:app --reload --port 8000"""
import hmac
import os
import time
import uuid
from collections import defaultdict, deque
from pathlib import Path

from dotenv import load_dotenv

load_dotenv(Path(__file__).parent / ".env")

from fastapi import FastAPI, File, Header, HTTPException, Request, UploadFile  # noqa: E402
from fastapi.responses import JSONResponse  # noqa: E402
from fastapi.middleware.cors import CORSMiddleware  # noqa: E402
from fastapi.staticfiles import StaticFiles  # noqa: E402
from pydantic import BaseModel  # noqa: E402

import ai  # noqa: E402
import db  # noqa: E402

UPLOADS = db.DATA_DIR / "uploads"
UPLOADS.mkdir(parents=True, exist_ok=True)
MAX_AUDIO = 2 * 1024 * 1024  # 16 kbps Opus is ~2 KB/s, so this is far more than enough
MAX_PHOTO = 3 * 1024 * 1024  # the app compresses photos to ~50-150 KB before upload

app = FastAPI(title="AwaazSetu")
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])
db.init_db()

# Paid AI calls are limited per device (IP) so a public deployment cannot burn the API key.
AI_PATHS = ("/api/parse", "/api/transcribe", "/api/photo", "/api/letter")
AI_LIMIT = int(os.getenv("AI_REQUESTS_PER_10_MIN", "60"))
_hits: dict[str, deque] = defaultdict(deque)


@app.middleware("http")
async def limit_ai_calls(request: Request, call_next):
    path = request.url.path
    if request.method == "POST" and (path.startswith(AI_PATHS) or path.endswith("/photo")) or path.startswith("/api/letter"):
        ip = request.client.host if request.client else "?"
        now, q = time.monotonic(), _hits[ip]
        while q and now - q[0] > 600:
            q.popleft()
        if len(q) >= AI_LIMIT:
            return JSONResponse({"detail": "too many requests, try again in a few minutes"}, status_code=429)
        q.append(now)
    return await call_next(request)


class ParseIn(BaseModel):
    text: str = ""
    alternatives: list[str] = []  # other speech-recognition guesses of the same sentence
    photo_hint: str = ""          # what the citizen's photo shows (from /api/photo/describe)
    rejected: list[str] = []      # earlier readings the citizen said were wrong
    has_gps: bool = False


class ComplaintIn(BaseModel):
    category: str
    urgency: str
    issue_hi: str
    summary_en: str
    location_text: str = ""
    lat: float | None = None
    lng: float | None = None
    transcript: str = ""


class StatusIn(BaseModel):
    numbers: list[int]


class StatusUpdate(BaseModel):
    status: str


@app.get("/api/context")
def context():
    """Local hints for on-device understanding: confirmed examples and common place names (no personal data)."""
    return {"examples": db.recent_examples(8), "places": db.known_places(25)}


@app.get("/api/health")
def health():
    """The app runs without an AI key (keyword rules, letter template); this tells the UI which mode it is in."""
    provider, key, model = ai._settings()
    return {"ok": True, "ai": bool(key), "provider": provider if key else None, "model": model if key else None}


@app.post("/api/transcribe")
async def transcribe(audio: UploadFile = File(...)):
    data = await audio.read()
    if not data or len(data) > MAX_AUDIO:
        raise HTTPException(400, "audio missing or too large")
    try:
        return {"text": ai.transcribe(data, audio.filename or "speech.webm", places=db.known_places(12))}
    except Exception as e:
        raise HTTPException(503, f"speech-to-text unavailable: {e}")


@app.post("/api/parse")
def parse(body: ParseIn):
    if not (body.text.strip() or any(a.strip() for a in body.alternatives) or body.photo_hint.strip()):
        raise HTTPException(400, "nothing to understand")
    return ai.parse(
        body.text, body.has_gps, alternatives=body.alternatives[:8], photo_hint=body.photo_hint,
        rejected=body.rejected[:5], examples=db.recent_examples(8), places=db.known_places(25),
    )


@app.post("/api/photo/describe")
async def describe_photo(photo: UploadFile = File(...)):
    """Photo taken before the complaint is filed: say what it shows, to help understand the speech."""
    data = await photo.read()
    if not data or len(data) > MAX_PHOTO:
        raise HTTPException(400, "photo missing or too large")
    return ai.describe_photo(data)


@app.post("/api/complaint")
def create_complaint(body: ComplaintIn):
    if body.category not in ai.CATEGORIES:
        body.category = "Other"
    if body.urgency not in ("high", "medium", "low"):
        body.urgency = "medium"
    return db.add_complaint(body.model_dump())


@app.post("/api/complaint/{number}/photo")
async def add_photo(number: int, photo: UploadFile = File(...)):
    row = db.get_one(number)
    if not row:
        raise HTTPException(404, "complaint not found")
    data = await photo.read()
    if not data or len(data) > MAX_PHOTO:
        raise HTTPException(400, "photo missing or too large")
    name = f"{number}-{uuid.uuid4().hex[:8]}.jpg"
    (UPLOADS / name).write_bytes(data)
    matches, note_en, note_hi = ai.check_photo(data, row["category"], row["summary_en"])
    updated = db.set_photo(number, f"/uploads/{name}", matches, note_en)
    return {**updated, "photo_note_hi": note_hi}


@app.post("/api/status")
def status(body: StatusIn):
    db.escalate_overdue()
    return db.get_by_numbers(body.numbers)


@app.get("/api/letter/{number}")
def letter(number: int):
    row = db.get_one(number)
    if not row:
        raise HTTPException(404, "complaint not found")
    if row["master_no"] != number:  # a duplicate report: borrow the place details from the main ticket
        master = db.get_one(row["master_no"]) or {}
        for k in ("location_text", "lat", "lng"):
            if not row.get(k) and master.get(k):
                row[k] = master[k]
    return {"complaint_no": number, "letter": ai.write_letter(row)}


@app.get("/api/admin")
def admin_list():
    db.escalate_overdue()
    return {"tickets": db.list_tickets(), "points": db.map_points(), "levels": db.LEVELS}


@app.patch("/api/admin/{number}")
def admin_update(number: int, body: StatusUpdate, x_admin_token: str = Header(default="")):
    token = os.getenv("ADMIN_TOKEN", "")
    if token and not hmac.compare_digest(x_admin_token, token):
        raise HTTPException(401, "officer key required")
    if body.status not in db.STATUSES:
        raise HTTPException(400, f"status must be one of {db.STATUSES}")
    row = db.set_status(number, body.status)
    if not row:
        raise HTTPException(404, "complaint not found")
    return row


app.mount("/uploads", StaticFiles(directory=UPLOADS), name="uploads")

# Serve the built frontend (npm run build) from the same server for demos.
dist = Path(__file__).parent.parent / "frontend" / "dist"
if dist.exists():
    app.mount("/", StaticFiles(directory=dist, html=True), name="frontend")
