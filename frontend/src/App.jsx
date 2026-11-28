import { API } from './api.js'
import logo from './assets/logo.webp'
import { useEffect, useRef, useState } from 'react'
import {
  canListen, compressImage, getLocation, isSlowNetwork, listen, speak, spellDigits, stopListening, vibrate,
} from './voice.js'
import { CATEGORY_ICON, Icon } from './Icons.jsx'
import { previewState } from './preview.js'
import { hybridEnabled, parseHybrid, warmUp } from './hybrid.js'

const STORE_KEY = 'awaazsetu.complaints' // { [number]: "status|escalationLevel" last told to the user }
const LOWBW_KEY = 'awaazsetu.lowBandwidth'

const WELCOME = 'नमस्ते। बड़ा पीला बटन दबाइए और अपनी परेशानी बोलिए।'
const STATUS_HI = {
  Pending: 'दर्ज है, जल्द ही उस पर काम शुरू होगा',
  'In Progress': 'पर काम चल रहा है',
  Resolved: 'का समाधान हो गया है',
}
const STATUS_UI = {
  Pending: { pill: 'y', label: 'दर्ज है', done: 1, now: -1 },
  'In Progress': { pill: 'b', label: 'काम चालू', done: 1, now: 1 },
  Resolved: { pill: 'g', label: 'हो गया', done: 3, now: -1 },
}
const STEPS = ['दर्ज', 'काम चालू', 'हो गया']
const CATEGORY_HI = {
  Garbage: 'कचरे की शिकायत', Streetlight: 'स्ट्रीट लाइट की शिकायत', Water: 'पानी की शिकायत',
  Road: 'सड़क की शिकायत', Drainage: 'नाली की शिकायत', Electricity: 'बिजली की शिकायत', Other: 'शिकायत',
}
const URGENCY = {
  high: { c: 'r', label: 'ज़रूरी' }, medium: { c: 'y', label: 'सामान्य' }, low: { c: 'g', label: 'कम ज़रूरी' },
}
const LEVEL_HI = ['वार्ड अधिकारी', 'वरिष्ठ अधिकारी', 'नगर आयुक्त']
const ORDINAL = ['पहली', 'दूसरी', 'तीसरी', 'चौथी']

const YES = ['haan', 'haa', 'han', 'ha', 'ji', 'yes', 'sahi', 'theek', 'thik', 'ok', 'okay', 'bilkul',
  'हाँ', 'हां', 'हा', 'जी', 'सही', 'ठीक', 'बिल्कुल', 'हम्म']
const NO = ['nahi', 'nahin', 'na', 'no', 'galat', 'mat', 'नहीं', 'नही', 'ना', 'गलत', 'मत']
// "Say that again" requests while the app is waiting for an answer.
const AGAIN = /phir se|fir se|dobara|repeat|samajh nahi|फिर से|दोबारा|समझ नहीं/i

const ABORT = new Error('aborted') // thrown when the person presses back mid-conversation

function yesNo(text) {
  const words = (text || '').toLowerCase().replace(/[।.,!?]/g, ' ').split(/\s+/)
  if (words.some((w) => NO.includes(w))) return 'no'
  if (words.some((w) => YES.includes(w))) return 'yes'
  return null
}
/** Check every recognition guess, not only the first. */
const yesNoAny = (alts) => alts.map(yesNo).find(Boolean) || null

const stateKey = (r) => `${r.status}|${r.escalation_level || 0}`

function loadSaved() {
  try { return JSON.parse(localStorage.getItem(STORE_KEY)) || {} } catch { return {} }
}
function save(map) {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(map)) } catch { /* private mode */ }
}
function loadLowBw() {
  try {
    const v = localStorage.getItem(LOWBW_KEY)
    return v === null ? isSlowNetwork() : v === '1'
  } catch { return isSlowNetwork() }
}

async function api(path, body) {
  const opts = body instanceof FormData
    ? { method: 'POST', body }
    : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
  let res
  try {
    res = await fetch(`${API}/api/${path}`, opts)
  } catch {
    res = await fetch(`${API}/api/${path}`, opts) // one retry for flaky mobile data
  }
  if (!res.ok) throw new Error(`${path} failed: ${res.status}`)
  return res.json()
}

/** What the citizen hears about one complaint's current state. */
function describe(r, { changedOnly = false } = {}) {
  const parts = [`शिकायत नंबर ${spellDigits(r.complaint_no)}, ${CATEGORY_HI[r.category] || 'शिकायत'} ${STATUS_HI[r.status]}।`]
  if (r.status !== 'Resolved' && r.escalation_level > 0) {
    parts.push(`यह समय पर हल नहीं हुई, इसलिए अब इसे ${LEVEL_HI[r.escalation_level]} को भेज दिया गया है।`)
  }
  if (!changedOnly && r.group_size > 1) parts.push(`आपको मिलाकर ${r.group_size} लोग यह शिकायत कर चुके हैं।`)
  return parts.join(' ')
}

