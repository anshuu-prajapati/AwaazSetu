"""Turns what the citizen said (Hindi / Hinglish text) into structured complaints.

Speech recognition of accented, noisy Hindi is often wrong, so parse() is given
several guesses of the same sentence (browser speech recognition alternatives +
Whisper), an optional description of a photo the citizen took, recent complaints
that citizens confirmed (so it learns local speech and place names), and any
earlier guesses the citizen rejected. The LLM is chosen in .env:

    LLM_PROVIDER=groq        # or "anthropic"
    LLM_MODEL=openai/gpt-oss-120b
    LLM_API_KEY=...

If no key is set, or the LLM call fails, it falls back to simple keyword rules,
so the demo always works offline.
"""
import base64
import json
import logging
import os
import re

log = logging.getLogger("awaazsetu.ai")

DEFAULT_MODELS = {"groq": "openai/gpt-oss-120b", "anthropic": "claude-opus-5-5"}

CATEGORIES = ["Garbage", "Streetlight", "Water", "Road", "Drainage", "Electricity", "Other"]
CATEGORY_HI = {
    "Garbage": "कचरा", "Streetlight": "स्ट्रीट लाइट", "Water": "पानी", "Road": "सड़क",
    "Drainage": "नाली", "Electricity": "बिजली", "Other": "अन्य",
}

SCHEMA = {
    "type": "object",
    "properties": {
        "understood_hi": {"type": "string"},
        "intent": {"type": "string", "enum": ["new_complaint", "status_check", "letter", "other"]},
        "complaints": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "category": {"type": "string", "enum": CATEGORIES},
                    "urgency": {"type": "string", "enum": ["high", "medium", "low"]},
                    "issue_hi": {"type": "string"},
                    "summary_en": {"type": "string"},
                    "location_text": {"type": "string"},
                },
                "required": ["category", "urgency", "issue_hi", "summary_en", "location_text"],
                "additionalProperties": False,
            },
        },
        "complaint_numbers": {"type": "array", "items": {"type": "integer"}},
        "follow_up_hi": {"type": "string"},
        "reply_hi": {"type": "string"},
    },
    "required": ["understood_hi", "intent", "complaints", "complaint_numbers", "follow_up_hi", "reply_hi"],
    "additionalProperties": False,
}

SYSTEM = """You are AwaazSetu, a patient voice assistant that helps Indian citizens (often elderly, rural or with little schooling) file civic complaints.

You get several speech-recognition GUESSES of the same spoken sentence in Hindi, Hinglish or English. Speech recognition of accented or noisy Hindi is often wrong in a sound-alike way. First reconstruct what the person most likely said:
- Compare the guesses; words that agree are probably right.
- Fix sound-alike errors, e.g. सपाई→सफाई, बेज़ा/भेजा→भेजो, अधिया/बढ़िया (at the start)→भैया, गड्डा→गड्ढा, नल्ली→नाली, लैट→लाइट, कचड़ा→कचरा, बीजली→बिजली.
- Use the photo description, the known local places and the confirmed examples when given.
Write the reconstructed sentence in simple Devanagari in understood_hi.

Decide the intent:
- new_complaint: the person describes a civic problem.
- status_check: the person asks what happened to an earlier complaint ("meri complaint ka kya hua", "status batao"). Put any complaint number they said (4 digits, e.g. 1004) in complaint_numbers.
- letter: the person wants a written letter / application / patra for their complaint ("iska letter bana do", "application likh do"). Put any complaint number they said in complaint_numbers.
- other: greetings or speech you truly cannot connect to any civic problem. Put a short helpful reply in reply_hi.
Be generous: if the person asks for someone to be sent to clean, repair or fix something, that IS a complaint. Prefer a best-guess complaint over "other".

For new_complaint:
- Make ONE complaint per distinct problem. "Kachra nahi utha aur light bhi kharab hai" is two complaints.
- category: Garbage (garbage, cleaning / सफाई, dirt, dead animal), Streetlight, Water, Road (potholes, broken road), Drainage (sewer, blocked drain, waterlogging), Electricity (power cuts, wires), Other.
- If a photo description is given and the speech is unclear, use the photo to decide the problem.
- urgency: high = danger to health or safety (open wires, sewage overflow, no drinking water for days, deep pothole on a main road); medium = ongoing inconvenience; low = minor.
- issue_hi: one short sentence in simple Hindi (Devanagari), like you would say to an elder. It will be read aloud.
- summary_en: one clear English sentence for the government official, including any details given (how long, how many houses, landmark).
- location_text: any place, landmark, street or area the person mentioned, else "".

follow_up_hi: ask ONE short, specific question in simple Hindi (Devanagari) only if something essential is missing:
- you cannot even guess the problem: name your best guess in the question ("क्या आप गली की सफाई की बात कर रहे हैं?"), never a vague "समस्या बताइए";
- no location was mentioned AND the context says GPS is not available: ask only for the place ("यह किस मोहल्ले में, किस जगह के पास है?").
If both are missing, ask both in one short question. If GPS is available, never ask for the location. Otherwise follow_up_hi must be "".
If the citizen rejected earlier guesses, do NOT return the same complaint again. Either find a clearly different reading, or, if you still can only think of the rejected reading, return no complaints, intent "new_complaint" and a follow_up_hi asking what exactly is wrong ("माफ़ कीजिए, सफाई की बात नहीं है तो क्या परेशानी है?").
Keep every Hindi sentence short and simple. Never use English words in Hindi fields unless they are common in speech (light, complaint)."""


