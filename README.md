# AwaazSetu — आवाज़सेतु

A voice-first civic complaint assistant. Tap one big button, say the problem in Hindi or Hinglish, and get a complaint number spoken back. No reading or typing needed.

**Live:** https://awaazsetu.anshu.tech · officer desk: https://awaazsetu.anshu.tech/#admin
**Also on GitHub Pages:** https://anshuu-prajapati.github.io/AwaazSetu/ (same app, talks to the API above)

## Quick start with Docker

```bash
docker compose up --build
```

Open http://localhost:8000 for the citizen app and http://localhost:8000/#admin for the officer desk (with demo complaints on the map).

No keys or `.env` file are needed to start. Without an AI key the app runs in **basic mode**: keyword-based understanding, template letters, photos saved without the AI check, and a small "AI key not set" note on screen. For full AI, copy `.env.example` to `.env`, set `LLM_API_KEY` (a Groq key), and run the command again. Data is kept in the `awaazsetu-data` Docker volume.

The microphone and GPS work on `localhost` in Chrome; from another device you need HTTPS.

## How it works

```
Tap mic → speak → GPS added → AI parses → asks if anything is missing
→ confirm "haan" → complaint number spoken → later: "complaint ka kya hua?" → status spoken
```

| Piece | Tech |
|---|---|
| Speech → text | Browser Web Speech API (`hi-IN`), Chrome or Edge |
| Understanding | Groq (`openai/gpt-oss-120b`) with strict JSON-schema output; set `LLM_PROVIDER=anthropic` to use Claude instead. Without an API key it uses keyword rules. |
| Text → speech | Browser `speechSynthesis` (`hi-IN`, slowed to 0.85×) |
| Backend | FastAPI + SQLite |
| Frontend | React + Vite |

## Run it

**Backend** (terminal 1)

```bash
cd backend
python -m venv .venv
.venv\Scripts\activate          # macOS/Linux: source .venv/bin/activate
pip install -r requirements.txt
copy .env.example .env          # then put your LLM_API_KEY in .env
uvicorn main:app --reload --port 8000   # in a OneDrive folder, set WATCHFILES_FORCE_POLLING=true or restart after edits
```

**Frontend** (terminal 2)

```bash
cd frontend
npm install
npm run dev
```

- Citizen app: http://localhost:5173
- Officer dashboard: http://localhost:5173/#admin

To serve everything from one port for a demo, run `npm run build` in `frontend/` and open http://localhost:8000.

## Try saying

- "हमारी गली में तीन दिन से कचरा नहीं उठा और स्ट्रीट लाइट भी खराब है" → two complaints
- "Gandhi chowk ke paas bada gaddha hai, kal ek scooter gir gaya" → Road, high urgency
- "Meri complaint ka kya hua?" → status of the complaints filed from this phone
- "Complaint number 1001 ka status batao"

## API

| Method | Route | Does |
|---|---|---|
| POST | `/api/parse` | `{text, has_gps}` → intent, complaints (category, urgency, Hindi + English summary, location), follow-up question |
| POST | `/api/complaint` | Saves one complaint, returns its number (starts at 1001) |
| POST | `/api/status` | `{numbers: [1001]}` → current status |
| GET | `/api/admin` | All complaints, open + urgent first |
| PATCH | `/api/admin/{number}` | `{status: "Pending" | "In Progress" | "Resolved"}` |

## Notes

- **Use Chrome on localhost or HTTPS.** Browsers block the microphone and GPS on plain `http://` from another device. To test on a phone, use a tunnel such as `ngrok http 5173` or deploy with HTTPS.
- Complaint numbers are remembered on the citizen's device, so "meri complaint ka kya hua" works without a login. When an officer changes a status, the app shows and reads out the update next time it is opened.
- Anyone can view the officer desk. Changing a status needs the officer key when `ADMIN_TOKEN` is set in `backend/.env`; the desk asks for it once and remembers it on that browser.

## Extra features

