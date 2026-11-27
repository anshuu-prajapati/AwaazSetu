import { API } from './api.js'
import logo from './assets/logo.webp'
import { useEffect, useState } from 'react'
import MapView from './MapView.jsx'
import { CATEGORY_ICON, Icon } from './Icons.jsx'

const STATUSES = [['Pending', 'p'], ['In Progress', 'i'], ['Resolved', 'r']]
const CAT_COLOR = {
  Garbage: ['#FBE3DC', '#B8371F'], Streetlight: ['#FCF0CC', '#8A5D00'], Water: ['#DFEBFB', '#2B66B8'],
  Road: ['#EEE6D8', '#5A4836'], Drainage: ['#DFF0E4', '#22663A'], Electricity: ['#F2E3F4', '#7A2D86'],
  Other: ['#EEE6D8', '#5A4836'],
}
const URG_COLOR = { high: '#D9452B', medium: '#E0A91F', low: '#3F9C5B' }
const KEY = 'awaazsetu-officer-key'
const readKey = () => { try { return localStorage.getItem(KEY) || '' } catch { return '' } }
const saveKey = (k) => { try { k ? localStorage.setItem(KEY, k) : localStorage.removeItem(KEY) } catch { /* private mode */ } }
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1)

function when(iso) {
  const d = new Date(iso)
  const days = Math.floor((new Date().setHours(0, 0, 0, 0) - new Date(d).setHours(0, 0, 0, 0)) / 864e5)
  const hm = d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: false })
  if (days <= 0) return `Today, ${hm}`
  if (days === 1) return `Yesterday, ${hm}`
  return `${days} days ago`
}

