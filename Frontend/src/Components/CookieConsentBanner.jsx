import { useEffect, useState } from 'react'

const CONSENT_STORAGE_KEY = 'resq_cookie_consent'

export default function CookieConsentBanner() {
  const [visible, setVisible] = useState(false)

  useEffect(() => {
    const saved = localStorage.getItem(CONSENT_STORAGE_KEY)
    if (!saved) {
      setVisible(true)
    }
  }, [])

  const handleChoice = (choice) => {
    localStorage.setItem(
      CONSENT_STORAGE_KEY,
      JSON.stringify({
        status: choice, // 'accepted' | 'essential_only'
        timestamp: new Date().toISOString(),
      })
    )
    setVisible(false)
  }

  if (!visible) return null

  return (
    <div
      role="region"
      aria-label="Cookie consent"
      className="fixed bottom-0 w-full border-t border-zinc-700/90 bg-zinc-900/95 backdrop-blur-md p-10 shadow-2xl text-zinc-200"
    >
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-1 text-xs leading-relaxed">
          <div className="flex items-center gap-2 font-semibold text-white text-sm">
            <span className="material-symbols-outlined text-blue-400 text-base">cookie</span>
            <span>Essential Session Cookies</span>
          </div>
          <p className="text-zinc-400">
            <strong className="text-zinc-200">ResQ:Biñan</strong> uses an encrypted, strictly
            necessary <code className="text-blue-300">HttpOnly</code> cookie to keep your session
            active for up to <strong className="text-zinc-200">90 days</strong> so you can send
            one-tap SOS alerts without logging in again. No third-party tracking cookies are used.
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => handleChoice('essential_only')}
            className="cursor-pointer px-3 py-2 rounded-lg border border-zinc-700 bg-zinc-800 hover:bg-zinc-700 text-zinc-300 text-xs font-medium transition-colors"
          >
            Essential Only
          </button>
          <button
            type="button"
            onClick={() => handleChoice('accepted')}
            className="cursor-pointer px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold transition-colors shadow"
          >
            Accept Cookies
          </button>
        </div>
      </div>
    </div>
  )
}