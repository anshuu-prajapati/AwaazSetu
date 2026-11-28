// Hybrid AI for AwaazSetu: understand the citizen's complaint ON THE DEVICE with
// Gemini Nano (Chrome's built-in model) through Firebase AI Logic, and fall back
// to Gemini in the cloud when the device has no local model.
//
// Why hybrid matters here: many citizens are on slow or patchy mobile data.
// On-device understanding is instant, keeps their words on the phone/PC, and
// keeps working when the network is bad. The cloud fallback means people on
// older phones still get the same help.
//
// Firebase products used: AI Logic (hybrid inference), App Check (required by
// AI Logic, protects the Gemini quota) and Remote Config (switch inference mode
// or cloud model without a redeploy).

import { initializeApp } from 'firebase/app'
import { initializeAppCheck, ReCaptchaEnterpriseProvider } from 'firebase/app-check'
import { getAI, getGenerativeModel, GoogleAIBackend, InferenceMode, InferenceSource } from 'firebase/ai'
import { getRemoteConfig, fetchAndActivate, getValue } from 'firebase/remote-config'

const env = import.meta.env
const firebaseConfig = {
  apiKey: env.VITE_FIREBASE_API_KEY,
  authDomain: env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: env.VITE_FIREBASE_PROJECT_ID,
  storageBucket: env.VITE_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: env.VITE_FIREBASE_MESSAGING_SENDER_ID,
  appId: env.VITE_FIREBASE_APP_ID,
}

/** True when the Firebase web config was provided at build time. */
export const hybridEnabled = Boolean(firebaseConfig.apiKey && firebaseConfig.appId && firebaseConfig.projectId)

export const CATEGORIES = ['Garbage', 'Streetlight', 'Water', 'Road', 'Drainage', 'Electricity', 'Other']
const CATEGORY_HI = {
  Garbage: 'कचरा', Streetlight: 'स्ट्रीट लाइट', Water: 'पानी', Road: 'सड़क',
  Drainage: 'नाली', Electricity: 'बिजली', Other: 'अन्य',
}

// Same JSON schema the server uses (backend/ai.py SCHEMA). It is passed to
// Gemini Nano as a responseConstraint and to cloud Gemini as responseJsonSchema,
// so both paths return exactly the same shape.
export const SCHEMA = {
  type: 'object',
  properties: {
    understood_hi: { type: 'string' },
    intent: { type: 'string', enum: ['new_complaint', 'status_check', 'letter', 'other'] },
    complaints: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          category: { type: 'string', enum: CATEGORIES },
          urgency: { type: 'string', enum: ['high', 'medium', 'low'] },
          issue_hi: { type: 'string' },
          summary_en: { type: 'string' },
          location_text: { type: 'string' },
        },
        required: ['category', 'urgency', 'issue_hi', 'summary_en', 'location_text'],
        additionalProperties: false,
      },
    },
    complaint_numbers: { type: 'array', items: { type: 'integer' } },
    follow_up_hi: { type: 'string' },
    reply_hi: { type: 'string' },
  },
  required: ['understood_hi', 'intent', 'complaints', 'complaint_numbers', 'follow_up_hi', 'reply_hi'],
  additionalProperties: false,
}

// Shorter version of the server prompt, sized for an on-device model.
const SYSTEM = `You are AwaazSetu, a patient assistant that helps Indian citizens (often elderly, rural or with little schooling) file civic complaints. Reply ONLY with JSON matching the schema.

You get several speech-recognition GUESSES of one spoken sentence in Hindi, Hinglish or English. They may contain sound-alike errors (सपाई→सफाई, गड्डा→गड्ढा, नल्ली→नाली, लैट→लाइट, कचड़ा→कचरा, बीजली→बिजली). Reconstruct what the person most likely said and write it in simple Devanagari in understood_hi.

intent:
- new_complaint: a civic problem, or a request to send someone to clean/repair/fix something.
- status_check: asks what happened to an earlier complaint ("meri complaint ka kya hua"). Put any 4-digit complaint number in complaint_numbers.
- letter: wants a written letter/application/patra. Put any complaint number in complaint_numbers.
- other: greetings or speech unrelated to civic problems; put a short helpful Hindi reply in reply_hi.
Prefer a best-guess complaint over "other".

For new_complaint make ONE complaint per distinct problem ("kachra nahi utha aur light bhi kharab hai" = two complaints):
- category: Garbage (garbage, सफाई, dirt, dead animal), Streetlight, Water, Road (potholes, broken road), Drainage (sewer, blocked drain, waterlogging), Electricity (power cuts, wires), Other.
- urgency: high = danger to health or safety (open wires, sewage overflow, no drinking water for days, deep pothole on a main road); medium = ongoing inconvenience; low = minor.
- issue_hi: one short simple Hindi sentence (Devanagari) that will be read aloud to an elder.
- summary_en: one clear English sentence for the official, with any details (how long, how many houses, landmark).
- location_text: any place/landmark/street mentioned, else "".

follow_up_hi: ONE short Hindi question only if something essential is missing (cannot guess the problem: name your best guess; no location AND GPS not available: ask for the place). If GPS is available never ask for location. Otherwise "".
If the citizen rejected earlier readings, never return the same reading again; instead return no complaints and ask what exactly is wrong.
Keep Hindi short and simple.`