def _settings():
    provider = os.getenv("LLM_PROVIDER", "groq").strip().lower()
    key = os.getenv("LLM_API_KEY", "").strip()
    model = os.getenv("LLM_MODEL", "").strip() or DEFAULT_MODELS.get(provider, "")
    return provider, key, model


def _groq(key):
    from groq import Groq
    return Groq(api_key=key, timeout=30)


def _build_prompt(guesses, has_gps, photo_hint, rejected, examples, places) -> str:
    parts = [f"Context: {'GPS location is available.' if has_gps else 'GPS is NOT available.'}"]
    parts.append("Speech-recognition guesses of what the citizen said (same sentence, may be wrong):")
    parts += [f"{i}. {g}" for i, g in enumerate(guesses, 1)] or ["(no speech, only a photo)"]
    if photo_hint:
        parts.append(f"The citizen also took a photo. It shows: {photo_hint}")
    if rejected:
        parts.append("Earlier guesses the citizen said were WRONG: " + " | ".join(rejected))
    if places:
        parts.append("Places often mentioned in this area: " + ", ".join(places))
    if examples:
        parts.append("Recent complaints citizens confirmed (heard text -> correct reading):")
        parts += [f'- "{e["heard"]}" -> {e["category"]}: {e["issue_hi"]}' + (f' @ {e["place"]}' if e["place"] else "")
                  for e in examples]
    return "\n".join(parts)


def parse(text: str, has_gps: bool, alternatives=None, photo_hint: str = "", rejected=None,
          examples=None, places=None) -> dict:
    guesses = []
    for g in [text, *(alternatives or [])]:
        g = (g or "").strip()
        if g and g not in guesses:
            guesses.append(g)
    provider, key, model = _settings()
    if key:
        try:
            user = _build_prompt(guesses, has_gps, photo_hint, rejected or [], examples or [], places or [])
            if provider == "anthropic":
                out = _call_anthropic(key, model, user)
            else:
                out = _call_groq(key, model, user)
            return _drop_rejected(_clean(out, provider), rejected or [])
        except Exception:  # never break the voice flow; fall back to rules
            log.exception("%s parse failed, using keyword rules", provider)
    return _parse_with_rules(" ".join(guesses + [photo_hint or ""]), has_gps, shown=guesses[0] if guesses else "")


def _call_groq(key: str, model: str, user: str) -> dict:
    response = _groq(key).chat.completions.create(
        model=model,
        messages=[{"role": "system", "content": SYSTEM}, {"role": "user", "content": user}],
        response_format={
            "type": "json_schema",
            "json_schema": {"name": "complaint_parse", "schema": SCHEMA, "strict": True},
        },
        temperature=0.2,
        max_completion_tokens=2000,
    )
    return json.loads(response.choices[0].message.content)


def _call_anthropic(key: str, model: str, user: str) -> dict:
    import anthropic

    client = anthropic.Anthropic(api_key=key)
    response = client.beta.messages.create(
        model=model,
        max_tokens=4000,
        betas=["server-side-fallback-2026-07-01"],
        fallbacks="default",
        output_config={"effort": "low", "format": {"type": "json_schema", "schema": SCHEMA}},
        system=SYSTEM,
        messages=[{"role": "user", "content": user}],
    )
    if response.stop_reason == "refusal":
        raise RuntimeError("model refused")
    return json.loads(next(b.text for b in response.content if b.type == "text"))


