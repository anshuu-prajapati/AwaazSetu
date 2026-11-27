import { useEffect, useRef } from 'react'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'

window.L = L // leaflet.heat attaches itself to the global L
const heatReady = import('leaflet.heat')

const COLOR = { high: '#d62828', medium: '#e09f00', low: '#2a9d4b' }

/** Heatmap of every open report, plus one circle per ticket sized by its report count. */
export default function MapView({ tickets, points }) {
  const box = useRef(null)
  const map = useRef(null)
  const layers = useRef(null)
  const fitted = useRef(false)

  useEffect(() => {
    map.current = L.map(box.current, { zoomControl: true }).setView([26.85, 80.95], 12)
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; OpenStreetMap contributors',
    }).addTo(map.current)
    layers.current = L.layerGroup().addTo(map.current)
    return () => map.current.remove()
  }, [])

  useEffect(() => {
    let cancelled = false
    heatReady.then(() => {
      if (cancelled) return
      layers.current.clearLayers()
      if (points.length) {
        L.heatLayer(points, { radius: 28, blur: 22, maxZoom: 15, minOpacity: 0.35 }).addTo(layers.current)
      }
      const open = tickets.filter((t) => t.lat != null && t.status !== 'Resolved')
      for (const t of open) {
        L.circleMarker([t.lat, t.lng], {
          radius: 6 + Math.min(14, t.group_size * 1.5),
          color: '#fff', weight: 2, fillColor: COLOR[t.urgency] || COLOR.medium, fillOpacity: 0.9,
        })
          .bindPopup(
            `<b>#${t.complaint_no} · ${t.category}</b><br>${escapeHtml(t.summary_en)}<br>` +
            `👥 ${t.group_size} report(s) · ${t.status}<br>Assigned: ${t.assigned_to}`,
          )
          .addTo(layers.current)
      }
      if (!fitted.current && open.length) {
        map.current.fitBounds(open.map((t) => [t.lat, t.lng]), { padding: [40, 40], maxZoom: 15 })
        fitted.current = true
      }
    })
    return () => { cancelled = true }
  }, [tickets, points])

  return <div ref={box} className="map" />
}

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
}
