import React, { useEffect, useMemo, useState } from 'react'
import AdminMap from './AdminMap.jsx'
import VerifyTicket from './VerifyTicket.jsx'
import RejectTicket from './RejectTicket.jsx'

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:8000'

const TYPE_LABELS = {
  hospital: 'Hospital',
  fire_station: 'Fire Station',
  police_station: 'Police Station',
  cdrrmo: 'CDRRMO',
  ambulance_base: 'Ambulance Base',
  barangay_hall: 'Barangay Hall',
}

function getProbabilityStyle(pct) {
  if (pct >= 75) {
    return {
      text: 'text-emerald-400',
      bar: 'bg-emerald-500',
    }
  }
  if (pct >= 50) {
    return {
      text: 'text-amber-400',
      bar: 'bg-amber-500',
    }
  }
  return {
    text: 'text-red-400',
    bar: 'bg-red-500',
  }
}

function normalizeAssignedFacility(fac) {
  if (!fac) return null
  const resolvedId = String(fac.id || fac._id || '').trim()
  if (!resolvedId) return null
  return {
    id: resolvedId,
    _id: resolvedId,
    name: fac.name || '',
    username: fac.username || '',
    facility_type: fac.facility_type || '',
    barangay: fac.barangay || '',
    address: fac.address || '',
    contact_number: fac.contact_number || '',
    latitude: fac.latitude ?? null,
    longitude: fac.longitude ?? null,
  }
}

