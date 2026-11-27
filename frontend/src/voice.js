import { API } from './api.js'
// Browser voice helpers: listen() (speech-to-text), speak() (text-to-speech), getLocation(),
// plus low-bandwidth helpers: small Opus recordings and compressed photos.
//
// Normal mode: the browser's own speech recognition (Web Speech API, hi-IN).
// Low-bandwidth mode: record 16 kbps Opus (~2 KB per second of speech), upload it,
// and transcribe on the server with Whisper. Also used when the browser has no
// speech recognition (Firefox, some phones).

const LANG = 'hi-IN'
const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition
const canRecord = Boolean(window.MediaRecorder && navigator.mediaDevices?.getUserMedia)

export const canListen = Boolean(Recognition) || canRecord

export function vibrate(pattern = 80) {
  try { navigator.vibrate?.(pattern) } catch { /* not supported */ }
}

/** True on 2G/3G or when the phone's data saver is on. */
export function isSlowNetwork() {
  const c = navigator.connection
  return Boolean(c && (c.saveData || ['slow-2g', '2g', '3g'].includes(c.effectiveType)))
}

let stopCurrent = null

const unique = (list) => [...new Set(list.map((s) => (s || '').trim()).filter(Boolean))]

/**
 * Listen once. Resolves with { text, alts }: the best guess and every guess of the same sentence.
 *
 * dual: also record the audio and send it to Whisper on the server while the browser recogniser
 * runs. Accented or noisy Hindi is often misheard; two independent recognisers (plus up to 5
 * browser alternatives) give the AI much more to work with. If one of them fails, the other is used.
 * onPartial: called with live text while the person speaks.
 */
export async function listen({ lowBandwidth = false, dual = false, onPartial } = {}) {
  if (canRecord && (lowBandwidth || !Recognition)) {
    const t = await listenByRecording()
    return { text: t, alts: unique([t]) }
  }
  if (!Recognition) {
    const t = window.prompt('Voice input is not supported in this browser. Type what you would say:') || ''
    return { text: t, alts: unique([t]) }
  }
  const recorder = dual && canRecord ? await startRecorder() : null
  const browserAlts = await recognizeOnce(onPartial)
  let whisper = ''
  if (recorder) {
    const blob = await recorder.stop()
    // Skip near-silent clips: Whisper tends to invent words for silence.
    const enough = browserAlts.length ? 1500 : 6000
    if (blob && blob.size > enough) whisper = await transcribeBlob(blob)
  }
  const alts = unique([...browserAlts, whisper])
  return { text: alts[0] || '', alts }
}

function recognizeOnce(onPartial) {
  return new Promise((resolve) => {
    const rec = new Recognition()
    rec.lang = LANG
    rec.interimResults = Boolean(onPartial)
    rec.maxAlternatives = 5
    let finals = []
    rec.onstart = () => vibrate(80)
    rec.onresult = (e) => {
      const results = Array.from(e.results)
      finals = results.filter((r) => r.isFinal)
      onPartial?.(results.map((r) => r[0].transcript).join(' '))
    }
    rec.onerror = () => {}
    rec.onend = () => {
      vibrate([40, 60, 40])
      stopCurrent = null
      onPartial?.('')
      // Alternative k = the k-th guess of every final segment, joined.
      const n = Math.max(0, ...finals.map((r) => r.length))
      const alts = []
      for (let k = 0; k < n; k++) alts.push(finals.map((r) => r[Math.min(k, r.length - 1)].transcript).join(' '))
      resolve(unique(alts))
    }
    stopCurrent = () => rec.stop()
    rec.start()
  })
}

async function startRecorder() {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } })
    const rec = new MediaRecorder(stream, { ...(MIME && { mimeType: MIME }), audioBitsPerSecond: 16000 })
    const chunks = []
    rec.ondataavailable = (e) => e.data.size && chunks.push(e.data)
    rec.start()
    return {
      stop: () => new Promise((resolve) => {
        const done = () => { stream.getTracks().forEach((t) => t.stop()); resolve(new Blob(chunks, { type: rec.mimeType })) }
        if (rec.state === 'inactive') return done()
        rec.onstop = done
        rec.stop()
      }),
    }
  } catch {
    return null // microphone busy or not allowed: use the browser recogniser alone
  }
}

async function transcribeBlob(blob) {
  const ext = blob.type.includes('mp4') ? 'm4a' : blob.type.includes('ogg') ? 'ogg' : 'webm'
  const form = new FormData()
  form.append('audio', blob, `speech.${ext}`)
  try {
    const res = await fetch(`${API}/api/transcribe`, { method: 'POST', body: form })
    if (!res.ok) return ''
    return ((await res.json()).text || '').trim()
  } catch {
    return ''
  }
}

