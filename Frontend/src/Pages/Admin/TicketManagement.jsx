import React, { useEffect, useState, useCallback, useMemo } from 'react'
import { getIncidentWSUrl, getMapIncidents, updateIncidentStatus } from './Incidents/IncidentApi.js'
import { STATUS_BADGE, formatIncident } from './incidentHelpers.js'
import IncidentTicketItem from './IncidentTicketItem.jsx'
import IncidentDetailsModal from './IncidentDetailsModal.jsx'

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:8000'
const TERMINAL_STATUSES = new Set(['resolved', 'rejected', 'closed', 'cancelled'])

function isActiveTicket(inc) {
  const status = (inc?.rawStatus || inc?.status || '').toLowerCase()
  return !TERMINAL_STATUSES.has(status)
}

function matchesFacilityScope(inc, { facilityId, facilityName, barangay }) {
  if (!facilityId && !facilityName && !barangay) return true

  const af = inc?.assigned_facility || {}
  const assignedId = String(af.id || af._id || inc?.assigned_facility_id || '')
  const assignedName = (af.name || inc?.assigned_facility_name || '').trim().toLowerCase()
  const assignedBarangay = (af.barangay || inc?.barangay || '').trim().toLowerCase()

  if (facilityId && assignedId && String(facilityId) === assignedId) return true
  if (facilityName && assignedName && facilityName.trim().toLowerCase() === assignedName) return true
  if (!facilityId && !facilityName && barangay && barangay.trim().toLowerCase() === assignedBarangay) {
    return true
  }

  return false
}

async function syncFacilityIncidentLink(incident, facilityPayload, status) {
  const facId = String(facilityPayload?.id || facilityPayload?._id || '').trim()
  if (!facId || !incident?.reference_no) return

  const res = await fetch(`${API_URL}/incidents/facility-incidents`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify({
      incident_id: String(incident.id || incident._id || ''),
      reference_no: incident.reference_no,
      ticket_number: incident.ticket_number || null,
      facility_id: facId,
      facility_username: (facilityPayload.username || '').trim().toLowerCase(),
      facility_name: facilityPayload.name || '',
      status: (status || 'verified').toLowerCase(),
    }),
  })

  if (!res.ok) {
    const errData = await res.json().catch(() => ({}))
    throw new Error(errData.detail || 'Failed to post incident to facility_incidents.')
  }
  return res.json()
}