function IncidentDetailsModal({ incident, onClose, onStatusChange, isUpdating, error }) {
  const [candidates, setCandidates] = useState([])
  const [allFacilities, setAllFacilities] = useState([])
  const [selectedFacilityId, setSelectedFacilityId] = useState('')
  const [loadingSuggestions, setLoadingSuggestions] = useState(false)

  useEffect(() => {
    if (!incident) return

    const lat = incident.latitude ?? incident.location?.coordinates?.[1]
    const lng = incident.longitude ?? incident.location?.coordinates?.[0]
    const incType = incident.incidentType || incident.incident_type || 'MEDICAL ASSISTANCE'
    const currentId = incident.id || incident._id

    const controller = new AbortController()
    setLoadingSuggestions(true)

    const params = new URLSearchParams({
      latitude: String(lat ?? 14.3323),
      longitude: String(lng ?? 121.082),
      incident_type: incType,
      top_k: '3',
    })
    if (currentId) {
      params.set('exclude_incident_id', String(currentId))
    }

    const nearestReq =
      lat != null && lng != null
        ? fetch(`${API_URL}/facilities/nearest?${params.toString()}`, {
            credentials: 'include',
            signal: controller.signal,
          }).then((res) => (res.ok ? res.json() : { candidates: [] }))
        : Promise.resolve({ candidates: [] })

    const allReq = fetch(`${API_URL}/facilities/map`, {
      credentials: 'include',
      signal: controller.signal,
    }).then((res) => (res.ok ? res.json() : []))

    Promise.all([nearestReq, allReq])
      .then(([nearestData, mapList]) => {
        if (controller.signal.aborted) return

        const rawCandidates = Array.isArray(nearestData?.candidates) ? nearestData.candidates : []
        const recId =
          nearestData?.recommended_facility?.id ||
          rawCandidates.find((c) => c.is_recommended)?.id ||
          rawCandidates[0]?.id

        const sortedTop3 = [...rawCandidates].sort((a, b) => {
          if (a.id === recId) return -1
          if (b.id === recId) return 1
          return a.distance_km - b.distance_km
        })

        const normalizedAll = Array.isArray(mapList) ? mapList : []
        setCandidates(sortedTop3)
        setAllFacilities(normalizedAll)

        const existingAssignedId =
          incident.assigned_facility?.id || incident.assigned_facility?._id || ''
        if (existingAssignedId) {
          setSelectedFacilityId(String(existingAssignedId))
        } else if (sortedTop3[0]?.id) {
          setSelectedFacilityId(String(sortedTop3[0].id))
        } else if (normalizedAll[0]?.id) {
          setSelectedFacilityId(String(normalizedAll[0].id))
        } else {
          setSelectedFacilityId('')
        }
      })
      .catch((err) => {
        if (err.name !== 'AbortError') {
          setCandidates([])
          setAllFacilities([])
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadingSuggestions(false)
      })

    return () => controller.abort()
  }, [incident])

  const otherFacilities = useMemo(() => {
    const topIds = new Set(candidates.map((c) => String(c.id)))
    return allFacilities.filter((f) => !topIds.has(String(f.id || f._id)))
  }, [candidates, allFacilities])

  const selectedFacility = useMemo(() => {
    const raw =
      candidates.find((c) => String(c.id) === String(selectedFacilityId)) ||
      allFacilities.find((f) => String(f.id || f._id) === String(selectedFacilityId)) ||
      candidates[0] ||
      allFacilities[0] ||
      null
    return normalizeAssignedFacility(raw)
  }, [selectedFacilityId, candidates, allFacilities])

  if (!incident) return null

  const recommendedFacility = candidates[0] || null
  const existingFacilityId = String(
    incident.assigned_facility?.id || incident.assigned_facility?._id || ''
  )
  const isReassigning =
    Boolean(selectedFacility?.id) &&
    existingFacilityId !== '' &&
    existingFacilityId !== String(selectedFacility.id)

  const handleDispatchStatusChange = (nextStatus) => {
    if (typeof onStatusChange === 'function') {
      return onStatusChange(nextStatus, selectedFacility)
    }
  }

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 bg-black/60 flex justify-center items-center p-4 z-50 overflow-y-auto"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="bg-zinc-900 p-5 rounded-2xl w-full max-w-xl border border-zinc-700 flex flex-col gap-3.5 text-white max-h-[92vh] overflow-y-auto"
      >
        {/* Header */}
        <div className="flex justify-between items-center border-b border-zinc-800 pb-2">
          <div>
            <h3 className="font-bold text-base text-red-500">Emergency Incident Details</h3>
            <p className="text-[11px] text-zinc-400">
              {incident.incidentType || incident.incident_type || 'Incident'} • Smart Dispatch
            </p>
          </div>
          <span
            onClick={onClose}
            className="material-symbols-outlined text-zinc-400 cursor-pointer hover:text-white"
          >
            close
          </span>
        </div>

        {/* Error Alert */}
        {error && (
          <p className="text-red-400 text-xs bg-red-500/10 border border-red-500/30 p-2 rounded-lg">
            {error}
          </p>
        )}

        {/* Citizen Metadata & Voicemail */}
        <div className="flex flex-col gap-2">
          <div className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-xs text-zinc-300 bg-zinc-800/50 p-3 rounded-xl border border-zinc-700">
            <p>
              <strong>Reference No:</strong>{' '}
              <span className="text-white">{incident.reference_no || incident.id}</span>
            </p>
            <p>
              <strong>Barangay:</strong> <span className="text-white">{incident.barangay}</span>
            </p>
            <p>
              <strong>Contact Email:</strong> <span className="text-white">{incident.email}</span>
            </p>
            <p>
              <strong>Contact No:</strong>{' '}
              <span className="text-white">{incident.contact_number}</span>
            </p>
            <p>
              <strong>Reported Time:</strong> <span className="text-white">{incident.time}</span>
            </p>
            <p>
              <strong>Status:</strong>{' '}
              <span className="text-amber-400 font-semibold uppercase">
                {incident.statusLabel}
              </span>
            </p>
            {incident.assigned_facility?.name && (
              <p className="col-span-2 pt-1 border-t border-zinc-700/70">
                <strong>Currently Assigned To:</strong>{' '}
                <span className="text-emerald-400 font-semibold">
                  {incident.assigned_facility.name}
                </span>
              </p>
            )}
          </div>

          {incident.voicemail_file_id ? (
            <div className="bg-zinc-800/80 p-3 rounded-xl border border-zinc-700 flex flex-col gap-1.5">
              <div className="flex mb-1 items-center gap-2 text-xs text-red-400 font-semibold">
                <span className="material-symbols-outlined text-base">record_voice_over</span>
                <span>Citizen Voicemail Recording</span>
              </div>
              <audio
                controls
                src={`${API_URL}/incidents/voicemail/${incident.voicemail_file_id}`}
                className="w-full h-8 rounded"
              />
            </div>
          ) : (
            <div className="bg-zinc-800/40 p-2 rounded-xl border border-zinc-800 text-center text-xs text-zinc-500">
              No voicemail recording attached.
            </div>
          )}
        </div>

        {/* Top 3 Ranked Facilities + Assignment Dropdown */}
        <div className="bg-zinc-800/60 p-3 rounded-xl border border-zinc-700 flex flex-col gap-2.5">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-1.5 text-xs font-bold text-amber-500">
              <span className="material-symbols-outlined text-base">psychology</span>
              <span>Top 3 Ranked Facilities & Assignment</span>
            </div>
            <span className="text-[10px] text-zinc-400">Distance • Load • Personnel</span>
          </div>

          {loadingSuggestions ? (
            <p className="text-xs text-zinc-400 py-2 text-center">
              Analyzing distance, active load, and available personnel...
            </p>
          ) : (
            <>
              {recommendedFacility && (
                <div className="px-3 py-2 rounded-lg bg-emerald-950/60 border border-emerald-500/40 flex items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="material-symbols-outlined text-emerald-400 text-base shrink-0">
                      verified
                    </span>
                    <div className="truncate">
                      <span className="text-emerald-300 font-semibold">#1 Recommended: </span>
                      <span className="text-white font-bold">{recommendedFacility.name}</span>
                    </div>
                  </div>
                  <span className="px-2 py-0.5 rounded-full bg-emerald-500/20 border border-emerald-500/40 text-emerald-300 font-extrabold text-xs shrink-0">
                    {recommendedFacility.acceptance_probability}%
                  </span>
                </div>
              )}

              {candidates.length > 0 && (
                <div className="flex flex-col gap-2">
                  {candidates.map((fac, idx) => {
                    const pct = fac.acceptance_probability ?? 0
                    const style = getProbabilityStyle(pct)
                    const isRecommended = idx === 0
                    const isSelected = String(fac.id) === String(selectedFacilityId)

                    return (
                      <button
                        key={fac.id}
                        type="button"
                        onClick={() => setSelectedFacilityId(String(fac.id))}
                        className={`w-full text-left p-2.5 rounded-xl border transition-all cursor-pointer ${
                          isSelected
                            ? 'bg-zinc-900 border-amber-500 ring-1 ring-amber-500/40'
                            : 'bg-zinc-900/70 border-zinc-700/80 hover:border-zinc-500'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span
                                className={`text-[11px] font-bold px-1.5 py-0.5 rounded ${
                                  isRecommended
                                    ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                                    : 'bg-zinc-700 text-zinc-200'
                                }`}
                              >
                                #{idx + 1} {isRecommended ? 'RECOMMENDED' : 'Option'}
                              </span>
                              <span className="font-bold text-xs text-white truncate">
                                {fac.name}
                              </span>
                            </div>
                            <p className="text-[11px] text-zinc-400 mt-0.5">
                              {TYPE_LABELS[fac.facility_type] || fac.facility_type} • {fac.barangay}
                            </p>
                          </div>

                          <div className="text-right shrink-0">
                            <span className={`text-sm font-extrabold ${style.text}`}>{pct}%</span>
                            <p className="text-[10px] text-zinc-400">Accept Chance</p>
                          </div>
                        </div>

                        <div className="w-full h-1.5 bg-zinc-800 rounded-full overflow-hidden my-2">
                          <div
                            className={`h-full rounded-full transition-all duration-300 ${style.bar}`}
                            style={{ width: `${pct}%` }}
                          />
                        </div>

                        <div className="grid grid-cols-3 gap-1.5 text-[11px] text-zinc-300 bg-zinc-800/70 px-2 py-1.5 rounded-lg">
                          <div>
                            <span className="text-zinc-400 block text-[10px]">Distance / ETA</span>
                            <span className="font-semibold text-white">
                              {fac.distance_km} km (~{fac.eta_minutes}m)
                            </span>
                          </div>
                          <div>
                            <span className="text-zinc-400 block text-[10px]">Active Requests</span>
                            <span
                              className={`font-semibold ${
                                fac.active_requests > 2 ? 'text-amber-400' : 'text-white'
                              }`}
                            >
                              {fac.active_requests} active
                            </span>
                          </div>
                          <div>
                            <span className="text-zinc-400 block text-[10px]">Personnel Free</span>
                            <span
                              className={`font-semibold ${
                                fac.available_personnel <= 1 ? 'text-red-400' : 'text-emerald-400'
                              }`}
                            >
                              {fac.available_personnel}/{fac.total_personnel} staff
                            </span>
                          </div>
                        </div>
                      </button>
                    )
                  })}
                </div>
              )}

              {/* Dropdown to Assign Top 3 Nearest OR Any Other Facility */}
              <div className="flex flex-col gap-1 pt-1 border-t border-zinc-700/70">
                <label className="text-[11px] font-semibold text-zinc-300 flex items-center justify-between">
                  <span>Assign Ticket to Facility:</span>
                  <span className="text-[10px] text-zinc-400">Saved upon Verify / Dispatch</span>
                </label>
                <select
                  value={selectedFacilityId}
                  onChange={(e) => setSelectedFacilityId(e.target.value)}
                  disabled={isUpdating}
                  className="w-full px-3 py-2 rounded-xl bg-zinc-900 border border-zinc-600 text-xs text-white focus:outline-none focus:border-red-500 cursor-pointer"
                >
                  {candidates.length > 0 && (
                    <optgroup label="Top 3 Recommended & Nearest Facilities">
                      {candidates.map((fac, idx) => (
                        <option key={fac.id} value={String(fac.id)}>
                          #{idx + 1} {idx === 0 ? '[Recommended] ' : ''}
                          {fac.name} ({fac.acceptance_probability}% • {fac.distance_km} km)
                        </option>
                      ))}
                    </optgroup>
                  )}

                  {otherFacilities.length > 0 && (
                    <optgroup label="Other Active Facilities">
                      {otherFacilities.map((fac) => {
                        const fId = String(fac.id || fac._id)
                        return (
                          <option key={fId} value={fId}>
                            {fac.name} — {TYPE_LABELS[fac.facility_type] || fac.facility_type} ({fac.barangay})
                          </option>
                        )
                      })}
                    </optgroup>
                  )}
                </select>
              </div>
            </>
          )}
        </div>

        {/* Isolated Incident Map */}
        <div className="w-full h-48 rounded-xl overflow-hidden border border-zinc-700">
          <AdminMap showFacilities={false} focusIncident={incident} />
        </div>

        {/* Action Buttons */}
        <div className="flex justify-between items-center gap-2 pt-1">
          <div className="flex items-center gap-2 flex-wrap">
            <VerifyTicket
              currentStatus={incident.rawStatus}
              selectedFacility={selectedFacility}
              onUpdateStatus={handleDispatchStatusChange}
              disabled={isUpdating || (incident.rawStatus === 'pending' && !selectedFacility)}
            />

            {isReassigning && incident.rawStatus !== 'pending' && (
              <button
                type="button"
                onClick={() => handleDispatchStatusChange('dispatched')}
                disabled={isUpdating}
                className="bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 border border-amber-500/40 py-2 px-3 rounded-xl text-xs font-semibold cursor-pointer transition-colors duration-200 disabled:opacity-50"
              >
                Reassign to {selectedFacility?.name}
              </button>
            )}

            <RejectTicket
              currentStatus={incident.rawStatus}
              onReject={handleDispatchStatusChange}
              disabled={isUpdating}
            />
          </div>

          <button
            type="button"
            onClick={onClose}
            disabled={isUpdating}
            className="bg-zinc-700 hover:bg-zinc-600 text-white py-2 px-3 rounded-xl text-xs font-semibold cursor-pointer transition-colors duration-200 disabled:opacity-50"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  )
}

export default IncidentDetailsModal