def _drop_rejected(result: dict, rejected: list[str]) -> dict:
    """Never read back a reading the citizen already said "ना" to; ask what is wrong instead."""
    from difflib import SequenceMatcher

    norm = lambda s: re.sub(r"[\s।.,!?]", "", s or "")
    same = lambda a, b: SequenceMatcher(None, norm(a), norm(b)).ratio() > 0.6
    if rejected and result["complaints"] and all(any(same(c["issue_hi"], r) for r in rejected) for c in result["complaints"]):
        result["complaints"] = []
        result["intent"] = "new_complaint"
        result["follow_up_hi"] = "माफ़ कीजिए, शायद मैं गलत समझा। आप किस परेशानी की बात कर रहे हैं, थोड़ा और बताइए।"
    return result


def _clean(out: dict, source: str) -> dict:
    """Guard against fields a model left out or filled with unexpected values."""
    complaints = []
    for c in out.get("complaints") or []:
        cat = c.get("category") if c.get("category") in CATEGORIES else "Other"
        complaints.append({
            "category": cat,
            "category_hi": CATEGORY_HI[cat],
            "urgency": c.get("urgency") if c.get("urgency") in ("high", "medium", "low") else "medium",
            "issue_hi": c.get("issue_hi") or "",
            "summary_en": c.get("summary_en") or "",
            "location_text": c.get("location_text") or "",
        })
    intent = out.get("intent") if out.get("intent") in ("new_complaint", "status_check", "letter", "other") else "other"
    numbers = [int(n) for n in out.get("complaint_numbers") or [] if str(n).isdigit()]
    return {
        "understood_hi": (out.get("understood_hi") or "").strip(),
        "intent": intent, "complaints": complaints, "complaint_numbers": numbers,
        "follow_up_hi": out.get("follow_up_hi") or "", "reply_hi": out.get("reply_hi") or "",
        "source": source,
    }


# --- Keyword fallback -------------------------------------------------------

KEYWORDS = {
    "Garbage": ["kachra", "kachara", "kooda", "kuda", "garbage", "safai", "gandagi", "कचरा", "कचड़ा", "कचरे",
                "कूड़ा", "कूड़ा", "सफाई", "सफ़ाई", "सपाई", "गंदगी", "garbage pile", "trash"],
    "Streetlight": ["street light", "streetlight", "light", "batti", "lamp", "लाइट", "बत्ती"],
    "Water": ["paani", "pani", "water", "nal", "tanker", "पानी", "नल", "टैंकर"],
    "Road": ["gaddha", "gadda", "sadak", "road", "pothole", "गड्ढा", "गड्ढे", "सड़क", "रोड"],
    "Drainage": ["naali", "nali", "drain", "gutter", "sewer", "नाली", "गटर", "सीवर"],
    "Electricity": ["bijli", "current", "power", "wire", "बिजली", "तार", "करंट"],
}
URGENT = ["khatra", "danger", "current lag", "bachche", "accident", "kai din", "hafte",
          "खतरा", "करंट", "बच्चे", "दुर्घटना", "कई दिन", "हफ्ते"]
STATUS = ["kya hua", "status", "sthiti", "update", "क्या हुआ", "स्टेटस", "स्थिति"]
LETTER = ["letter", "patra", "application", "chitthi", "पत्र", "लेटर", "एप्लीकेशन", "चिट्ठी", "आवेदन"]
ISSUE_HI = {
    "Garbage": "कचरा नहीं उठाया गया है।", "Streetlight": "स्ट्रीट लाइट खराब है।",
    "Water": "पानी की समस्या है।", "Road": "सड़क खराब है या गड्ढा है।",
    "Drainage": "नाली की समस्या है।", "Electricity": "बिजली की समस्या है।",
}
SUMMARY_EN = {
    "Garbage": "Garbage not collected.", "Streetlight": "Streetlight not working.",
    "Water": "Water supply problem.", "Road": "Damaged road / pothole.",
    "Drainage": "Drainage or sewer problem.", "Electricity": "Electricity problem.",
}


def _parse_with_rules(text: str, has_gps: bool, shown: str = "") -> dict:
    """text = all speech guesses (+ photo description) joined; shown = the main guess."""
    t = text.lower()
    shown = shown or text
    numbers = [int(n) for n in re.findall(r"\b(1\d{3,5})\b", t)]
    base = {"understood_hi": "", "complaints": [], "complaint_numbers": numbers, "follow_up_hi": "",
            "reply_hi": "", "source": "rules"}

    if any(k in t for k in LETTER):
        return {**base, "intent": "letter"}
    if any(k in t for k in STATUS) or (numbers and "complaint" in t):
        return {**base, "intent": "status_check"}

    found = [cat for cat, words in KEYWORDS.items() if any(w in t for w in words)]
    # "bijli" and "light" overlap: prefer Streetlight when "street"/"khamba" is said.
    if "Streetlight" in found and "Electricity" in found:
        found.remove("Electricity" if re.search(r"street|khamb|खंभ", t) else "Streetlight")
    if not found:
        return {**base, "intent": "other",
                "reply_hi": "माफ़ कीजिए, समझ नहीं आया। कृपया अपनी समस्या फिर से बताइए।"}

    urgency = "high" if any(k in t for k in URGENT) else "medium"
    complaints = [{
        "category": cat, "category_hi": CATEGORY_HI[cat], "urgency": urgency,
        "issue_hi": ISSUE_HI[cat], "summary_en": f"{SUMMARY_EN[cat]} Citizen said: \"{shown}\"",
        "location_text": "",
    } for cat in found]
    follow = "" if has_gps else "यह समस्या किस जगह पर है? मोहल्ला या कोई पास की जगह बताइए।"
    return {**base, "intent": "new_complaint", "complaints": complaints, "follow_up_hi": follow}


