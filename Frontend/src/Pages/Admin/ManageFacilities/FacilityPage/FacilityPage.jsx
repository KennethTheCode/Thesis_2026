import React, { useCallback, useEffect, useState } from 'react'
import AdminMap from '../../AdminMap.jsx'
import Navbar from '../../../../Components/Navbar'
import { getMapFacilities, loginFacility } from '../Facilityapi.js'

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:8000'
const STORAGE_KEY = 'facility'

const RETURN_REASONS = [
  'No available responders / units at this time',
  'Incident requires specialized trauma / equipment',
  'Outside primary coverage area / closer facility available',
  'Capacity full — unable to accommodate',
]

function getStoredFacility() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw)
    if (parsed && (parsed.id || parsed._id) && parsed.name) {
      return parsed
    }
  } catch {
    // Ignore malformed storage
  }
  return null
}

function formatTime(isoString) {
  if (!isoString) return 'Just now'
  const date = new Date(isoString)
  if (Number.isNaN(date.getTime())) return String(isoString)
  return date.toLocaleString('en-PH', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
}

function getPriorityBadge(priority) {
  switch ((priority || '').toLowerCase()) {
    case 'critical':
      return 'bg-red-500/20 text-red-300 border-red-500/40'
    case 'high':
      return 'bg-orange-500/20 text-orange-300 border-orange-500/40'
    case 'medium':
      return 'bg-amber-500/20 text-amber-300 border-amber-500/40'
    default:
      return 'bg-blue-500/20 text-blue-300 border-blue-500/40'
  }
}

function FacilityWorkspace({ activeFacility, onLogoutFacility }) {
  const [facilityIncidents, setFacilityIncidents] = useState([])
  const [selectedIncident, setSelectedIncident] = useState(null)
  const [loading, setLoading] = useState(true)
  const [updatingRef, setUpdatingRef] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  // Return Ticket modal state
  const [returnTarget, setReturnTarget] = useState(null)
  const [returnReason, setReturnReason] = useState(RETURN_REASONS[0])
  const [customReason, setCustomReason] = useState('')
  const [returning, setReturning] = useState(false)

  const facilityId = String(activeFacility.id || activeFacility._id || '').trim()
  const facilityName = activeFacility.name
  const facilityUsername = (activeFacility.username || '').trim().toLowerCase()

  const loadFacilityIncidents = useCallback(async () => {
    try {
      const params = new URLSearchParams({
        status: 'verified,dispatched',
      })
      if (facilityId) params.set('facility_id', facilityId)
      if (facilityUsername) params.set('facility_username', facilityUsername)
      if (facilityName) params.set('facility_name', facilityName)

      const res = await fetch(`${API_URL}/incidents/facility-incidents?${params.toString()}`, {
        credentials: 'include',
      })
      if (!res.ok) throw new Error('Failed to load facility incidents.')
      const data = await res.json()
      const list = Array.isArray(data) ? data : []
      setFacilityIncidents(list)
      setSelectedIncident((prev) => {
        if (!prev) return list[0] || null
        return list.find((item) => item.reference_no === prev.reference_no) || list[0] || null
      })
      setError('')
    } catch (err) {
      setError(err.message || 'Unable to fetch assigned incidents.')
    } finally {
      setLoading(false)
    }
  }, [facilityId, facilityUsername, facilityName])

  useEffect(() => {
    setLoading(true)
    loadFacilityIncidents()
  }, [loadFacilityIncidents])

  // Real-time WebSocket refresh whenever an Admin assigns, updates, or receives a returned ticket
  useEffect(() => {
    const wsUrl = API_URL.replace(/^http/, 'ws') + '/incidents/ws'
    let socket
    try {
      socket = new WebSocket(wsUrl)
      socket.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data)
          if (
            msg?.event === 'FACILITY_INCIDENT_UPDATED' ||
            msg?.event === 'INCIDENT_STATUS_UPDATED' ||
            msg?.event === 'INCIDENT_RETURNED' ||
            msg?.event === 'VOICEMAIL_ATTACHED'
          ) {
            loadFacilityIncidents()
          }
        } catch {
          // Ignore non-JSON frames
        }
      }
    } catch {
      // Ignore WS failure; polling fallback handles updates
    }

    const interval = setInterval(loadFacilityIncidents, 10000)
    return () => {
      clearInterval(interval)
      if (socket && socket.readyState === WebSocket.OPEN) {
        socket.close()
      }
    }
  }, [loadFacilityIncidents])

  const handleStatusAction = async (inc, nextStatus) => {
    const refNo = inc.reference_no || inc.id
    setUpdatingRef(refNo)
    setError('')
    setNotice('')
    try {
      const res = await fetch(
        `${API_URL}/incidents/${encodeURIComponent(refNo)}/status`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({
            status: nextStatus,
            assigned_facility: inc.assigned_facility || {
              id: facilityId,
              username: facilityUsername,
              name: facilityName,
            },
          }),
        }
      )
      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        throw new Error(data.detail || 'Failed to update ticket status.')
      }
      await loadFacilityIncidents()
    } catch (err) {
      setError(err.message)
    } finally {
      setUpdatingRef('')
    }
  }

  const openReturnModal = (inc) => {
    setReturnTarget(inc)
    setReturnReason(RETURN_REASONS[0])
    setCustomReason('')
    setError('')
  }

  const handleConfirmReturn = async (e) => {
    e.preventDefault()
    if (!returnTarget || returning) return

    const refNo = returnTarget.reference_no || returnTarget.id
    const finalReason = customReason.trim() || returnReason

    setReturning(true)
    setError('')
    setNotice('')
    try {
      const res = await fetch(
        `${API_URL}/incidents/${encodeURIComponent(refNo)}/return`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({
            facility_id: facilityId,
            facility_username: facilityUsername,
            facility_name: facilityName,
            reason: finalReason,
          }),
        }
      )
      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        throw new Error(data.detail || 'Failed to return ticket to Command Center.')
      }

      setReturnTarget(null)
      setNotice(`Ticket ${refNo} returned to Command Center for reassignment.`)
      await loadFacilityIncidents()
    } catch (err) {
      setError(err.message)
    } finally {
      setReturning(false)
    }
  }

  return (
    <>
      <Navbar />
      <div className="mx-3 mt-2 px-4 py-2 rounded-xl bg-zinc-900 border border-zinc-700 flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-2.5 flex-wrap">
          <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
          <span className="font-bold text-white">{facilityName}</span>
          {facilityUsername && (
            <span className="px-2 py-0.5 rounded bg-zinc-800 border border-zinc-700 font-mono text-emerald-300 text-[11px]">
              @{facilityUsername}
            </span>
          )}
          <span className="text-zinc-400">• {activeFacility.barangay}</span>
          <span className="px-2 py-0.5 rounded-full bg-amber-500/15 border border-amber-500/30 text-amber-300 font-semibold text-[11px]">
            {facilityIncidents.length} Assigned {facilityIncidents.length === 1 ? 'Ticket' : 'Tickets'}
          </span>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={loadFacilityIncidents}
            className="px-2.5 py-1 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 border border-zinc-700 font-semibold transition-colors cursor-pointer"
          >
            Refresh
          </button>
          <button
            type="button"
            onClick={onLogoutFacility}
            className="px-3 py-1 rounded-lg bg-zinc-800 hover:bg-red-500/20 text-zinc-300 hover:text-red-400 border border-zinc-700 hover:border-red-500/40 font-semibold transition-colors cursor-pointer"
          >
            Switch Facility Account
          </button>
        </div>
      </div>

      <div className="flex flex-col lg:flex-row p-3 gap-3 h-[calc(100vh-132px)]">
        {/* Left Panel: Assigned facility_incidents Queue */}
        <div className="w-full lg:w-[440px] shrink-0 bg-zinc-900/95 border border-zinc-700 rounded-2xl p-4 flex flex-col gap-3 overflow-y-auto">
          <div className="flex items-center justify-between border-b border-zinc-800 pb-2.5">
            <div>
              <h2 className="text-sm font-bold text-white">{facilityName} — Dispatch Queue</h2>
              <p className="text-[11px] text-zinc-400">
                Incidents assigned to @{facilityUsername || facilityId}
              </p>
            </div>
            <span className="text-xs font-bold px-2 py-0.5 rounded bg-zinc-800 text-zinc-200 border border-zinc-700">
              {facilityIncidents.length}
            </span>
          </div>

          {error && (
            <p className="text-xs text-red-400 bg-red-500/10 border border-red-500/30 rounded-lg p-2">
              {error}
            </p>
          )}

          {notice && (
            <p className="text-xs text-emerald-300 bg-emerald-500/10 border border-emerald-500/30 rounded-lg p-2">
              {notice}
            </p>
          )}

          {loading ? (
            <p className="text-xs text-zinc-400 text-center py-8">
              Loading assigned facility incidents...
            </p>
          ) : facilityIncidents.length === 0 ? (
            <div className="flex-1 flex flex-col items-center justify-center text-center py-10 px-4 border border-dashed border-zinc-800 rounded-xl">
              <span className="material-symbols-outlined text-zinc-600 text-3xl mb-1">
                assignment_turned_in
              </span>
              <p className="text-xs font-semibold text-zinc-300">No active incidents assigned</p>
              <p className="text-[11px] text-zinc-500 mt-1">
                Tickets assigned to {facilityName} by Command Center will appear here immediately.
              </p>
            </div>
          ) : (
            <div className="flex flex-col gap-2.5">
              {facilityIncidents.map((inc) => {
                const isSelected = selectedIncident?.reference_no === inc.reference_no
                const isBusy = updatingRef === inc.reference_no
                const statusLower = (inc.status || '').toLowerCase()

                return (
                  <div
                    key={inc.reference_no || inc.id}
                    onClick={() => setSelectedIncident(inc)}
                    className={`p-3 rounded-xl border transition-all cursor-pointer flex flex-col gap-2 ${
                      isSelected
                        ? 'bg-zinc-800/90 border-red-500 ring-1 ring-red-500/40'
                        : 'bg-zinc-800/40 border-zinc-700/80 hover:border-zinc-500'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="text-xs font-bold text-white">
                            {inc.incident_type}
                          </span>
                          <span
                            className={`text-[10px] font-bold uppercase px-1.5 py-0.5 rounded border ${getPriorityBadge(
                              inc.priority
                            )}`}
                          >
                            {inc.priority}
                          </span>
                        </div>
                        <p className="text-[11px] font-mono text-zinc-400 mt-0.5">
                          {inc.reference_no} {inc.ticket_number ? `• ${inc.ticket_number}` : ''}
                        </p>
                      </div>

                      <span
                        className={`text-[10px] font-bold uppercase px-2 py-0.5 rounded-full border ${
                          statusLower === 'dispatched'
                            ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                            : 'bg-amber-500/20 text-amber-300 border-amber-500/40'
                        }`}
                      >
                        {statusLower}
                      </span>
                    </div>

                    <div className="grid grid-cols-2 gap-1 text-[11px] text-zinc-300 bg-zinc-900/70 p-2 rounded-lg border border-zinc-800">
                      <p>
                        <span className="text-zinc-500">Barangay:</span> {inc.barangay}
                      </p>
                      <p>
                        <span className="text-zinc-500">Contact:</span> {inc.contact_number}
                      </p>
                      <p className="col-span-2">
                        <span className="text-zinc-500">Assigned:</span>{' '}
                        {formatTime(inc.assigned_at || inc.created_at)}
                      </p>
                    </div>

                    {inc.voicemail_file_id && (
                      <audio
                        controls
                        onClick={(e) => e.stopPropagation()}
                        src={`${API_URL}/incidents/voicemail/${inc.voicemail_file_id}`}
                        className="w-full h-7 rounded"
                      />
                    )}

                    <div
                      className="flex flex-wrap items-center gap-2 pt-1"
                      onClick={(e) => e.stopPropagation()}
                    >
                      {statusLower !== 'dispatched' && (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => handleStatusAction(inc, 'dispatched')}
                          className="flex-1 py-1.5 px-2.5 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 border border-amber-500/40 text-xs font-bold transition-colors cursor-pointer disabled:opacity-50"
                        >
                          {isBusy ? 'Updating...' : 'Accept & Dispatch'}
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => handleStatusAction(inc, 'resolved')}
                        className="flex-1 py-1.5 px-2.5 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-300 border border-emerald-500/40 text-xs font-bold transition-colors cursor-pointer disabled:opacity-50"
                      >
                        {isBusy ? 'Updating...' : 'Mark Resolved'}
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => openReturnModal(inc)}
                        className="w-full py-1.5 px-2.5 rounded-lg bg-red-500/15 hover:bg-red-500/25 text-red-300 border border-red-500/40 text-xs font-bold transition-colors cursor-pointer disabled:opacity-50 flex items-center justify-center gap-1"
                      >
                        <span className="material-symbols-outlined text-sm">undo</span>
                        <span>Return Ticket to Admin</span>
                      </button>
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>

        {/* Right Panel: Live Map Focused on Facility's Assigned Incidents */}
        <div className="w-full h-full min-h-[420px] rounded-2xl overflow-hidden border border-zinc-700">
          <AdminMap
            showFacilities={false}
            incidentsOverride={facilityIncidents}
            focusIncident={selectedIncident}
          />
        </div>
      </div>

      {/* Return Ticket Confirmation Modal */}
      {returnTarget && (
        <div
          onClick={() => !returning && setReturnTarget(null)}
          className="fixed inset-0 bg-black/70 z-50 flex items-center justify-center p-4"
        >
          <form
            onSubmit={handleConfirmReturn}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md bg-zinc-900 border border-zinc-700 rounded-2xl p-5 flex flex-col gap-3.5 text-white shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-zinc-800 pb-2.5">
              <div className="flex items-center gap-2">
                <span className="material-symbols-outlined text-red-400">undo</span>
                <h3 className="text-sm font-bold text-white">Return Ticket to Command Center</h3>
              </div>
              <button
                type="button"
                disabled={returning}
                onClick={() => setReturnTarget(null)}
                className="text-zinc-400 hover:text-white cursor-pointer"
              >
                <span className="material-symbols-outlined text-lg">close</span>
              </button>
            </div>

            <div className="text-xs bg-zinc-800/70 border border-zinc-700 rounded-xl p-3 space-y-1">
              <p>
                <span className="text-zinc-400">Ticket:</span>{' '}
                <strong className="font-mono text-white">
                  {returnTarget.ticket_number || returnTarget.reference_no}
                </strong>
              </p>
              <p>
                <span className="text-zinc-400">Incident:</span>{' '}
                <strong className="text-amber-300">{returnTarget.incident_type}</strong> •{' '}
                {returnTarget.barangay}
              </p>
              <p className="text-[11px] text-zinc-400 pt-1">
                Returning this ticket removes it from <strong>{facilityName}</strong> and notifies
                Admin Dispatch to assign another facility.
              </p>
            </div>

            <div className="flex flex-col gap-1.5">
              <label className="text-xs font-semibold text-zinc-300">Reason for Return</label>
              <select
                value={returnReason}
                onChange={(e) => setReturnReason(e.target.value)}
                disabled={returning}
                className="px-3 py-2 rounded-xl bg-zinc-800 border border-zinc-700 text-xs text-white focus:outline-none focus:border-red-500 cursor-pointer"
              >
                {RETURN_REASONS.map((reason) => (
                  <option key={reason} value={reason}>
                    {reason}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex flex-col gap-1">
              <label className="text-[11px] text-zinc-400">
                Additional Note (Optional — overrides dropdown if filled)
              </label>
              <input
                type="text"
                value={customReason}
                onChange={(e) => setCustomReason(e.target.value)}
                disabled={returning}
                placeholder="e.g., Ambulance currently in transit, please dispatch nearest hospital"
                className="px-3 py-2 rounded-xl bg-zinc-800 border border-zinc-700 text-xs text-white focus:outline-none focus:border-red-500"
              />
            </div>

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={returning}
                onClick={() => setReturnTarget(null)}
                className="px-4 py-2 rounded-xl border border-zinc-600 text-zinc-300 hover:bg-zinc-800 text-xs font-semibold cursor-pointer disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={returning}
                className="px-4 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
              >
                {returning ? 'Returning Ticket...' : 'Confirm Return Ticket'}
              </button>
            </div>
          </form>
        </div>
      )}
    </>
  )
}

function FacilityPage({ facility = null }) {
  const [activeFacility, setActiveFacility] = useState(() => facility || getStoredFacility())
  const [availableFacilities, setAvailableFacilities] = useState([])
  const [username, setUsername] = useState('')
  const [passkey, setPasskey] = useState('Facility123')
  const [loggingIn, setLoggingIn] = useState(false)
  const [authError, setAuthError] = useState('')

  useEffect(() => {
    getMapFacilities()
      .then((list) => setAvailableFacilities(list))
      .catch(() => {})
  }, [])

  const handleLogin = async (e) => {
    e.preventDefault()
    if (!username.trim() || !passkey) return
    setLoggingIn(true)
    setAuthError('')
    try {
      const authenticated = await loginFacility({
        username: username.trim().toLowerCase(),
        passkey,
      })
      localStorage.setItem(STORAGE_KEY, JSON.stringify(authenticated))
      setActiveFacility(authenticated)
      setUsername('')
    } catch (err) {
      setAuthError(err.message)
    } finally {
      setLoggingIn(false)
    }
  }

  const handleLogoutFacility = () => {
    localStorage.removeItem(STORAGE_KEY)
    setActiveFacility(null)
    setAuthError('')
  }

  if (!activeFacility) {
    return (
      <>
        <Navbar />
        <div className="min-h-[calc(100vh-80px)] flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-zinc-900 border border-zinc-700 rounded-2xl p-6 flex flex-col gap-4 shadow-2xl">
            <div className="flex items-center gap-2.5 border-b border-zinc-800 pb-3">
              <span className="material-symbols-outlined text-red-500 text-3xl">
                local_hospital
              </span>
              <div>
                <h2 className="text-lg font-bold text-white">Facility Responder Portal</h2>
                <p className="text-xs text-zinc-400">
                  Sign in with your assigned Facility Username & Passkey
                </p>
              </div>
            </div>

            <form onSubmit={handleLogin} className="flex flex-col gap-3">
              <div className="flex flex-col gap-1">
                <label className="text-xs text-zinc-400">Facility Username</label>
                <input
                  type="text"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  required
                  placeholder="e.g., ospital-ng-binan"
                  className="px-3 py-2.5 rounded-lg bg-zinc-800 border border-zinc-700 text-sm font-mono text-emerald-300 focus:outline-none focus:border-red-500"
                />
              </div>

              {availableFacilities.length > 0 && (
                <div className="flex flex-col gap-1">
                  <label className="text-[11px] text-zinc-500">
                    Quick-fill from registered facilities:
                  </label>
                  <select
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    className="px-3 py-2 rounded-lg bg-zinc-800/80 border border-zinc-700 text-xs text-zinc-200 focus:outline-none focus:border-red-500 cursor-pointer"
                  >
                    <option value="">-- Select a facility username --</option>
                    {availableFacilities.map((f) => (
                      <option key={f.id} value={f.username}>
                        {f.username} ({f.name} — {f.barangay})
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div className="flex flex-col gap-1">
                <label className="text-xs text-zinc-400">Facility Passkey</label>
                <input
                  type="password"
                  value={passkey}
                  onChange={(e) => setPasskey(e.target.value)}
                  required
                  placeholder="Default: Facility123"
                  className="px-3 py-2.5 rounded-lg bg-zinc-800 border border-zinc-700 text-sm text-white focus:outline-none focus:border-red-500"
                />
              </div>

              {authError && (
                <p className="text-red-400 text-xs bg-red-500/10 border border-red-500/30 rounded-lg p-2.5">
                  {authError}
                </p>
              )}

              <button
                type="submit"
                disabled={loggingIn}
                className="w-full py-2.5 rounded-lg bg-red-600 hover:bg-red-700 text-white font-bold text-sm transition-colors cursor-pointer disabled:opacity-50"
              >
                {loggingIn ? 'Authenticating...' : 'Log In to Facility'}
              </button>
            </form>
          </div>
        </div>
      </>
    )
  }

  return (
    <FacilityWorkspace
      activeFacility={activeFacility}
      onLogoutFacility={handleLogoutFacility}
    />
  )
}

export default FacilityPage