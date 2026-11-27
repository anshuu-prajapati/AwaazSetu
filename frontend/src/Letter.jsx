import { API } from './api.js'
import { useEffect, useState } from 'react'
import { speak } from './voice.js'
import { Icon } from './Icons.jsx'

/** Printable formal English application for one complaint, at /#letter/<number>. */
export default function Letter({ number }) {
  const [letter, setLetter] = useState('')
  const [error, setError] = useState('')

  useEffect(() => {
    fetch(`${API}/api/letter/${number}`)
      .then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
      .then((d) => {
        setLetter(d.letter)
        speak('आपका पत्र तैयार है। प्रिंट करने के लिए प्रिंट बटन, या भेजने के लिए शेयर बटन दबाइए।')
      })
      .catch(() => setError('Letter could not be made. पत्र नहीं बन पाया।'))
  }, [number])

  async function share() {
    if (navigator.share) {
      try { await navigator.share({ title: `Complaint ${number}`, text: letter }) } catch { /* cancelled */ }
    } else {
      await navigator.clipboard?.writeText(letter)
      speak('पत्र कॉपी हो गया।')
    }
  }

  function download() {
    const url = URL.createObjectURL(new Blob([letter], { type: 'text/plain' }))
    const a = Object.assign(document.createElement('a'), { href: url, download: `complaint-${number}-letter.txt` })
    a.click()
    URL.revokeObjectURL(url)
  }

  return (
    <main className="letter-page">
      <div className="letter-actions">
        <a href="#" className="back"><Icon name="i-back" />वापस</a>
        <button onClick={() => window.print()} disabled={!letter}><Icon name="i-letter" />प्रिंट</button>
        <button onClick={share} disabled={!letter}><Icon name="i-share" />भेजिए</button>
        <button onClick={download} disabled={!letter}><Icon name="i-up" style={{ transform: 'rotate(180deg)' }} />डाउनलोड</button>
      </div>
      <p className="lhint">इसे प्रिंट करके नगर निगम दफ़्तर में दीजिए · Print and submit at the municipal office</p>
      {error && <p className="error">{error}</p>}
      {!letter && !error && <p className="loading">पत्र बन रहा है… Preparing your letter…</p>}
      {letter && <pre className="paper">{letter}</pre>}
    </main>
  )
}
