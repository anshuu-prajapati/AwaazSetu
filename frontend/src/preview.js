// Development only: open a screen with sample data, e.g. http://localhost:5173/?preview=filed
// (talk | filed | status). Not included in production builds.
const now = new Date().toISOString()
const items = [
  { category: 'Garbage', urgency: 'high', issue_hi: 'तीन दिन से कचरा नहीं उठा' },
  { category: 'Streetlight', urgency: 'medium', issue_hi: 'स्ट्रीट लाइट खराब है' },
]
const rows = [
  { ...items[0], complaint_no: 1004, status: 'In Progress', escalation_level: 1, group_size: 13, created_at: now },
  { ...items[1], complaint_no: 1005, status: 'Pending', escalation_level: 0, group_size: 1, created_at: now },
]

export function previewState() {
  const v = new URLSearchParams(window.location.search).get('preview')
  if (v === 'talk') {
    return {
      view: 'talk', askYesNo: true, mode: 'listening',
      chat: [
        { who: 'me', label: 'आपने कहा', text: 'हमारी गली में तीन दिन से कचरा नहीं उठा, और स्ट्रीट लाइट भी खराब है।' },
        { who: 'bot', text: 'मैंने 2 शिकायतें समझीं:', items, place: 'आपकी अभी की लोकेशन' },
        { who: 'bot', text: 'क्या यह सही है? हाँ या ना बोलिए।' },
      ],
    }
  }
  if (v === 'filed') return { view: 'filed', filed: rows, place: 'आपकी अभी की लोकेशन', lit: 1 }
  if (v === 'status') return { view: 'status', statusRows: rows }
  return null
}