function TicketManagement({
  title,
  facilityId = null,
  facilityName = null,
  barangay = null,
  allowedStatuses = null,
  onTicketUpdated,
}) {
  const [selectedIncident, setSelectedIncident] = useState(null)
  const [incidents, setIncidents] = useState([])
  const [isUpdating, setIsUpdating] = useState(false)
  const [actionError, setActionError] = useState('')
  const [returnAlert, setReturnAlert] = useState(null)

  const isFacilityView = Boolean(facilityId || facilityName || barangay)
  const headerTitle = title || (isFacilityView ? 'Assigned Tickets' : 'Recent Incidents')

  const allowedStatusSet = useMemo(() => {
    if (!Array.isArray(allowedStatuses) || allowedStatuses.length === 0) return null
    return new Set(allowedStatuses.map((s) => s.toLowerCase()))
  }, [allowedStatuses])

  const shouldDisplayTicket = useCallback(
    (inc) => {
      if (!isActiveTicket(inc)) return false
      const status = (inc?.rawStatus || inc?.status || '').toLowerCase()
      if (allowedStatusSet && !allowedStatusSet.has(status)) return false
      return matchesFacilityScope(inc, { facilityId, facilityName, barangay })
    },
    [allowedStatusSet, facilityId, facilityName, barangay]
  )

  const loadTickets = useCallback(async () => {
    try {
      const data = await getMapIncidents()
      const filtered = (Array.isArray(data) ? data : [])
        .filter((inc) => shouldDisplayTicket(inc))
        .map((inc) => ({
          ...formatIncident(inc),
          returned_by: inc.returned_by || null,
          return_reason: inc.return_reason || null,
        }))
      setIncidents(filtered)
    } catch (err) {
      console.error('Failed to load tickets:', err)
    }
  }, [shouldDisplayTicket])

  useEffect(() => {
    loadTickets()
  }, [loadTickets])

  useEffect(() => {
    let ws
    let reconnectTimer
    let isUnmounted = false

    const connectWS = () => {
      ws = new WebSocket(getIncidentWSUrl())

      ws.onmessage = (event) => {
        try {
          const payload = JSON.parse(event.data)

          if (payload.event === 'NEW_INCIDENT' || payload.event === 'INCIDENT_CREATED') {
            if (payload.data && shouldDisplayTicket(payload.data)) {
              const newItem = formatIncident(payload.data, true)
              setIncidents((prev) =>
                prev.some((item) => item.reference_no === newItem.reference_no)
                  ? prev
                  : [newItem, ...prev]
              )
            }
            loadTickets()
          }

          if (payload.event === 'INCIDENT_RETURNED') {
            const { reference_no, returned_by, return_reason } = payload.data || {}
            const badge = STATUS_BADGE.pending

            if (!isFacilityView && reference_no) {
              setReturnAlert({
                reference_no,
                facilityName: returned_by?.name || 'Facility',
                reason: return_reason || 'Returned for reassignment',
              })
            }

            loadTickets()

            setIncidents((prev) =>
              prev.map((item) =>
                item.reference_no === reference_no
                  ? {
                      ...item,
                      rawStatus: 'pending',
                      statusLabel: badge.label,
                      statusBg: badge.style,
                      assigned_facility: null,
                      returned_by: returned_by || null,
                      return_reason: return_reason || null,
                    }
                  : item
              )
            )

            setSelectedIncident((prev) =>
              prev && prev.reference_no === reference_no
                ? {
                    ...prev,
                    rawStatus: 'pending',
                    statusLabel: badge.label,
                    statusBg: badge.style,
                    assigned_facility: null,
                    returned_by: returned_by || null,
                    return_reason: return_reason || null,
                  }
                : prev
            )
          }

          if (
            payload.event === 'INCIDENT_STATUS_UPDATED' ||
            payload.event === 'FACILITY_INCIDENT_UPDATED'
          ) {
            const {
              reference_no,
              status,
              assigned_facility,
              returned_by,
              return_reason,
            } = payload.data || {}
            const isTerminal = TERMINAL_STATUSES.has((status || '').toLowerCase())
            const badge = STATUS_BADGE[status] || STATUS_BADGE.pending

            loadTickets()

            setIncidents((prev) =>
              isTerminal
                ? prev.filter((item) => item.reference_no !== reference_no)
                : prev.map((item) =>
                    item.reference_no === reference_no
                      ? {
                          ...item,
                          rawStatus: status,
                          statusLabel: badge.label,
                          statusBg: badge.style,
                          assigned_facility:
                            assigned_facility !== undefined
                              ? assigned_facility
                              : item.assigned_facility,
                          returned_by:
                            returned_by !== undefined ? returned_by : item.returned_by,
                          return_reason:
                            return_reason !== undefined ? return_reason : item.return_reason,
                        }
                      : item
                  )
            )

            setSelectedIncident((prev) => {
              if (!prev || prev.reference_no !== reference_no) return prev
              const updated = {
                ...prev,
                rawStatus: status,
                statusLabel: badge.label,
                statusBg: badge.style,
                assigned_facility:
                  assigned_facility !== undefined
                    ? assigned_facility
                    : prev.assigned_facility,
                returned_by: returned_by !== undefined ? returned_by : prev.returned_by,
                return_reason:
                  return_reason !== undefined ? return_reason : prev.return_reason,
              }
              if (isTerminal) {
                setTimeout(() => setSelectedIncident(null), 1000)
              }
              return updated
            })
          }

          if (payload.event === 'VOICEMAIL_ATTACHED') {
            const { reference_no, voicemail_file_id } = payload.data || {}
            setIncidents((prev) =>
              prev.map((item) =>
                item.reference_no === reference_no ? { ...item, voicemail_file_id } : item
              )
            )
            setSelectedIncident((prev) =>
              prev && prev.reference_no === reference_no ? { ...prev, voicemail_file_id } : prev
            )
          }
        } catch (e) {
          console.error('Ticket WS parsing error', e)
        }
      }

      ws.onclose = () => {
        if (!isUnmounted) {
          reconnectTimer = setTimeout(() => {
            loadTickets()
            connectWS()
          }, 2000)
        }
      }
    }

    connectWS()

    return () => {
      isUnmounted = true
      clearTimeout(reconnectTimer)
      if (ws) ws.close()
    }
  }, [loadTickets, shouldDisplayTicket, isFacilityView])

  const handleOpenModal = (incident) => {
    setActionError('')
    setSelectedIncident(incident)
  }

  const handleCloseModal = useCallback(
    (e) => {
      if (e) e.stopPropagation()
      if (isUpdating) return
      setSelectedIncident(null)
      setActionError('')
    },
    [isUpdating]
  )

  const handleStatusChange = async (newStatus, assignedFacility = null) => {
    if (!selectedIncident || isUpdating) return

    setIsUpdating(true)
    setActionError('')
    const refNo = selectedIncident.reference_no

    const rawFacility = assignedFacility || selectedIncident.assigned_facility || null
    const facilityPayload = rawFacility
      ? {
          id: String(rawFacility.id || rawFacility._id || ''),
          _id: String(rawFacility.id || rawFacility._id || ''),
          username: (rawFacility.username || '').trim().toLowerCase(),
          name: rawFacility.name || '',
          facility_type: rawFacility.facility_type || '',
          barangay: rawFacility.barangay || '',
          contact_number: rawFacility.contact_number || '',
          latitude: rawFacility.latitude ?? null,
          longitude: rawFacility.longitude ?? null,
        }
      : null

    try {
      await updateIncidentStatus(refNo, newStatus, facilityPayload)

      if (facilityPayload && facilityPayload.id) {
        await syncFacilityIncidentLink(selectedIncident, facilityPayload, newStatus)
      }

      setReturnAlert((prev) => (prev?.reference_no === refNo ? null : prev))

      const isTerminal = TERMINAL_STATUSES.has((newStatus || '').toLowerCase())
      const badge = STATUS_BADGE[newStatus] || STATUS_BADGE.pending

      if (isTerminal) {
        setIncidents((prev) => prev.filter((item) => item.reference_no !== refNo))
        setTimeout(() => setSelectedIncident(null), 1000)
      } else {
        setIncidents((prev) =>
          prev.map((item) =>
            item.reference_no === refNo
              ? {
                  ...item,
                  rawStatus: newStatus,
                  statusLabel: badge.label,
                  statusBg: badge.style,
                  returned_by: null,
                  return_reason: null,
                  ...(facilityPayload ? { assigned_facility: facilityPayload } : {}),
                }
              : item
          )
        )
        setSelectedIncident((prev) =>
          prev
            ? {
                ...prev,
                rawStatus: newStatus,
                statusLabel: badge.label,
                statusBg: badge.style,
                returned_by: null,
                return_reason: null,
                ...(facilityPayload ? { assigned_facility: facilityPayload } : {}),
              }
            : null
        )
      }

      onTicketUpdated?.(refNo, newStatus, facilityPayload)
    } catch (err) {
      setActionError(err.message || 'Failed to update incident status.')
      throw err
    } finally {
      setIsUpdating(false)
    }
  }

  return (
    <div className="h-full bg-zinc-900 w-[45vh] border border-zinc-700 rounded-xl p-2 overflow-hidden flex flex-col">
      <div className="border-b border-zinc-800 py-2 px-1 flex justify-between items-center">
        <div className="flex items-center gap-1.5">
          <p className="text-xs font-semibold text-white">{headerTitle}</p>
          <span className="px-1.5 py-0.5 rounded-full bg-zinc-800 text-[10px] font-bold text-zinc-300">
            {incidents.length}
          </span>
        </div>

        <div className="flex justify-center items-center cursor-pointer">
          <p className="text-[10px] font-semibold text-zinc-400">View All</p>
          <span className="material-symbols-outlined text-zinc-400" style={{ fontSize: '16px' }}>
            arrow_right_alt
          </span>
        </div>
      </div>

      {returnAlert && (
        <div className="mt-2 p-2.5 rounded-xl bg-amber-500/15 border border-amber-500/40 text-xs flex flex-col gap-1">
          <div className="flex items-center justify-between gap-2">
            <span className="font-bold text-amber-300 flex items-center gap-1">
              <span className="material-symbols-outlined text-sm">undo</span>
              Ticket Returned ({returnAlert.reference_no})
            </span>
            <button
              type="button"
              onClick={() => setReturnAlert(null)}
              className="text-zinc-400 hover:text-white cursor-pointer"
            >
              <span className="material-symbols-outlined text-sm">close</span>
            </button>
          </div>
          <p className="text-[11px] text-zinc-200">
            Returned by <strong>{returnAlert.facilityName}</strong>: {returnAlert.reason}
          </p>
          <button
            type="button"
            onClick={() => {
              const target = incidents.find((i) => i.reference_no === returnAlert.reference_no)
              if (target) handleOpenModal(target)
            }}
            className="mt-0.5 self-start px-2 py-1 rounded bg-amber-500/25 hover:bg-amber-500/35 text-amber-200 font-semibold text-[11px] cursor-pointer"
          >
            Assign Another Facility
          </button>
        </div>
      )}

      <div className="overflow-y-auto flex-1 divide-y divide-zinc-800/60">
        {incidents.length === 0 ? (
          <p className="text-zinc-500 text-xs text-center py-6">
            {isFacilityView
              ? 'No tickets currently assigned to this facility.'
              : 'No active incidents recorded.'}
          </p>
        ) : (
          incidents.map((item, idx) => (
            <div key={item.id || item.reference_no || idx} className="relative">
              <IncidentTicketItem item={item} onSelect={handleOpenModal} />
              {item.returned_by && (
                <div className="mx-2 mb-2 px-2.5 py-1 rounded-lg bg-amber-500/10 border border-amber-500/30 text-[10px] text-amber-300 flex items-center gap-1">
                  <span className="material-symbols-outlined text-xs">undo</span>
                  <span className="truncate">
                    Returned by {item.returned_by.name}: {item.return_reason}
                  </span>
                </div>
              )}
            </div>
          ))
        )}
      </div>

      <IncidentDetailsModal
        incident={selectedIncident}
        onClose={handleCloseModal}
        onStatusChange={handleStatusChange}
        isUpdating={isUpdating}
        error={actionError}
      />
    </div>
  )
}

export default TicketManagement