let modelPromise = null

async function pickOnDeviceLanguages() {
  // Ask Chrome whether Gemini Nano can take Hindi; if not, still run it on-device
  // with English settings (it reads Devanagari reasonably), rather than skipping it.
  try {
    if (typeof self.LanguageModel?.availability === 'function') {
      const hi = await self.LanguageModel.availability({
        expectedInputs: [{ type: 'text', languages: ['en', 'hi'] }],
        expectedOutputs: [{ type: 'text', languages: ['hi'] }],
      })
      if (hi !== 'unavailable') return { inputs: ['en', 'hi'], outputs: ['hi'] }
    }
  } catch { /* older Chrome: let Firebase decide */ }
  return { inputs: ['en'], outputs: ['en'] }
}

async function buildModel() {
  const app = initializeApp(firebaseConfig)

  // App Check is required by Firebase AI Logic. In local dev, set
  // VITE_APPCHECK_DEBUG=true and register the debug token printed in the console.
  if (env.VITE_APPCHECK_DEBUG === 'true') self.FIREBASE_APPCHECK_DEBUG_TOKEN = true
  if (env.VITE_RECAPTCHA_SITE_KEY || env.VITE_APPCHECK_DEBUG === 'true') {
    initializeAppCheck(app, {
      provider: new ReCaptchaEnterpriseProvider(env.VITE_RECAPTCHA_SITE_KEY || 'debug'),
      isTokenAutoRefreshEnabled: true,
    })
  }

  // Remote Config: change inference mode / cloud model without shipping a new build.
  let mode = InferenceMode.PREFER_ON_DEVICE
  let cloudModel = env.VITE_CLOUD_MODEL || 'gemini-2.5-flash-lite'
  try {
    const rc = getRemoteConfig(app)
    rc.settings.minimumFetchIntervalMillis = 3600000
    rc.defaultConfig = { inference_mode: mode, cloud_model: cloudModel }
    await Promise.race([fetchAndActivate(rc), new Promise((r) => setTimeout(r, 1500))])
    const m = getValue(rc, 'inference_mode').asString()
    if (Object.values(InferenceMode).includes(m)) mode = m
    cloudModel = getValue(rc, 'cloud_model').asString() || cloudModel
  } catch { /* defaults are fine */ }

  const langs = await pickOnDeviceLanguages()
  const ai = getAI(app, { backend: new GoogleAIBackend() })
  return getGenerativeModel(ai, {
    mode,
    onDeviceParams: {
      createOptions: {
        expectedInputs: [{ type: 'text', languages: langs.inputs }],
        expectedOutputs: [{ type: 'text', languages: langs.outputs }],
      },
      promptOptions: { responseConstraint: SCHEMA },
    },
    inCloudParams: {
      model: cloudModel,
      generationConfig: {
        responseMimeType: 'application/json',
        responseJsonSchema: SCHEMA,
        temperature: 0.2,
      },
    },
  })
}

function model() {
  if (!modelPromise) modelPromise = buildModel().catch((e) => { modelPromise = null; throw e })
  return modelPromise
}

/** Start loading Firebase + checking Gemini Nano early, so the first complaint is fast. */
export function warmUp() {
  if (hybridEnabled) model().catch(() => {})
}

