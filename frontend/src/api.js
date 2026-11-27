// Where the backend lives. Empty = same origin (EC2 / local dev with the Vite proxy).
// The GitHub Pages build sets VITE_API_BASE=https://awaazsetu.anshu.tech.
export const API = (import.meta.env.VITE_API_BASE || '').replace(/\/$/, '')