| Feature | How it works |
|---|---|
| Photo + voice | After filing, tap 📷. The photo is shrunk to ~50–150 KB on the phone, and a vision model (`LLM_VISION_MODEL`) checks it shows the problem. The citizen hears what it saw; officers see ✅ or ⚠️. |
| Duplicate grouping | Same category within 150 m (or the same spoken landmark) joins an open ticket. The citizen hears "आपको मिलाकर 12 लोग…". Officers see one ticket with 👥 12, and 5+ reports make it high urgency. |
| Map dashboard | `/#admin` opens on a Leaflet heatmap of every open report, with a circle per ticket sized by report count. |
| Auto-escalation | Unresolved after `ESCALATE_AFTER_HOURS` (default 72): Ward Officer → Senior Officer (Zonal) → Municipal Commissioner. The citizen is told by voice. |
| Proactive voice updates | The app checks every 30 s and speaks status or escalation changes on its own (after the first tap, as browsers require). |
| Formal letter | Say "iska letter bana do" or tap 📄 to get a printable English application at `/#letter/<number>`. |
| Low-bandwidth mode | 🐢 toggle (auto-on for 2G/3G or Data Saver): records 16 kbps Opus (~2 KB/s), transcribes with Whisper on the server, smaller photos, slower polling. |
| "Phir se boliye" | Say "phir se boliye" or "dobara" while the app is waiting for an answer, and it repeats the question. |

**Demo data:** `python seed.py --reset` (in `backend/`) fills the map with 58 reports around Lucknow, including a 12-person garbage group and escalated tickets.

## Listening and understanding

| What | How |
|---|---|
| Two ears | While the browser recogniser listens (up to 5 guesses, words shown live), the app also records a small Opus clip and Whisper large-v3 transcribes it on the server. All guesses go to the AI together. If either recogniser fails, the other is used. |
| Fixing sound-alike errors | The AI reconstructs what was most likely said (सपाई→सफाई, बेज़ा→भेजो, अधिया→भैया…) and shows it as **"मैंने समझा: …"** so the person can check it. |
| Best guess over vague questions | It files a best-guess complaint and only asks one specific follow-up ("क्या आप गली की सफाई की बात कर रहे हैं?"), and never asks for the place when GPS is on. |
| Second chance | If the person says **ना**, the app apologises, asks them to say it once more, and never reads back a rejected reading again. |
| Learns from confirmed complaints | Every complaint confirmed with "हाँ" pairs what was heard with what was meant. The 8 most recent are given to the AI as examples, and the most-reported local places are given to both Whisper and the AI, so local words and landmarks are recognised better over time. |
| Photo with the complaint | "फोटो से बताइए" on the home screen or "फोटो जोड़िए" during the conversation. A vision model describes the photo, which helps when the speech is unclear (a photo alone is enough to file). After filing, the photo is attached to the matching complaint. |

## Deploy

Every push to `main` runs [.github/workflows/deploy.yml](.github/workflows/deploy.yml), which deploys two copies:

| Target | What happens |
|---|---|
| EC2 server (`awaazsetu.anshu.tech`) | Builds the app, copies `backend/` and `frontend/dist/` to `/opt/awaazsetu` with rsync, installs requirements with `uv`, restarts the `awaazsetu` systemd service (uvicorn on `127.0.0.1:8030`), and checks the API answers. Caddy serves it over HTTPS. |
| GitHub Pages | Builds with `VITE_BASE=./` and `VITE_API_BASE=https://awaazsetu.anshu.tech`, then publishes `frontend/dist`. |

`backend/.env`, the SQLite database and uploaded photos stay only on the server; the deploy never overwrites them.

AI endpoints are limited per device (IP) to `AI_REQUESTS_PER_10_MIN` (default 60) so a public deployment cannot use up the API key.

Repository secrets used: `DEPLOY_SSH_KEY` (a deploy-only key in the server's `authorized_keys`), `DEPLOY_HOST`, `DEPLOY_USER`.

Building for another host: `VITE_API_BASE=https://your-api npm run build` points the app at a different backend; leave it empty to call the same origin.
