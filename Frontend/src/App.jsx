import { useEffect, useState } from 'react'
import { BrowserRouter as Router, Routes, Route, Navigate, useLocation, useNavigate } from 'react-router-dom'

import LandingPage from './Pages/LandingPage'
import SignUp from './Pages/SignUp'
import UserPage from './Pages/Users/UserPage'
import AdminDashboard from './Pages/Admin/AdminDashboard'
import ManageFacilities from './Pages/Admin/ManageFacilities/ManageFacilities'
import ManageIncidents from './Pages/Admin/Incidents/ManageIncidents'
import ManageAnalytics from './Pages/Admin/Analytics/ManageAnalytics'
import CookieConsentBanner from './Components/CookieConsentBanner'

import FacilityPage from './Pages/Admin/ManageFacilities/FacilityPage/FacilityPage'

const API_BASE = import.meta.env.VITE_API_URL || 'http://localhost:8000'
const ADMIN_ROLES = new Set(['admin', 'responder', 'barangay_official'])

function getCachedUser() {
  try {
    return JSON.parse(localStorage.getItem('user')) || null
  } catch {
    return null
  }
}

function getCachedFacility() {
  try {
    const raw = localStorage.getItem('facility')
    if (!raw) return null
    const parsed = JSON.parse(raw)
    return parsed && (parsed.id || parsed._id) && parsed.name ? parsed : null
  } catch {
    return null
  }
}

function defaultRouteForRole(role) {
  const normalized = (role || '').toLowerCase()
  if (normalized === 'facility') return '/facilitypage'
  return ADMIN_ROLES.has(normalized) ? '/admin-dashboard' : '/user'
}

// Restores the HttpOnly cookie session silently on load and skips login/landing
function SessionBootstrap({ user, setUser, checkingSession, setCheckingSession }) {
  const navigate = useNavigate()
  const location = useLocation()

  useEffect(() => {
    let ignore = false

    fetch(`${API_BASE}/users/me`, { credentials: 'include' })
      .then((res) => (res.ok ? res.json() : Promise.reject(res.status)))
      .then((freshUser) => {
        if (ignore) return
        if ((freshUser?.role || '').toLowerCase() === 'facility') {
          localStorage.setItem('facility', JSON.stringify(freshUser))
          localStorage.removeItem('user')
          setUser(null)
        } else {
          localStorage.setItem('user', JSON.stringify(freshUser))
          setUser(freshUser)
        }

        if (location.pathname === '/' || location.pathname === '/signup') {
          navigate(defaultRouteForRole(freshUser.role), { replace: true })
        }
      })
      .catch(() => {
        if (ignore) return
        localStorage.removeItem('user')
        localStorage.removeItem('facility')
        setUser(null)
      })
      .finally(() => {
        if (!ignore) setCheckingSession(false)
      })

    return () => {
      ignore = true
    }
  }, [])

  useEffect(() => {
    if (location.pathname === '/' || location.pathname === '/signup') {
      if (user) {
        navigate(defaultRouteForRole(user.role), { replace: true })
      } else if (getCachedFacility()) {
        navigate('/facilitypage', { replace: true })
      }
    }
  }, [user, location.pathname, navigate])

  if (checkingSession && !user && !getCachedFacility() && (location.pathname === '/' || location.pathname === '/signup')) {
    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-zinc-900/90 text-xs text-zinc-400">
        Restoring ResQ:Biñan session...
      </div>
    )
  }

  return null
}

// Protects routes so unauthenticated visitors go back to LandingPage (/)
function ProtectedRoute({ user, checkingSession, requireAdmin = false, allowFacilitySession = false, children }) {
  const hasFacilitySession = allowFacilitySession && Boolean(getCachedFacility())

  if (!user && !hasFacilitySession && checkingSession) {
    return (
      <div className="min-h-screen flex items-center justify-center text-xs text-zinc-400">
        Verifying session...
      </div>
    )
  }

  if (!user && !hasFacilitySession) {
    return <Navigate to="/" replace />
  }

  const isAdmin = ADMIN_ROLES.has((user?.role || '').toLowerCase())
  if (requireAdmin && !isAdmin) {
    return <Navigate to="/user" replace />
  }

  return children
}

function App() {
  const [user, setUser] = useState(() => getCachedUser())
  const [checkingSession, setCheckingSession] = useState(true)

  return (
    <Router>
      <div className="min-h-screen sm:px-0 text-white bg-zinc-900 bg-[radial-gradient(ellipse_at_left,rgba(59,130,246,0.15),transparent_0%),radial-gradient(ellipse_at_bottom_right,rgba(139,92,246,0.10),transparent_45%),linear-gradient(to_right,rgba(156,163,175,0.07)_1px,transparent_1px),linear-gradient(to_bottom,rgba(156,163,175,0.07)_1px,transparent_1px)] bg-[size:auto,auto,30px_30px,30px_30px]">
        <SessionBootstrap
          user={user}
          setUser={setUser}
          checkingSession={checkingSession}
          setCheckingSession={setCheckingSession}
        />

        <CookieConsentBanner />

        <Routes>
          <Route path="/" element={<LandingPage />} />
          <Route path="/signup" element={<SignUp />} />

          <Route
            path="/user"
            element={
              <ProtectedRoute user={user} checkingSession={checkingSession}>
                <UserPage />
              </ProtectedRoute>
            }
          />

          <Route
            path="/admin-dashboard"
            element={
              <ProtectedRoute user={user} checkingSession={checkingSession} requireAdmin>
                <AdminDashboard />
              </ProtectedRoute>
            }
          />
          <Route
            path="/facilities"
            element={
              <ProtectedRoute user={user} checkingSession={checkingSession} requireAdmin>
                <ManageFacilities />
              </ProtectedRoute>
            }
          />
          <Route
            path="/incidents"
            element={
              <ProtectedRoute user={user} checkingSession={checkingSession} requireAdmin>
                <ManageIncidents />
              </ProtectedRoute>
            }
          />
          <Route
            path="/analytics"
            element={
              <ProtectedRoute user={user} checkingSession={checkingSession} requireAdmin>
                <ManageAnalytics />
              </ProtectedRoute>
            }
          />

          <Route
            path="/facilitypage"
            element={<FacilityPage />}
          />
        </Routes>
      </div>
    </Router>
  )
}

export default App