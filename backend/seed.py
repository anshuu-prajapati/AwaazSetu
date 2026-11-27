"""Fill the database with realistic demo complaints around Lucknow so the map,
duplicate groups and escalation have something to show.

    python seed.py          # adds demo data
    python seed.py --reset  # deletes awaazsetu.db first
"""
import random
import sys
from datetime import datetime, timedelta, timezone

import db

random.seed(7)
NOW = datetime.now(timezone.utc)

# (place, lat, lng, category, urgency, issue_hi, summary_en, reports, days_ago)
HOTSPOTS = [
    ("Aminabad market, near Gadbad Jhala", 26.8489, 80.9288, "Garbage", "high",
     "बाज़ार के पास कई दिन से कचरे का ढेर पड़ा है।",
     "Large garbage pile near Aminabad market has not been collected for several days; foul smell and stray animals.",
     12, 4),
    ("Hazratganj, near GPO", 26.8510, 80.9460, "Streetlight", "medium",
     "जीपीओ के पास की स्ट्रीट लाइट बंद है।",
     "Three streetlights near Hazratganj GPO have not worked for a week; the lane is dark at night.",
     5, 2),
    ("Kapoorthala crossing", 26.8820, 80.9420, "Road", "high",
     "चौराहे पर बड़ा गड्ढा है, स्कूटर फिसल रहे हैं।",
     "Deep pothole at Kapoorthala crossing; two-wheelers have fallen in it.",
     7, 5),
    ("Chowk, Akbari Gate", 26.8690, 80.9120, "Drainage", "high",
     "नाली उफन रही है, गली में गंदा पानी भरा है।",
     "Blocked drain near Akbari Gate overflowing; sewage water standing in the lane.",
     4, 1),
    ("Alambagh, sector C", 26.8150, 80.9050, "Water", "high",
     "तीन दिन से नल में पानी नहीं आया।",
     "No municipal water supply in Alambagh sector C for three days.",
     6, 3),
    ("Indira Nagar, Munshi Pulia", 26.8810, 81.0010, "Garbage", "medium",
     "मुंशी पुलिया के पास कचरा नहीं उठा।",
     "Garbage not collected near Munshi Pulia for two days.",
     3, 2),
    ("Gomti Nagar, Patrakarpuram", 26.8560, 80.9950, "Electricity", "high",
     "बिजली का तार नीचे लटक रहा है, खतरा है।",
     "Electric wire hanging low over the road at Patrakarpuram; risk of electrocution.",
     2, 0),
    ("Aliganj, sector H", 26.8930, 80.9440, "Streetlight", "low",
     "गली की एक लाइट टिमटिमा रही है।",
     "One streetlight flickering in Aliganj sector H.",
     1, 0),
]

SCATTER = ["Garbage", "Road", "Streetlight", "Water", "Drainage"]


def main():
    if "--reset" in sys.argv and db.DB_PATH.exists():
        db.DB_PATH.unlink()
    db.init_db()
    n = 0
    for place, lat, lng, cat, urg, hi, en, reports, days in HOTSPOTS:
        for i in range(reports):
            created = NOW - timedelta(days=days, hours=-i * 3 if days else 0, minutes=i * 7)
            db.add_complaint({
                "category": cat, "urgency": urg, "issue_hi": hi, "summary_en": en,
                "location_text": place,
                "lat": lat + random.uniform(-0.0006, 0.0006), "lng": lng + random.uniform(-0.0006, 0.0006),
                "transcript": "(demo data)",
            }, created_at=created)
            n += 1
    # Scattered single complaints so the heatmap covers the city.
    for _ in range(18):
        cat = random.choice(SCATTER)
        db.add_complaint({
            "category": cat, "urgency": random.choice(["low", "medium", "medium"]),
            "issue_hi": "समस्या दर्ज की गई।", "summary_en": f"{cat} problem reported by a resident.",
            "location_text": "", "lat": 26.85 + random.uniform(-0.05, 0.05), "lng": 80.95 + random.uniform(-0.06, 0.06),
            "transcript": "(demo data)",
        }, created_at=NOW - timedelta(hours=random.randint(1, 60)))
        n += 1
    moved = db.escalate_overdue()
    print(f"Added {n} demo complaints in {len(db.list_tickets())} tickets; {moved} escalated.")


if __name__ == "__main__":
    main()