export function stopListening() {
  stopCurrent?.()
}

// --- Low-bandwidth: record locally, stop on silence, upload a tiny Opus file ---

const MIME = ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/mp4']
  .find((m) => window.MediaRecorder?.isTypeSupported?.(m)) || ''

async function listenByRecording() {
  let stream
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } })
  } catch {
    return ''
  }
  const blob = await new Promise((resolve) => {
    const rec = new MediaRecorder(stream, { ...(MIME && { mimeType: MIME }), audioBitsPerSecond: 16000 })
    const chunks = []
    rec.ondataavailable = (e) => e.data.size && chunks.push(e.data)
    rec.onstop = () => resolve(new Blob(chunks, { type: rec.mimeType }))

    // Simple voice-activity detection: stop 1.5 s after speech ends, or after 6 s of
    // silence at the start, or at 15 s maximum.
    const ctx = new AudioContext()
    const analyser = ctx.createAnalyser()
    ctx.createMediaStreamSource(stream).connect(analyser)
    const buf = new Float32Array(analyser.fftSize)
    const started = Date.now()
    let heard = false
    let lastLoud = Date.now()
    const timer = setInterval(() => {
      analyser.getFloatTimeDomainData(buf)
      const rms = Math.sqrt(buf.reduce((s, v) => s + v * v, 0) / buf.length)
      if (rms > 0.02) { heard = true; lastLoud = Date.now() }
      const now = Date.now()
      if ((heard && now - lastLoud > 1500) || (!heard && now - started > 6000) || now - started > 15000) finish()
    }, 100)
    function finish() {
      clearInterval(timer)
      stopCurrent = null
      if (rec.state !== 'inactive') rec.stop()
      ctx.close()
    }
    stopCurrent = finish
    rec.start()
    vibrate(80)
  })
  stream.getTracks().forEach((t) => t.stop())
  vibrate([40, 60, 40])
  if (blob.size < 1500) return '' // nothing but silence

  const ext = blob.type.includes('mp4') ? 'm4a' : blob.type.includes('ogg') ? 'ogg' : 'webm'
  const form = new FormData()
  form.append('audio', blob, `speech.${ext}`)
  try {
    const res = await fetch(`${API}/api/transcribe`, { method: 'POST', body: form })
    if (!res.ok) return ''
    return ((await res.json()).text || '').trim()
  } catch {
    return ''
  }
}

// --- Text to speech -------------------------------------------------------

let voice = null
function pickVoice() {
  const voices = window.speechSynthesis.getVoices()
  voice = voices.find((v) => v.lang === LANG && /google/i.test(v.name))
    || voices.find((v) => v.lang === LANG)
    || voices.find((v) => v.lang?.startsWith('hi'))
    || null
}
if ('speechSynthesis' in window) {
  pickVoice()
  window.speechSynthesis.onvoiceschanged = pickVoice
}

/** Speak Hindi text slowly and clearly. Resolves when finished. */
export function speak(text) {
  return new Promise((resolve) => {
    if (!('speechSynthesis' in window) || !text) return resolve()
    window.speechSynthesis.cancel()
    const u = new SpeechSynthesisUtterance(text)
    u.lang = LANG
    if (voice) u.voice = voice
    u.rate = 0.85
    u.pitch = 1
    u.onend = resolve
    u.onerror = resolve
    window.speechSynthesis.speak(u)
  })
}

// --- Location and photos -------------------------------------------------

/** GPS position, or null if denied / unavailable within 8 seconds. */
export function getLocation() {
  return new Promise((resolve) => {
    if (!navigator.geolocation) return resolve(null)
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ lat: p.coords.latitude, lng: p.coords.longitude }),
      () => resolve(null),
      { enableHighAccuracy: true, timeout: 8000, maximumAge: 60000 },
    )
  })
}

/** Shrink a camera photo to a small JPEG (~50-150 KB) before upload. */
export async function compressImage(file, { lowBandwidth = false } = {}) {
  const maxSide = lowBandwidth ? 640 : 1024
  const quality = lowBandwidth ? 0.5 : 0.7
  const bitmap = await createImageBitmap(file)
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(bitmap.width * scale)
  canvas.height = Math.round(bitmap.height * scale)
  canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality))
}

/** "1004" -> "1 0 0 4" so TTS reads each digit separately. */
export function spellDigits(n) {
  return String(n).split('').join(' ')
}
