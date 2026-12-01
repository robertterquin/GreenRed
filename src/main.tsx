import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  const register = () => window.setTimeout(() => {
    void navigator.serviceWorker.register('/sw.js').catch(() => {
      // Browser storage restrictions may prevent offline launch.
    })
  })
  if (document.readyState === 'complete') register()
  else window.addEventListener('load', register, { once: true })
}