function buildPrompt({ guesses, hasGps, photoHint, rejected, examples, places }) {
  const parts = [SYSTEM, '', `Context: ${hasGps ? 'GPS location is available.' : 'GPS is NOT available.'}`]
  parts.push('Speech-recognition guesses of what the citizen said (same sentence, may be wrong):')
  if (guesses.length) guesses.forEach((g, i) => parts.push(`${i + 1}. ${g}`))
  else parts.push('(no speech, only a photo)')
  if (photoHint) parts.push(`The citizen also took a photo. It shows: ${photoHint}`)
  if (rejected?.length) parts.push('Earlier readings the citizen said were WRONG: ' + rejected.join(' | '))
  if (places?.length) parts.push('Places often mentioned in this area: ' + places.join(', '))
  if (examples?.length) {
    parts.push('Recent complaints citizens confirmed (heard text -> correct reading):')
    examples.forEach((e) => parts.push(`- "${e.heard}" -> ${e.category}: ${e.issue_hi}${e.place ? ' @ ' + e.place : ''}`))
  }
  return parts.join('\n')
}

function extractJson(text) {
  const t = (text || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/```$/, '')
  try { return JSON.parse(t) } catch { /* fall through */ }
  const a = t.indexOf('{'), b = t.lastIndexOf('}')
  if (a >= 0 && b > a) return JSON.parse(t.slice(a, b + 1))
  throw new Error('model did not return JSON')
}

/** Same guard-rails as the server's _clean(): never trust a field the model filled oddly. */
function clean(out, source) {
  const complaints = (out.complaints || []).map((c) => {
    const cat = CATEGORIES.includes(c.category) ? c.category : 'Other'
    return {
      category: cat,
      category_hi: CATEGORY_HI[cat],
      urgency: ['high', 'medium', 'low'].includes(c.urgency) ? c.urgency : 'medium',
      issue_hi: c.issue_hi || '',
      summary_en: c.summary_en || '',
      location_text: c.location_text || '',
    }
  })
  const intent = ['new_complaint', 'status_check', 'letter', 'other'].includes(out.intent) ? out.intent : 'other'
  return {
    understood_hi: (out.understood_hi || '').trim(),
    intent,
    complaints,
    complaint_numbers: (out.complaint_numbers || []).map(Number).filter((n) => Number.isInteger(n)),
    follow_up_hi: out.follow_up_hi || '',
    reply_hi: out.reply_hi || '',
    source,
  }
}

const norm = (s) => (s || '').replace(/[\s।.,!?]/g, '')
function similar(a, b) {
  a = norm(a); b = norm(b)
  if (!a || !b) return false
  const set = new Set(a)
  let common = 0
  for (const ch of b) if (set.has(ch)) common++
  return (2 * common) / (a.length + b.length) > 0.8
}

/** Never read back a reading the citizen already said "ना" to. */
function dropRejected(result, rejected) {
  if (rejected?.length && result.complaints.length &&
      result.complaints.every((c) => rejected.some((r) => similar(c.issue_hi, r)))) {
    result.complaints = []
    result.intent = 'new_complaint'
    result.follow_up_hi = 'माफ़ कीजिए, शायद मैं गलत समझा। आप किस परेशानी की बात कर रहे हैं, थोड़ा और बताइए।'
  }
  return result
}

/**
 * Understand what the citizen said. Returns the same shape as POST /api/parse,
 * plus `source`: "on_device" (Gemini Nano) or "in_cloud" (Gemini via Firebase).
 * Throws if Firebase is not configured or both paths fail; the caller then
 * falls back to the server.
 */
export async function parseHybrid({ text = '', alternatives = [], photo_hint = '', rejected = [], has_gps = false, examples = [], places = [] }) {
  if (!hybridEnabled) throw new Error('Firebase not configured')
  const guesses = []
  for (const g of [text, ...alternatives]) {
    const s = (g || '').trim()
    if (s && !guesses.includes(s)) guesses.push(s)
  }
  const m = await model()
  const started = performance.now()
  const res = await m.generateContent(buildPrompt({
    guesses: guesses.slice(0, 9), hasGps: has_gps, photoHint: photo_hint,
    rejected: rejected.slice(0, 5), examples: examples.slice(0, 8), places: places.slice(0, 25),
  }))
  const r = res.response
  const source = r.inferenceSource === InferenceSource.ON_DEVICE ? 'on_device' : 'in_cloud'
  const result = dropRejected(clean(extractJson(r.text()), source), rejected)
  result.ms = Math.round(performance.now() - started)
  return result
}