const todayHi = () => new Date().toLocaleDateString('hi-IN', { day: 'numeric', month: 'short', year: 'numeric' })
const timeHi = (iso) => new Date(iso).toLocaleTimeString('hi-IN', { hour: '2-digit', minute: '2-digit', hour12: false })


const SOURCE_UI = {
  on_device: { cls: 'dev', icon: 'i-shield', hi: 'फ़ोन पर ही समझा', en: 'On-device · Gemini Nano' },
  in_cloud: { cls: 'cloud', icon: 'i-wifi', hi: 'क्लाउड से समझा', en: 'Cloud · Gemini' },
  server: { cls: 'srv', icon: 'i-wifi', hi: 'सर्वर से समझा', en: 'Server AI' },
}
function SourceBadge({ source }) {
  const u = SOURCE_UI[source]
  if (!u) return null
  return <div className={`srcbadge ${u.cls}`} role="status" title={u.en}><b>{u.hi}</b><small>{u.en}</small></div>
}

const PREVIEW = (import.meta.env.DEV && previewState()) || {}

export default function App() {
  const [view, setView] = useState(PREVIEW.view || 'home') // home | talk | filed | status
  const [mode, setMode] = useState(PREVIEW.mode || 'idle') // idle | listening | thinking | speaking
  const [active, setActive] = useState(false) // a voice task is running
  const [chat, setChat] = useState(PREVIEW.chat || [])
  const [askYesNo, setAskYesNo] = useState(PREVIEW.askYesNo || false)
  const [filed, setFiled] = useState(PREVIEW.filed || []) // complaint rows filed in this session
  const [place, setPlace] = useState(PREVIEW.place || '')
  const [lit, setLit] = useState(PREVIEW.lit ?? -1) // which digit box is lit while the number is spoken
  const [photoNote, setPhotoNote] = useState('')
  const [statusRows, setStatusRows] = useState(PREVIEW.statusRows || null)
  const [updates, setUpdates] = useState([])
  const [homeHint, setHomeHint] = useState('')
  const [hasGps, setHasGps] = useState(null)
  const [lowBw, setLowBw] = useState(loadLowBw)
  const lastSaid = useRef('')
  const busy = useRef(false)
  const abort = useRef(false)
  const override = useRef(null) // an answer given by tapping हाँ / ना instead of speaking
  const heardAlts = useRef([]) // every recognition guess of the last thing heard
  const pendingPhoto = useRef(null) // { blob, desc } attached before the complaint is filed
  const photoWait = useRef(null) // resolves when a photo picked mid-conversation has been looked at
  const [partial, setPartial] = useState('') // live words while the person speaks
  const bottom = useRef(null)
  const photoInput = useRef(null)
  const attachInput = useRef(null)

  useEffect(() => { bottom.current?.scrollIntoView({ behavior: 'smooth' }) }, [chat, askYesNo, mode])
  useEffect(() => { try { localStorage.setItem(LOWBW_KEY, lowBw ? '1' : '0') } catch { /* ignore */ } }, [lowBw])
  useEffect(() => { getLocation().then((l) => setHasGps(Boolean(l))) }, [])
  const [aiReady, setAiReady] = useState(true)
  // Where the last complaint was understood: on_device (Gemini Nano), in_cloud (Gemini), or server.
  const [aiSource, setAiSource] = useState(null)
  const aiContext = useRef({ examples: [], places: [] })
  useEffect(() => {
    if (!hybridEnabled) return
    warmUp()
    fetch(`${API}/api/context`).then((r) => r.json()).then((c) => { aiContext.current = c }).catch(() => {})
  }, [])
  useEffect(() => {
    fetch(`${API}/api/health`).then((r) => r.json()).then((h) => setAiReady(Boolean(h.ai))).catch(() => {})
  }, [])

  // Proactive updates: check saved complaints on open and every 30 s (90 s in low-bandwidth mode).
  // Once the person has tapped something the change is spoken right away; browsers block
  // speech before the first tap, so until then a banner is shown instead.
  useEffect(() => {
    let stop = false
    async function check() {
      const saved = loadSaved()
      const numbers = Object.keys(saved).map(Number)
      if (!numbers.length) return
      let rows
      try { rows = await api('status', { numbers }) } catch { return }
      const changed = rows.filter((r) => saved[r.complaint_no] !== stateKey(r) && saved[r.complaint_no] !== r.status)
      if (stop || !changed.length) return
      if (!busy.current && navigator.userActivation?.hasBeenActive) {
        vibrate([200, 100, 200])
        run(() => announce(changed))
      } else {
        setUpdates(changed)
      }
    }
    check()
    const t = setInterval(check, lowBw ? 90000 : 30000)
    return () => { stop = true; clearInterval(t) }
  }, [lowBw]) // eslint-disable-line react-hooks/exhaustive-deps

  const checkAbort = () => { if (abort.current) throw ABORT }
  const post = (msg) => setChat((c) => [...c, msg])

  async function talk(text) {
    lastSaid.current = text
    setMode('speaking')
    await speak(text)
    setMode('idle')
    checkAbort()
  }

  async function say(text) {
    post({ who: 'bot', text })
    await talk(text)
  }

  /** Listen once. dual = also use server Whisper (for describing problems, not for हाँ/ना). */
  async function hear({ show = true, dual = false } = {}) {
    let text = override.current
    let alts = text === null ? [] : [text]
    if (text === null) {
      setMode('listening')
      const heard = await listen({ lowBandwidth: lowBw, dual, onPartial: setPartial })
      text = heard.text
      alts = heard.alts
      setMode('idle')
      checkAbort()
      if (override.current !== null) { text = override.current; alts = [text] }
    }
    override.current = null
    if (photoWait.current) { // they went to take a photo instead of speaking
      setMode('thinking')
      await photoWait.current
      setMode('idle')
      checkAbort()
    }
    heardAlts.current = alts
    if (text && show) post({ who: 'me', text })
    return text
  }

  /** Ask a question and listen. If they say "phir se boliye", repeat the question (twice at most). */
  async function ask(question, spoken = question, { dual = false } = {}) {
    post({ who: 'bot', text: question })
    await talk(spoken)
    for (let i = 0; i < 2; i++) {
      const answer = await hear({ dual })
      if (!heardAlts.current.some((a) => AGAIN.test(a))) return answer
      await talk(spoken)
    }
    return hear({ dual })
  }

  /** Send every guess of what was said (+ photo, + rejected readings) to the AI. */
  async function understand(saidParts, loc, rejected) {
    const [main, ...rest] = saidParts
    const body = {
      text: main?.text || '',
      alternatives: [...(main?.alts || []), ...rest.flatMap((p) => [p.text, ...p.alts])].filter(Boolean),
      photo_hint: pendingPhoto.current?.desc?.seen_en || '',
      rejected,
      has_gps: Boolean(loc),
    }
    // Hybrid first: Gemini Nano on the device, else Gemini in the cloud (Firebase AI Logic).
    // If Firebase is not configured or fails, the FastAPI server understands it instead.
    let result
    try {
      result = await parseHybrid({ ...body, ...aiContext.current })
    } catch (e) {
      if (hybridEnabled) console.warn('hybrid AI failed, using server', e)
      result = await api('parse', body)
      result.source = 'server'
    }
    setAiSource(result.source)
    checkAbort()
    const heardText = saidParts.map((p) => p.text).filter(Boolean).join('. ')
    if (result.understood_hi && result.understood_hi.replace(/[।.\s]/g, '') !== heardText.replace(/[।.\s]/g, '')) {
      post({ who: 'bot', kind: 'understood', text: result.understood_hi })
    }
    return result
  }

  /* ----------------------------- photos ----------------------------- */

  /** Shrink, show and describe a photo taken before filing. */
  async function processPhoto(file) {
    const small = await compressImage(file, { lowBandwidth: lowBw })
    post({ who: 'me', image: URL.createObjectURL(small) })
    const form = new FormData()
    form.append('photo', small, 'photo.jpg')
    let desc = { category: '', seen_en: '', note_hi: 'फोटो मिल गई।' }
    try { desc = await api('photo/describe', form) } catch { /* still attach it */ }
    pendingPhoto.current = { blob: small, desc }
    post({ who: 'bot', text: desc.note_hi })
    return desc
  }

  function onAttachClick() {
    if (busy.current) {
      // Mid-conversation: hold the conversation until the photo has been looked at (or cancelled).
      let done
      photoWait.current = new Promise((r) => { done = r })
      photoWait.current.done = () => { photoWait.current = null; done() }
      setTimeout(() => photoWait.current?.done(), 120000)
    }
    attachInput.current?.click()
  }

  function onAttach(e) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return photoWait.current?.done()
    if (busy.current) {
      processPhoto(file).catch(() => {}).finally(() => photoWait.current?.done())
    } else {
      // Photo first: look at it, then ask the person to describe the problem.
      run(async () => {
        setChat([])
        setView('talk')
        setMode('thinking')
        const desc = await processPhoto(file)
        checkAbort()
        await talk(`${desc.note_hi} अब बताइए, क्या परेशानी है और यह कहाँ है।`)
        await conversation({ afterPhoto: true })
      })
    }
  }

  /** Attach the waiting photo to the filed complaint it fits best. */
  async function uploadPendingPhoto(rows) {
    const p = pendingPhoto.current
    if (!p) return
    pendingPhoto.current = null
    const target = rows.find((r) => r.category === p.desc?.category) || rows[0]
    setPhotoNote('फोटो जुड़ रही है…')
    try {
      const form = new FormData()
      form.append('photo', p.blob, 'photo.jpg')
      const r = await api(`complaint/${target.complaint_no}/photo`, form)
      setPhotoNote(r.photo_verified === 0 ? 'फोटो जुड़ गई (समस्या साफ़ नहीं दिखी)' : `फोटो शिकायत ${target.complaint_no} के साथ जुड़ गई`)
    } catch {
      setPhotoNote('फोटो नहीं जुड़ पाई, फोटो बटन से फिर भेजिए')
    }
  }

  function answerByTap(text) {
    vibrate(40)
    override.current = text
    window.speechSynthesis?.cancel()
    stopListening()
  }

  async function announce(rows) {
    const saved = loadSaved()
    for (const r of rows) saved[r.complaint_no] = stateKey(r)
    save(saved)
    setUpdates([])
    await talk('आपकी शिकायत पर नई जानकारी है। ' + rows.map((r) => describe(r, { changedOnly: true })).join(' '))
  }

  async function showStatus(spokenNumbers) {
    setView('status')
    const numbers = spokenNumbers.length ? spokenNumbers : Object.keys(loadSaved()).map(Number)
    if (!numbers.length) {
      setStatusRows([])
      return talk('इस फ़ोन पर आपकी कोई शिकायत नहीं मिली। अपना शिकायत नंबर बोलकर पूछिए।')
    }
    setMode('thinking')
    const rows = await api('status', { numbers })
    checkAbort()
    setStatusRows(rows)
    if (!rows.length) return talk('यह शिकायत नंबर नहीं मिला। कृपया नंबर फिर से बोलिए।')
    const saved = loadSaved()
    for (const r of rows) saved[r.complaint_no] = stateKey(r)
    save(saved)
    setUpdates([])
    await talk(rows.map((r) => describe(r)).join(' '))
  }

  async function openLetter(spokenNumbers) {
    const saved = Object.keys(loadSaved()).map(Number)
    const no = spokenNumbers[0] || filed[filed.length - 1]?.complaint_no || saved[saved.length - 1]
    if (!no) return say('पहले अपनी शिकायत दर्ज कीजिए, फिर उसका पत्र बनेगा।')
    await talk('आपका पत्र बन रहा है। इसे प्रिंट करके या व्हाट्सऐप से नगर निगम दफ़्तर में दे सकते हैं।')
    window.location.hash = `#letter/${no}`
  }

  /** Speak the complaint number(s), lighting each digit box as it is read out. */
  async function announceFiled(rows) {
    await talk(rows.length === 1
      ? 'आपकी शिकायत दर्ज हो गई। आपका शिकायत नंबर है:'
      : `आपकी ${rows.length} शिकायतें दर्ज हो गईं। पहला शिकायत नंबर है:`)
    const digits = String(rows[0].complaint_no).split('')
    for (let i = 0; i < digits.length; i++) {
      setLit(i)
      await talk(digits[i])
    }
    setLit(-1)
    const lines = rows.slice(1).map((r, i) => `${ORDINAL[i + 1] || 'अगला'} शिकायत नंबर है: ${spellDigits(r.complaint_no)}।`)
    for (const r of rows) {
      if (r.group_size > 1) {
        lines.push(`यह समस्या पहले से दर्ज है। आपको मिलाकर ${r.group_size} लोग इस जगह की यह शिकायत कर चुके हैं, इसलिए आपकी शिकायत और मज़बूत हो गई है।`)
      }
    }
    lines.push('चाहें तो नीचे फोटो बटन दबाकर समस्या की फोटो भेजिए।')
    await talk(lines.join(' '))
    lastSaid.current = `आपका शिकायत नंबर है: ${rows.map((r) => spellDigits(r.complaint_no)).join(', और ')}।`
  }

  /** Read back what was understood and wait for हाँ / ना. Returns 'yes' or 'no'. */
  async function confirm(complaints, loc) {
    const where = loc ? 'आपकी अभी की लोकेशन' : complaints[0].location_text || ''
    setPlace(where)
    post({
      who: 'bot',
      text: complaints.length === 1 ? 'मैंने आपकी शिकायत समझी:' : `मैंने ${complaints.length} शिकायतें समझीं:`,
      items: complaints,
      place: where,
    })
    const summary = complaints.length === 1
      ? `आपकी शिकायत: ${complaints[0].issue_hi}`
      : `मैंने ${complaints.length} शिकायतें समझीं। ` +
        complaints.map((c, i) => `${ORDINAL[i] || `${i + 1}वीं`}: ${c.issue_hi}`).join(' ')
    const placeLine = loc ? 'जगह आपकी अभी की लोकेशन से ली गई है।' : where ? `जगह: ${where}।` : ''
    const question = 'क्या यह सही है? हाँ या ना बोलिए।'

    setAskYesNo(true)
    await ask(question, `${summary} ${placeLine} ${question}`)
    let decision = yesNoAny(heardAlts.current)
    if (!decision) {
      await ask('कृपया सिर्फ़ हाँ या ना बोलिए।')
      decision = yesNoAny(heardAlts.current)
    }
    setAskYesNo(false)
    return decision === 'yes' ? 'yes' : 'no'
  }

  async function file(complaints, transcript, loc) {
    setMode('thinking')
    const saved = loadSaved()
    const rows = []
    for (const c of complaints) {
      const row = await api('complaint', { ...c, lat: loc?.lat, lng: loc?.lng, transcript })
      saved[row.complaint_no] = stateKey(row)
      rows.push(row)
    }
    save(saved)
    setFiled(rows)
    setPhotoNote('')
    setView('filed')
    vibrate([100, 80, 100, 80, 200])
    uploadPendingPhoto(rows) // in the background while the number is read out
    await announceFiled(rows)
  }

  async function conversation({ afterPhoto = false } = {}) {
    setHomeHint('')
    if (!afterPhoto) pendingPhoto.current = null
    const locPromise = getLocation() // runs while the person is speaking
    const first = await hear({ show: false, dual: true })
    let said = first ? [{ text: first, alts: heardAlts.current }] : []
    if (!first && !pendingPhoto.current) {
      const msg = 'माफ़ कीजिए, आवाज़ नहीं आई। फिर से बोलिए।'
      setHomeHint(msg)
      if (afterPhoto) post({ who: 'bot', text: msg })
      return talk(msg)
    }
    if (afterPhoto) {
      if (first) post({ who: 'me', text: first })
    } else {
      setChat([{ who: 'me', label: 'आपने कहा', text: first }])
    }
    setView('talk')

    setMode('thinking')
    const loc = await locPromise
    setHasGps(Boolean(loc))
    const rejected = []

    // Up to two tries: if the reading is wrong ("ना"), apologise and listen once more.
    for (let attempt = 0; attempt < 2; attempt++) {
      setMode('thinking')
      let result = await understand(said, loc, rejected)

      if (result.intent === 'status_check') return showStatus(result.complaint_numbers)
      if (result.intent === 'letter') return openLetter(result.complaint_numbers)

      // One follow-up question at most, if something essential is missing.
      if (result.follow_up_hi || result.intent === 'other' || !result.complaints.length) {
        const q = result.follow_up_hi || result.reply_hi || 'माफ़ कीजिए, ठीक से समझ नहीं आया। क्या परेशानी है, एक बार फिर बताइए।'
        const answer = await ask(q, q, { dual: true })
        if (!answer && !pendingPhoto.current) return say('माफ़ कीजिए, आवाज़ नहीं आई। बड़ा बटन दबाकर फिर से बोलिए।')
        if (answer) said = [...said, { text: answer, alts: heardAlts.current }]
        setMode('thinking')
        const again = await understand(said, loc, rejected)
        if (again.intent === 'new_complaint' && again.complaints.length) result = again
        if (result.intent !== 'new_complaint' || !result.complaints.length) {
          return say('माफ़ कीजिए, मैं समझ नहीं पाया। बड़ा बटन दबाकर अपनी समस्या फिर से बोलिए, या फोटो भेजिए।')
        }
        for (const c of result.complaints) if (!c.location_text && !loc && answer) c.location_text = answer
      }

      const transcript = said.map((p) => p.text).filter(Boolean).join('. ') || '(photo only)'
      if (await confirm(result.complaints, loc) === 'yes') return file(result.complaints, transcript, loc)

      rejected.push(...result.complaints.map((c) => c.issue_hi))
      if (attempt === 0) {
        const answer = await ask('माफ़ कीजिए, मुझसे समझने में गलती हुई। एक बार फिर धीरे से बताइए, क्या परेशानी है और कहाँ।', undefined, { dual: true })
        if (!answer) break
        said = [{ text: answer, alts: heardAlts.current }, ...said]
      }
    }
    const msg = 'ठीक है, शिकायत दर्ज नहीं की गई। दोबारा बताने के लिए बड़ा बटन दबाइए।'
    await say(msg)
    setHomeHint(msg)
    setView('home')
  }

  async function run(task) {
    if (busy.current) return
    busy.current = true
    setActive(true)
    try {
      await task()
    } catch (err) {
      if (err !== ABORT) {
        console.error(err)
        try {
          await say('माफ़ कीजिए, कुछ गड़बड़ हो गई। थोड़ी देर बाद फिर से कोशिश कीजिए।')
        } catch { /* aborted while apologising */ }
      }
    } finally {
      busy.current = false
      abort.current = false
      override.current = null
      setActive(false)
      setPartial('')
      photoWait.current?.done()
      setAskYesNo(false)
      setLit(-1)
      setMode('idle')
    }
  }

  function goHome() {
    if (busy.current) {
      abort.current = true
      window.speechSynthesis?.cancel()
      stopListening()
    }
    setView('home')
  }

  function onMic() {
    if (mode === 'listening') return stopListening()
    run(conversation)
  }

  function startNew() {
    setView('home')
    run(conversation)
  }

  function onPhoto(e) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file || !filed.length) return
    run(async () => {
      setPhotoNote('फोटो जा रही है…')
      await talk('फोटो जा रही है, थोड़ा रुकिए।')
      setMode('thinking')
      const small = await compressImage(file, { lowBandwidth: lowBw })
      const form = new FormData()
      form.append('photo', small, 'photo.jpg')
      const r = await api(`complaint/${filed[0].complaint_no}/photo`, form)
      const verdict = r.photo_verified === 0
        ? 'लेकिन फोटो में यह समस्या साफ़ नहीं दिखी। चाहें तो दूसरी फोटो भेजिए। आपकी शिकायत फिर भी दर्ज है।'
        : 'फोटो शिकायत के साथ जोड़ दी गई है। धन्यवाद।'
      setPhotoNote(r.photo_verified === 0 ? 'फोटो में समस्या साफ़ नहीं दिखी' : 'फोटो जुड़ गई')
      await talk(`${r.photo_note_hi || ''} ${verdict}`)
    })
  }

  async function share() {
    const nums = filed.map((r) => r.complaint_no).join(', ')
    const text = `मेरी शिकायत आवाज़सेतु पर दर्ज है। शिकायत नंबर: ${nums}`
    if (navigator.share) {
      try { await navigator.share({ title: 'आवाज़सेतु', text }) } catch { /* cancelled */ }
    } else {
      try { await navigator.clipboard?.writeText(text) } catch { /* ignore */ }
      run(() => talk('नंबर कॉपी हो गया। अब इसे घरवालों को भेज सकते हैं।'))
    }
  }

  function repeat() {
    run(() => talk(lastSaid.current || WELCOME))
  }

  const idle = mode === 'idle' && !active

  /* ------------------------------ screens ------------------------------ */

  if (view === 'talk') {
    return (
      <main className="app">
        <div className="top">
          <button className="ibtn" onClick={goHome} aria-label="वापस"><Icon name="i-back" /></button>
          <div className="t">{askYesNo ? 'जाँच लीजिए' : 'बातचीत'}</div>
          <button className="ibtn" onClick={repeat} disabled={!idle} aria-label="फिर से सुनिए"><Icon name="i-speak" /></button>
        </div>

        <SourceBadge source={aiSource} />
        <section className="chat" aria-live="polite">
          {chat.map((m, i) => (m.who === 'me' ? (
            m.image ? (
              <div key={i} className="me photo"><img src={m.image} alt="आपकी भेजी फोटो" /></div>
            ) : (
              <div key={i} className="me">{m.label && <small>{m.label}</small>}<p>{m.text}</p></div>
            )
          ) : (
            <div key={i} className="botgroup">
              {m.kind === 'understood' ? (
                <div className="bot understood"><small>मैंने समझा</small>{m.text}</div>
              ) : (
                <div className="bot">{m.text}</div>
              )}
              {m.items && (
                <div className="items">
                  {m.items.map((c, j) => {
                    const u = URGENCY[c.urgency] || URGENCY.medium
                    return (
                      <div key={j} className="item">
                        <div className={`ico ${u.c}`}><Icon name={CATEGORY_ICON[c.category] || 'c-other'} /></div>
                        <div><b>{c.issue_hi}</b><span className={`tag ${u.c}`}>{u.label}</span></div>
                      </div>
                    )
                  })}
                  {m.place && <div className="meta"><Icon name="i-pin" />जगह: {m.place}</div>}
                </div>
              )}
            </div>
          )))}
          <div ref={bottom} />
        </section>

        <div className="dock">
          {mode === 'listening' && (
            <button className="hear" onClick={stopListening} aria-label="बोलना बंद करें">
              <span className="w"><i style={{ height: 8 }} /><i style={{ height: 14, animationDelay: '.2s' }} /><i style={{ height: 10, animationDelay: '.4s' }} /><i style={{ height: 16, animationDelay: '.1s' }} /></span>
              सुन रहा हूँ…
            </button>
          )}
          {mode === 'listening' && partial && <p className="partial">{partial}</p>}
          {mode === 'thinking' && <div className="hear">समझ रहा हूँ…</div>}
          {!askYesNo && mode !== 'thinking' && (
            <button className="attach" onClick={onAttachClick}><Icon name="i-camera" size={19} />फोटो जोड़िए</button>
          )}
          {askYesNo ? (
            <div className="yn">
              <button className="big no" onClick={() => answerByTap('ना')}><Icon name="i-x" />ना</button>
              <button className="big green" onClick={() => answerByTap('हाँ')}><Icon name="i-check" style={{ strokeWidth: 2.6 }} />हाँ, सही है</button>
            </div>
          ) : idle && (
            <button className="big haldi" onClick={() => run(conversation)}><Icon name="i-mic" />फिर से बोलिए</button>
          )}
        </div>
        <input ref={attachInput} type="file" accept="image/*" capture="environment" hidden onChange={onAttach} />
      </main>
    )
  }

  if (view === 'filed') {
    const first = filed[0]
    return (
      <main className="app">
        <div className="top">
          <button className="ibtn" onClick={goHome} aria-label="वापस"><Icon name="i-back" /></button>
          <div className="t">शिकायत दर्ज</div>
        </div>

        {first && (
          <div className="slip">
            <Stamp date={todayHi()} />
            <div className="k">धन्यवाद</div>
            <div className="h">आपकी शिकायत दर्ज हो गई।</div>
            <div className="k" style={{ marginTop: 18 }}>शिकायत नंबर</div>
            <div className="digits" aria-label={`शिकायत नंबर ${first.complaint_no}`}>
              {String(first.complaint_no).split('').map((d, i) => <span key={i} className={lit === i ? 'on' : ''}>{d}</span>)}
            </div>
            <hr className="hr" />
            <div className="lines">
              {filed.map((r) => {
                const u = URGENCY[r.urgency] || URGENCY.medium
                return (
                  <div key={r.complaint_no}>
                    <div className="line"><span className={`ico ${u.c}`}><Icon name={CATEGORY_ICON[r.category] || 'c-other'} /></span>{r.issue_hi}<em>{r.complaint_no}</em></div>
                    {r.group_size > 1 && <div className="sub"><Icon name="i-people" size={15} />आपको मिलाकर {r.group_size} लोगों ने यह बताया है</div>}
                  </div>
                )
              })}
            </div>
            {photoNote && <div className="sub" style={{ marginTop: 10 }}><Icon name="i-camera" size={15} />{photoNote}</div>}
            <div className="foot">{place ? `${place} · ` : ''}{timeHi(first.created_at)} · यह नंबर संभाल कर रखिए</div>
          </div>
        )}

        <div style={{ flex: 1, minHeight: 16 }} />
        <button className="big haldi" onClick={() => run(() => announceFiled(filed))} disabled={!idle}>
          <Icon name="i-speak" />नंबर फिर से सुनिए
        </button>
        <div className="tri">
          <button className="big soft" onClick={() => photoInput.current?.click()} disabled={!idle}><Icon name="i-camera" />फोटो</button>
          <button className="big soft" onClick={() => run(() => openLetter([]))} disabled={!idle}><Icon name="i-letter" />पत्र</button>
          <button className="big soft" onClick={share}><Icon name="i-share" />भेजिए</button>
        </div>
        <input ref={photoInput} type="file" accept="image/*" capture="environment" hidden onChange={onPhoto} />
      </main>
    )
  }

  if (view === 'status') {
    return (
      <main className="app">
        <div className="top">
          <button className="ibtn" onClick={goHome} aria-label="वापस"><Icon name="i-back" /></button>
          <div className="t">मेरी शिकायतें</div>
        </div>

        <div className="cards">
          {statusRows === null && <p className="empty">देख रहा हूँ…</p>}
          {statusRows?.length === 0 && <p className="empty">इस फ़ोन पर अभी कोई शिकायत नहीं है।</p>}
          {statusRows?.map((r) => {
            const s = STATUS_UI[r.status] || STATUS_UI.Pending
            const u = URGENCY[r.urgency] || URGENCY.medium
            return (
              <div key={r.complaint_no} className="card">
                <div className="hd">
                  <div className={`ico ${u.c}`}><Icon name={CATEGORY_ICON[r.category] || 'c-other'} /></div>
                  <div><div className="n">{r.complaint_no}</div><div className="nm">{r.issue_hi}</div></div>
                  <span className={`pill ${s.pill}`}>{s.label}</span>
                </div>
                <div className="steps">
                  {STEPS.map((label, i) => (
                    <div key={label} className={`st${i < s.done ? ' done' : ''}${i === s.now ? ' now' : ''}`}>
                      <div className="c">{i < s.done && <Icon name="i-check" />}</div>{label}
                    </div>
                  ))}
                </div>
                {r.status !== 'Resolved' && r.escalation_level > 0 && (
                  <div className="sub warm"><Icon name="i-up" size={15} />समय पर हल नहीं हुई, अब {LEVEL_HI[r.escalation_level]} के पास है</div>
                )}
                {r.group_size > 1 && <div className="sub"><Icon name="i-people" size={15} />{r.group_size} लोगों ने यह शिकायत की है</div>}
              </div>
            )
          })}
        </div>

        <div style={{ flex: 1, minHeight: 16 }} />
        <button className="big haldi" style={{ marginBottom: 10 }} disabled={!idle || !statusRows?.length}
          onClick={() => run(() => talk(statusRows.map((r) => describe(r)).join(' ')))}>
          <Icon name="i-speak" />बोलकर सुनाइए
        </button>
        <button className="big soft" onClick={startNew} disabled={!idle}><Icon name="i-mic" />नई शिकायत बोलिए</button>
      </main>
    )
  }

  // Home
  const micLabel = {
    idle: active ? 'एक पल…' : 'दबाइए और बोलिए',
    listening: 'सुन रहा हूँ…',
    thinking: 'समझ रहा हूँ…',
    speaking: 'बोल रहा हूँ…',
  }[mode]
  return (
    <main className={`app home${mode === 'listening' ? ' listening' : ''}`}>
      <div className="top">
        <div className="brand"><img className="mark" src={logo} alt="" /><b>आवाज़सेतु</b></div>
        <button className={`chip${lowBw ? ' on' : ''}`} aria-pressed={lowBw} onClick={() => setLowBw(!lowBw)}
          title="धीमे इंटरनेट (2G/3G) के लिए कम डेटा वाला मोड">
          <Icon name="i-wifi" size={17} />{lowBw ? 'कम डेटा' : 'नेट ठीक'}
        </button>
      </div>

      {updates.length > 0 && (
        <button className="update" onClick={() => run(() => announce(updates))}>
          <span className="b"><Icon name="i-bell" size={18} /></span>
          <div>आपकी शिकायत पर नई जानकारी है<small>सुनने के लिए छुइए</small></div>
          <Icon name="i-speak" style={{ color: 'var(--haldi)' }} />
        </button>
      )}

      {!aiReady && (
        <p className="nokey" role="status">
          AI key not set: basic mode (keyword understanding). Add LLM_API_KEY in .env for full AI.
        </p>
      )}

      <div className="hello">
        <p>नमस्ते</p>
        <h2>क्या परेशानी है?</h2>
      </div>

      <div className="micarea">
        <div className="micwrap">
          <div className="pulse" />
          <button className="mic" onClick={onMic} disabled={mode === 'thinking' || mode === 'speaking'}
            aria-label={mode === 'listening' ? 'बोलना बंद करें' : 'बोलने के लिए दबाइए'}>
            <Icon name="i-mic" className="micico" size={76} style={{ strokeWidth: 1.8 }} />
            <span className="waves"><i style={{ height: 30 }} /><i style={{ height: 54, animationDelay: '.15s' }} /><i style={{ height: 40, animationDelay: '.3s' }} /><i style={{ height: 60, animationDelay: '.45s' }} /><i style={{ height: 34, animationDelay: '.6s' }} /></span>
          </button>
        </div>
        <div className="miclbl" aria-live="polite">
          <b>{micLabel}</b>
          <span className={mode === 'listening' && partial ? 'live' : ''}>
            {mode === 'listening' ? partial || 'बोलने के बाद फिर दबाइए' : homeHint || 'जैसे पड़ोसी से कहते हैं'}
          </span>
        </div>
        {hasGps !== null && (
          <span className={`place${hasGps ? '' : ' off'}`}>
            <Icon name="i-pin" />{hasGps ? 'आपकी लोकेशन मिल गई' : 'लोकेशन बंद है, जगह बोलकर बताइए'}
          </span>
        )}
        <div className="links">
          <button className="link" onClick={repeat} disabled={!idle}><Icon name="i-again" size={18} />फिर से सुनिए</button>
          <button className="link" onClick={onAttachClick} disabled={!idle}><Icon name="i-camera" size={18} />फोटो से बताइए</button>
        </div>
        <input ref={attachInput} type="file" accept="image/*" capture="environment" hidden onChange={onAttach} />
        {!canListen && <p className="warn">इस ब्राउज़र में आवाज़ पहचान नहीं है। कृपया Chrome खोलिए।</p>}
      </div>

      <button className="big soft" onClick={() => run(() => showStatus([]))} disabled={!idle}>
        <Icon name="i-clock" />मेरी शिकायत का क्या हुआ?
      </button>
    </main>
  )
}

