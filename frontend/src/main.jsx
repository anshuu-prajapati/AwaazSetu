import { lazy, Suspense, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App.jsx'
import Letter from './Letter.jsx'
import { IconSprite } from './Icons.jsx'
import './fonts.css'
import './style.css'

// The officer dashboard (with the map library) loads only when opened,
// keeping the citizen app small on slow connections.
const Admin = lazy(() => import('./Admin.jsx'))

// "/" citizen app · "/#admin" officer desk · "/#letter/1004" formal letter
function Root() {
  const [hash, setHash] = useState(window.location.hash)
  useEffect(() => {
    const on = () => setHash(window.location.hash)
    window.addEventListener('hashchange', on)
    return () => window.removeEventListener('hashchange', on)
  }, [])
  const letter = hash.match(/^#letter\/(\d+)$/)
  return (
    <>
      <IconSprite />
      {hash === '#admin' ? <Suspense fallback={null}><Admin /></Suspense>
        : letter ? <Letter number={letter[1]} />
          : <App />}
    </>
  )
}

createRoot(document.getElementById('root')).render(<Root />)