# --- Low-bandwidth speech-to-text (small Opus uploads -> Whisper on Groq) ----

def transcribe(audio: bytes, filename: str, places=None) -> str:
    """Whisper (full large-v3: slower than turbo but noticeably better on accented Hindi).
    The prompt primes it with civic words and local place names learned from past complaints."""
    provider, key, _ = _settings()
    if provider != "groq" or not key:
        raise RuntimeError("server speech-to-text needs LLM_PROVIDER=groq and LLM_API_KEY")
    hint = "भैया, नगर निगम शिकायत: कचरा, सफाई, नाली, पानी, नल, स्ट्रीट लाइट, सड़क, गड्ढा, बिजली, तार। जल्दी किसी को भेजो।"
    if places:
        hint += " जगहें: " + ", ".join(places[:12]) + "।"
    result = _groq(key).audio.transcriptions.create(
        file=(filename, audio),
        model=os.getenv("STT_MODEL", "whisper-large-v3"),
        language="hi",
        prompt=hint,
        response_format="json",
        temperature=0.0,
    )
    text = (result.text or "").strip()
    # Whisper's well-known output for silence or noise; treat as "nothing heard".
    if re.fullmatch(r"[\s।.!]*(धन्यवाद|शुक्रिया|thank you|thanks for watching|सब्सक्राइब.*|subscribe.*)?[\s।.!]*", text, re.I):
        return ""
    if text.strip("।. ") and text.strip("।. ") in hint:  # it just echoed the priming prompt
        return ""
    return text


# --- Photo first: what problem does this photo show? ------------------------

DESCRIBE_PROMPT = """A citizen photographed a civic problem in their area to report it to the municipality.
Reply with JSON only, no other text:
{"category": one of "Garbage","Streetlight","Water","Road","Drainage","Electricity","Other",
 "seen_en": "<what the photo shows, max 20 words, mention the civic problem>",
 "note_hi": "<one short simple Hindi (Devanagari) sentence telling the citizen what you see, e.g. 'फोटो में सड़क पर कचरे का ढेर दिख रहा है।'>"}"""


def describe_photo(image_jpeg: bytes) -> dict:
    provider, key, _ = _settings()
    empty = {"category": "", "seen_en": "", "note_hi": "फोटो मिल गई।"}
    if provider != "groq" or not key:
        return empty
    try:
        url = "data:image/jpeg;base64," + base64.b64encode(image_jpeg).decode()
        response = _groq(key).chat.completions.create(
            model=os.getenv("LLM_VISION_MODEL", "qwen/qwen3.8-27b"),
            messages=[{"role": "user", "content": [
                {"type": "text", "text": DESCRIBE_PROMPT},
                {"type": "image_url", "image_url": {"url": url}},
            ]}],
            max_completion_tokens=1500,
            temperature=0.1,
        )
        out = json.loads(re.search(r"\{.*\}", response.choices[0].message.content or "", re.S).group(0))
        cat = out.get("category") if out.get("category") in CATEGORIES else "Other"
        return {"category": cat, "seen_en": str(out.get("seen_en", "")).strip(),
                "note_hi": str(out.get("note_hi", "")).strip() or empty["note_hi"]}
    except Exception:
        log.exception("photo describe failed")
        return empty


# --- Photo check: does the photo actually show the complaint? -------------

PHOTO_PROMPT = """A citizen filed this civic complaint: "{summary}" (category: {category}).
They attached the photo. Does the photo plausibly show this problem (for example an actual garbage pile for a garbage complaint)?
Reply with JSON only, no other text:
{{"matches": true or false, "seen_en": "<what the photo shows, max 15 words>", "note_hi": "<one short simple Hindi (Devanagari) sentence telling the citizen what you see>"}}"""