export default function Admin() {
  const [data, setData] = useState({ tickets: [], points: [] })
  const [view, setView] = useState('map')
  const [filter, setFilter] = useState('open')
  const [error, setError] = useState('')
  const [loadedAt, setLoadedAt] = useState(Date.now())
  const [now, setNow] = useState(Date.now())

  async function load() {
    try {
      const res = await fetch(`${API}/api/admin`)
      setData(await res.json())
      setLoadedAt(Date.now())
      setError('')
    } catch {
      setError('Could not reach the server. Retrying…')
    }
  }

  useEffect(() => {
    load()
    const t = setInterval(load, 5000) // new voice complaints show up without refreshing
    const c = setInterval(() => setNow(Date.now()), 1000)
    return () => { clearInterval(t); clearInterval(c) }
  }, [])

  async function setStatus(no, status) {
    // Changing a status needs the officer key when the server sets ADMIN_TOKEN.
    const send = () => fetch(`${API}/api/admin/${no}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', 'X-Admin-Token': readKey() },
      body: JSON.stringify({ status }),
    })
    let res = await send()
    if (res.status === 401) {
      const key = window.prompt('Officer key')
      if (!key) return
      saveKey(key.trim())
      res = await send()
      if (res.status === 401) { saveKey(''); setError('Wrong officer key.'); return }
    }
    load()
  }

  const { tickets, points } = data
  const open = tickets.filter((t) => t.status !== 'Resolved')
  const shown = filter === 'open' ? open : tickets
  const by = (s) => tickets.filter((t) => t.status === s).length
  const counts = [
    ['High urgency (open)', open.filter((t) => t.urgency === 'high').length, '#D9452B'],
    ['Pending', by('Pending'), '#E0A91F'],
    ['In Progress', by('In Progress'), '#2B66B8'],
    ['Resolved', by('Resolved'), '#3F9C5B'],
  ]
  const escalated = open.filter((t) => t.escalation_level > 0).length

  return (
    <div className="desk">
      <header>
        <div className="l">
          <img className="mark" src={logo} alt="AwaazSetu" />
          <b>AwaazSetu</b><span className="w">Officer desk · Nagar Nigam</span>
        </div>
        <div className="r">
          <span><span className="ld" />Live · updated <b>{Math.max(0, Math.round((now - loadedAt) / 1000))}</b>s ago</span>
          <a href="#" className="hl">Citizen app ↗</a>
        </div>
      </header>

      <main>
        {error && <p className="error">{error}</p>}
        <div className="counts">
          {counts.map(([k, v, c]) => (
            <div key={k} className="count"><div className="k"><i style={{ background: c }} />{k}</div><div className="v">{v}</div></div>
          ))}
        </div>

        <div className="bar">
          <h3>Complaints <span>{tickets.length} tickets · {points.length} open reports on map{escalated ? ` · ${escalated} escalated` : ''}</span></h3>
          <div className="segs">
            {view === 'table' && (
              <div className="seg">
                <button className={filter === 'open' ? 'on' : ''} onClick={() => setFilter('open')}>Open · {open.length}</button>
                <button className={filter === 'all' ? 'on' : ''} onClick={() => setFilter('all')}>All · {tickets.length}</button>
              </div>
            )}
            <div className="seg">
              <button className={view === 'map' ? 'on' : ''} onClick={() => setView('map')}>Map</button>
              <button className={view === 'table' ? 'on' : ''} onClick={() => setView('table')}>Table</button>
            </div>
          </div>
        </div>

        {view === 'map' ? (
          <MapView tickets={tickets} points={points} />
        ) : (
          <>
            <div className="tablewrap">
              <table>
                <thead>
                  <tr>
                    <th style={{ width: 70 }}>No.</th><th style={{ width: 150 }}>Category</th><th style={{ width: 100 }}>Urgency</th>
                    <th>Summary</th><th style={{ width: 200 }}>Location</th><th style={{ width: 150 }}>Filed</th><th style={{ width: 290 }}>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map((r) => {
                    const [bg, fg] = CAT_COLOR[r.category] || CAT_COLOR.Other
                    const escalatedRow = r.escalation_level > 0 && r.status !== 'Resolved'
                    return (
                      <tr key={r.id} className={r.status === 'Resolved' ? 'res' : escalatedRow ? 'esc' : ''}>
                        <td className="cno">{r.complaint_no}</td>
                        <td>
                          <div className="cat">
                            <span className="ci" style={{ background: bg, color: fg }}><Icon name={CATEGORY_ICON[r.category] || 'c-other'} /></span>
                            {r.category}
                          </div>
                        </td>
                        <td><span className="urg"><i style={{ background: URG_COLOR[r.urgency] }} />{cap(r.urgency)}</span></td>
                        <td>
                          <div className="sumrow">
                            <div>
                              <div className="sum">{r.summary_en}</div>
                              <div className="chips">
                                {r.group_size > 1 && <span className="rep"><Icon name="i-people" size={14} />{r.group_size} reports</span>}
                                <a className="mini" href={`#letter/${r.complaint_no}`}>Formal letter</a>
                              </div>
                              {r.transcript && (
                                <details className="orig"><summary>Original words</summary><q>{r.transcript}</q></details>
                              )}
                            </div>
                            {r.photo_path && (
                              <a className="ph" href={API + r.photo_path} target="_blank" rel="noreferrer" title={r.photo_note || ''}>
                                <img src={API + r.photo_path} alt="Complaint photo" />
                                <span className={r.photo_verified === 1 ? 'ok' : r.photo_verified === 0 ? 'bad' : ''}>
                                  {r.photo_verified === 1 ? 'Matches' : r.photo_verified === 0 ? 'Mismatch' : 'Unchecked'}
                                </span>
                              </a>
                            )}
                          </div>
                        </td>
                        <td className="lc">
                          {r.location_text || <span className="faint">GPS only</span>}
                          {r.lat != null && (
                            <><br /><a href={`https://www.google.com/maps?q=${r.lat},${r.lng}`} target="_blank" rel="noreferrer">
                              Open in Maps <Icon name="i-ext" size={12} style={{ strokeWidth: 2.6 }} />
                            </a></>
                          )}
                        </td>
                        <td className="tm">
                          {when(r.created_at)}
                          <div className={`asg${escalatedRow ? ' up' : ''}`}>
                            {escalatedRow && <Icon name="i-up" size={13} style={{ strokeWidth: 2.6 }} />}{r.assigned_to}
                          </div>
                        </td>
                        <td>
                          <div className="ss">
                            {STATUSES.map(([s, c]) => (
                              <button key={s} className={`${c}${r.status === s ? ' on' : ''}`} onClick={() => setStatus(r.complaint_no, s)}>{s}</button>
                            ))}
                          </div>
                        </td>
                      </tr>
                    )
                  })}
                  {!shown.length && <tr><td colSpan={7} className="empty">No complaints yet.</td></tr>}
                </tbody>
              </table>
            </div>
            <div className="foot">
              <span>Complaints are filed only after the citizen says “haan”. Status changes apply to every duplicate report.</span>
              <span>Showing <b>{shown.length} of {tickets.length}</b></span>
            </div>
          </>
        )}
      </main>
    </div>
  )
}