/** The red "दर्ज" rubber stamp from the design. */
function Stamp({ date }) {
  return (
    <svg className="stamp" viewBox="0 0 150 96" aria-hidden="true">
      <defs>
        <filter id="ink" x="-5%" y="-5%" width="110%" height="110%">
          <feTurbulence type="fractalNoise" baseFrequency="0.85" numOctaves="2" seed="7" result="n" />
          <feColorMatrix in="n" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  -3 0 0 0 2.75" result="m" />
          <feComposite in="SourceGraphic" in2="m" operator="in" result="c" />
          <feTurbulence type="fractalNoise" baseFrequency="0.05" numOctaves="2" seed="2" result="w" />
          <feDisplacementMap in="c" in2="w" scale="3" xChannelSelector="R" yChannelSelector="G" />
        </filter>
      </defs>
      <g filter="url(#ink)" fill="none" stroke="#C3301B">
        <rect x="5" y="5" width="140" height="86" rx="12" strokeWidth="4.5" />
        <rect x="12" y="12" width="126" height="72" rx="7" strokeWidth="1.5" />
        <text x="75" y="58" textAnchor="middle" fill="#C3301B" stroke="none" fontFamily="Hind" fontWeight="700" fontSize="36">दर्ज</text>
        <text x="75" y="77" textAnchor="middle" fill="#C3301B" stroke="none" fontFamily="Hind" fontWeight="600" fontSize="13">{date}</text>
      </g>
    </svg>
  )
}