def check_photo(image_jpeg: bytes, category: str, summary: str) -> tuple[bool | None, str, str]:
    """Returns (matches or None if unchecked, English note for officers, Hindi sentence for the citizen)."""
    provider, key, _ = _settings()
    if provider != "groq" or not key:
        return None, "Photo not checked (no vision model configured).", "फोटो मिल गई, धन्यवाद।"
    try:
        url = "data:image/jpeg;base64," + base64.b64encode(image_jpeg).decode()
        response = _groq(key).chat.completions.create(
            model=os.getenv("LLM_VISION_MODEL", "qwen/qwen3.8-27b"),
            messages=[{"role": "user", "content": [
                {"type": "text", "text": PHOTO_PROMPT.format(summary=summary, category=category)},
                {"type": "image_url", "image_url": {"url": url}},
            ]}],
            max_completion_tokens=1500,
            temperature=0.1,
        )
        text = response.choices[0].message.content or ""
        out = json.loads(re.search(r"\{.*\}", text, re.S).group(0))
        matches = bool(out.get("matches"))
        seen = str(out.get("seen_en", "")).strip()
        note_hi = str(out.get("note_hi", "")).strip()
        en = f"{'Matches' if matches else 'Does NOT match'} complaint. Photo shows: {seen}"
        return matches, en, note_hi
    except Exception:
        log.exception("photo check failed")
        return None, "Photo not checked (vision model error).", "फोटो मिल गई, धन्यवाद।"


# --- Formal English letter to the municipal office -------------------------

LETTER_SYSTEM = """You write formal complaint letters (applications) in English for Indian citizens to submit at their municipal office.
Use ONLY the facts given. Never invent names, phone numbers, addresses, dates of events or ward numbers.
Format exactly:
To,
The {officer},
Municipal Corporation

Date: <date given>

Subject: <short subject naming the problem and place>

Respected Sir/Madam,

<2 short paragraphs: the problem with all given details and location; a polite request for action within a reasonable time, citing the complaint number and, if given, how many residents reported it>

Thanking you,

Yours faithfully,
Name: ____________________
Address: __________________
Phone: ____________________
Signature: ________________

Plain text only, no markdown."""


def write_letter(c: dict) -> str:
    from datetime import date

    officer = c.get("assigned_to") or "Ward Officer"
    facts = {
        "complaint_number": c["complaint_no"],
        "category": c["category"],
        "urgency": c["urgency"],
        "summary": c["summary_en"],
        "citizen_words": c.get("transcript") or "",
        "place_mentioned": c.get("location_text") or "",
        "gps": f"{c['lat']:.5f}, {c['lng']:.5f}" if c.get("lat") is not None else "",
        "filed_on": c["created_at"][:10],
        "residents_reporting_same_problem": c.get("group_size", 1),
        "date": date.today().strftime("%d %B %Y"),
    }
    provider, key, model = _settings()
    if key:
        try:
            system = LETTER_SYSTEM.replace("{officer}", officer)
            user = "Facts:\n" + json.dumps(facts, ensure_ascii=False, indent=1)
            if provider == "anthropic":
                import anthropic
                r = anthropic.Anthropic(api_key=key).messages.create(
                    model=model, max_tokens=4000, output_config={"effort": "low"},
                    system=system, messages=[{"role": "user", "content": user}],
                )
                text = next(b.text for b in r.content if b.type == "text")
            else:
                r = _groq(key).chat.completions.create(
                    model=model, temperature=0.3, max_completion_tokens=2000,
                    messages=[{"role": "system", "content": system}, {"role": "user", "content": user}],
                )
                text = r.choices[0].message.content
            if text and "Subject" in text:
                return text.strip()
        except Exception:
            log.exception("letter generation failed, using template")
    return _letter_template(facts, officer)


def _letter_template(f: dict, officer: str) -> str:
    place = f["place_mentioned"] or "my locality"
    gps = f" (GPS: {f['gps']})" if f["gps"] else ""
    others = (f" A total of {f['residents_reporting_same_problem']} residents have reported this same problem."
              if f["residents_reporting_same_problem"] > 1 else "")
    return f"""To,
The {officer},
Municipal Corporation

Date: {f['date']}

Subject: Complaint regarding {f['category'].lower()} problem at {place}

Respected Sir/Madam,

I wish to bring to your notice the following problem: {f['summary']} The location is {place}{gps}. This was registered with AwaazSetu on {f['filed_on']} as complaint number {f['complaint_number']}.{others}

I kindly request you to take the necessary action at the earliest and resolve this problem.

Thanking you,

Yours faithfully,
Name: ____________________
Address: __________________
Phone: ____________________
Signature: ________________"""
