import React, { useEffect, useMemo, useRef, useState } from 'react'
import { MapContainer, TileLayer, Marker, Popup, Polyline, CircleMarker, Tooltip, useMap } from 'react-leaflet'
import 'leaflet/dist/leaflet.css'
import L from 'leaflet'
import { getMapFacilities } from '../Admin/ManageFacilities/Facilityapi'
import { FACILITY_TYPES, typeInfo } from '../Admin/ManageFacilities/Facilityoptions'

// Fix default Leaflet icon assets bug in Webpack/Vite
delete L.Icon.Default.prototype._getIconUrl
L.Icon.Default.mergeOptions({
  iconRetinaUrl: 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.7.1/images/marker-icon-2x.png',
  iconUrl: 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.7.1/images/marker-icon.png',
  shadowUrl: 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.7.1/images/marker-shadow.png',
})

// Capability mapping matching backend db_schema & facility.py
const INCIDENT_FACILITY_MAP = {
  FIRE: ['fire_station', 'cdrrmo'],
  'MEDICAL ASSISTANCE': ['ambulance_base', 'hospital', 'cdrrmo'],
  'AMBULANCE TRANSPORT': ['ambulance_base', 'hospital', 'cdrrmo'],
  VEHICULAR: ['ambulance_base', 'cdrrmo', 'police_station', 'hospital'],
  FLOOD: ['cdrrmo', 'fire_station'],
  WEATHER: ['cdrrmo'],
  EARTHQUAKE: ['cdrrmo', 'fire_station', 'hospital'],
  DROWNING: ['cdrrmo', 'ambulance_base', 'fire_station'],
  SHOOTING: ['police_station', 'ambulance_base', 'hospital'],
}

const RANK_STYLES = [
  { rank: 1, color: '#3b82f6', ring: 'rgba(59,130,246,0.45)', badge: 'bg-blue-600 text-white', pill: 'border-blue-500/60 bg-blue-500/20 text-blue-200' },
  { rank: 2, color: '#10b981', ring: 'rgba(16,185,129,0.40)', badge: 'bg-emerald-600 text-white', pill: 'border-emerald-500/50 bg-emerald-500/15 text-emerald-200' },
  { rank: 3, color: '#f59e0b', ring: 'rgba(245,158,11,0.40)', badge: 'bg-amber-600 text-white', pill: 'border-amber-500/50 bg-amber-500/15 text-amber-200' },
]

function haversineKm(lat1, lon1, lat2, lon2) {
  const R = 6371.0
  const toRad = (deg) => (deg * Math.PI) / 180
  const dLat = toRad(lat2 - lat1)
  const dLon = toRad(lon2 - lon1)
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
}

// Dynamically generate round colored pins per facility type & rank
const iconCache = {}
function facilityIcon(type, rankIndex = -1) {
  const isRanked = rankIndex >= 0 && rankIndex < 3
  const key = `${type}_${isRanked ? `rank_${rankIndex}` : 'normal'}`
  if (!iconCache[key]) {
    const { color, icon } = typeInfo(type)
    const size = rankIndex === 0 ? 38 : isRanked ? 34 : 30
    const rankStyle = isRanked ? RANK_STYLES[rankIndex] : null
    const ring = rankStyle
      ? `box-shadow:0 0 0 6px ${rankStyle.ring}, 0 2px 8px rgba(0,0,0,.6);`
      : 'box-shadow:0 1px 4px rgba(0,0,0,.5);'
    const rankBadge = rankStyle
      ? `<span style="position:absolute;top:-6px;right:-6px;background:${rankStyle.color};color:white;font-size:10px;font-weight:800;width:16px;height:16px;border-radius:9999px;border:1.5px solid white;display:flex;align-items:center;justify-content:center;">${rankStyle.rank}</span>`
      : ''

    iconCache[key] = L.divIcon({
      className: '',
      html: `<div style="position:relative;background:${color};width:${size}px;height:${size}px;border-radius:50%;border:2.5px solid white;${ring}display:flex;align-items:center;justify-content:center;">
               <span class="material-symbols-outlined" style="font-size:${isRanked ? 20 : 18}px;color:white;">${icon}</span>
               ${rankBadge}
             </div>`,
      iconSize: [size, size],
      iconAnchor: [size / 2, size / 2],
      popupAnchor: [0, -(size / 2)],
    })
  }
  return iconCache[key]
}

// Pulsing red SOS marker for the user's live location
const sosUserIcon = L.divIcon({
  className: '',
  html: `<div style="position:relative;width:28px;height:28px;display:flex;align-items:center;justify-content:center;">
           <span class="animate-ping" style="position:absolute;inset:0;border-radius:9999px;background:rgba(239,68,68,0.6);"></span>
           <div style="position:relative;background:#ef4444;width:22px;height:22px;border-radius:50%;border:2.5px solid white;display:flex;align-items:center;justify-content:center;">
             <span class="material-symbols-outlined" style="font-size:14px;color:white;">sos</span>
           </div>
         </div>`,
  iconSize: [28, 28],
  iconAnchor: [14, 14],
})

// Auto-adjust Leaflet canvas size when parent containers resize
function ResizeMap() {
  const map = useMap()
  useEffect(() => {
    const invalidate = () => map.invalidateSize()
    invalidate()
    const parent = map.getContainer().parentElement
    if (!parent) return undefined
    const observer = new ResizeObserver(() => invalidate())
    observer.observe(parent)
    return () => observer.disconnect()
  }, [map])
  return null
}

// Auto-frame the user SOS pin and all 3 closest facilities
function FrameSOSDispatch({ activeSOS, closestThree, streetRoutes }) {
  const map = useMap()
  useEffect(() => {
    if (!activeSOS?.latitude || !activeSOS?.longitude) return

    const points = [[activeSOS.latitude, activeSOS.longitude]]

    closestThree.forEach((fac) => {
      const facKey = String(fac.id || fac._id || fac.name)
      const route = streetRoutes[facKey]
      if (route?.positions?.length > 1) {
        points.push(...route.positions)
      } else if (fac.latitude && fac.longitude) {
        points.push([fac.latitude, fac.longitude])
      }
    })

    if (points.length > 1) {
      const bounds = L.latLngBounds(points)
      map.fitBounds(bounds, { padding: [65, 65], maxZoom: 16 })
    } else {
      map.flyTo([activeSOS.latitude, activeSOS.longitude], 15, { duration: 0.8 })
    }
  }, [activeSOS, closestThree, streetRoutes, map])
  return null
}

function UserMap({ refreshKey = 0, activeSOS = null }) {
  const mapWrapperRef = useRef(null)
  const centerCoordinates = [14.3323, 121.082] // Biñan City Center Coordinates
  const [facilities, setFacilities] = useState([])
  const [streetRoutes, setStreetRoutes] = useState({})
  const [selectedRank, setSelectedRank] = useState(0)
  const [error, setError] = useState('')

  // Fetch active facilities from backend MongoDB on mount
  useEffect(() => {
    let ignore = false
    getMapFacilities()
      .then((data) => {
        if (!ignore) {
          setFacilities(data)
          setError('')
        }
      })
      .catch((err) => {
        if (!ignore) setError(err.message)
      })

    return () => {
      ignore = true
    }
  }, [refreshKey])

  // Compute the 3 closest capability-matched facilities
  const closestThree = useMemo(() => {
    if (!activeSOS?.latitude || !activeSOS?.longitude) return []

    const incidentKey = (activeSOS.incidentType || activeSOS.incident_type || 'MEDICAL ASSISTANCE')
      .trim()
      .toUpperCase()
    const allowedTypes = INCIDENT_FACILITY_MAP[incidentKey] || []

    const backendList = Array.isArray(activeSOS.nearestFacilities)
      ? activeSOS.nearestFacilities
      : Array.isArray(activeSOS.candidates)
        ? activeSOS.candidates
        : []

    const filteredBackend = allowedTypes.length
      ? backendList.filter((f) => allowedTypes.includes(f.facility_type))
      : backendList

    if (filteredBackend.length >= 3) {
      return filteredBackend.slice(0, 3)
    }

    const seeded = [...filteredBackend]
    if (
      seeded.length === 0 &&
      activeSOS.nearestFacility &&
      (!allowedTypes.length || allowedTypes.includes(activeSOS.nearestFacility.facility_type))
    ) {
      seeded.push(activeSOS.nearestFacility)
    }

    const seen = new Set(seeded.map((f) => String(f.id || f._id || f.name)))
    const eligible = allowedTypes.length
      ? facilities.filter((f) => allowedTypes.includes(f.facility_type))
      : facilities
    const pool = eligible.length ? eligible : facilities

    const remaining = pool
      .filter((f) => !seen.has(String(f.id || f._id || f.name)))
      .map((f) => {
        const distKm = haversineKm(
          Number(activeSOS.latitude),
          Number(activeSOS.longitude),
          Number(f.latitude),
          Number(f.longitude)
        )
        return {
          ...f,
          distance_km: Number(distKm.toFixed(3)),
          eta_minutes: Math.max(1, Math.round((distKm / 30.0) * 60)),
        }
      })
      .sort((a, b) => a.distance_km - b.distance_km)

    return [...seeded, ...remaining].slice(0, 3)
  }, [activeSOS, facilities])

  useEffect(() => {
    setSelectedRank(0)
  }, [activeSOS?.id, activeSOS?.ticketNumber])

  // Fetch real street-level geometry from OSRM for all 3 closest facilities
  useEffect(() => {
    if (!activeSOS?.latitude || !activeSOS?.longitude || closestThree.length === 0) {
      setStreetRoutes({})
      return
    }

    const controller = new AbortController()

    Promise.all(
      closestThree.map(async (fac) => {
        const facKey = String(fac.id || fac._id || fac.name)
        if (!fac?.latitude || !fac?.longitude) return [facKey, null]

        const url = `https://router.project-osrm.org/route/v1/driving/${fac.longitude},${fac.latitude};${activeSOS.longitude},${activeSOS.latitude}?overview=full&geometries=geojson`
        try {
          const res = await fetch(url, { signal: controller.signal })
          const data = await res.json()
          const route = data?.routes?.[0]
          if (route?.geometry?.coordinates?.length) {
            const latLngs = route.geometry.coordinates.map(([lng, lat]) => [lat, lng])
            return [
              facKey,
              {
                positions: latLngs,
                distanceKm: (route.distance / 1000).toFixed(2),
                etaMinutes: Math.max(1, Math.round(route.duration / 60)),
              },
            ]
          }
        } catch (err) {
          if (err.name !== 'AbortError') return [facKey, null]
        }
        return [facKey, null]
      })
    ).then((entries) => {
      if (!controller.signal.aborted) {
        const next = {}
        entries.forEach(([key, val]) => {
          if (val) next[key] = val
        })
        setStreetRoutes(next)
      }
    })

    return () => controller.abort()
  }, [activeSOS?.latitude, activeSOS?.longitude, closestThree])

  return (
    <div className="flex flex-col w-full h-[calc(80vh-80px)] p-4 text-white rounded-lg shadow-lg">
      {/* Top 3 Closest Facilities Banner when SOS is Active */}
      {closestThree.length > 0 && (
        <div className="mb-2 px-3 py-2 rounded-lg bg-zinc-900/95  flex flex-col gap-2 text-xs">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <span className="w-2.5 h-2.5 rounded-full bg-blue-400 animate-ping inline-block" />
              <span className="text-blue-300 font-semibold">
                Top {closestThree.length} Closest Facilities Pinged:
              </span>
            </div>
            <span className="text-[11px] text-zinc-400">Click a facility to inspect</span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
            {closestThree.map((fac, idx) => {
              const facKey = String(fac.id || fac._id || fac.name)
              const route = streetRoutes[facKey]
              const dist = route ? route.distanceKm : fac.distance_km
              const eta = route ? route.etaMinutes : fac.eta_minutes
              const style = RANK_STYLES[idx] || RANK_STYLES[0]
              const isSelected = selectedRank === idx

              return (
                <button
                  key={facKey}
                  type="button"
                  onClick={() => setSelectedRank(idx)}
                  className={`text-left px-2.5 py-1.5 rounded border transition-all cursor-pointer ${
                    isSelected
                      ? `${style.pill} ring-1 ring-white/40`
                      : 'border-zinc-700 bg-zinc-800/70 hover:bg-zinc-800 text-zinc-200'
                  }`}
                >
                  <div className="flex items-center justify-between gap-1">
                    <span className="font-bold truncate">
                      #{idx + 1} {fac.name}
                    </span>
                    <span className="text-emerald-400 font-semibold whitespace-nowrap">
                      {dist} km (~{eta}m)
                    </span>
                  </div>
                  <div className="text-[11px] text-zinc-400 truncate">
                    {typeInfo(fac.facility_type).label}
                    {fac.contact_number ? ` • ${fac.contact_number}` : ''}
                  </div>
                </button>
              )
            })}
          </div>
        </div>
      )}

      {/* Leaflet Map Container */}
      <div
        ref={mapWrapperRef}
        className="w-full h-full rounded-lg overflow-hidden shadow-lg relative z-0 border border-zinc-700"
      >
        <MapContainer
          center={centerCoordinates}
          zoom={13}
          scrollWheelZoom={true}
          style={{ width: '100%', height: '100%' }}
        >
          <TileLayer
            attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
            url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
          />

          <ResizeMap />
          <FrameSOSDispatch
            activeSOS={activeSOS}
            closestThree={closestThree}
            streetRoutes={streetRoutes}
          />

          {/* Road-Snapped Dispatch Routes for Top 3 Closest Facilities */}
          {activeSOS?.latitude &&
            activeSOS?.longitude &&
            closestThree.map((fac, idx) => {
              if (!fac?.latitude || !fac?.longitude) return null
              const facKey = String(fac.id || fac._id || fac.name)
              const route = streetRoutes[facKey]
              const style = RANK_STYLES[idx] || RANK_STYLES[0]
              const dist = route ? route.distanceKm : fac.distance_km
              const eta = route ? route.etaMinutes : fac.eta_minutes
              const isPrimary = idx === selectedRank

              return (
                <Polyline
                  key={`route_${facKey}`}
                  positions={
                    route?.positions || [
                      [activeSOS.latitude, activeSOS.longitude],
                      [fac.latitude, fac.longitude],
                    ]
                  }
                  pathOptions={{
                    color: style.color,
                    weight: isPrimary ? 5 : 3.5,
                    dashArray: idx === 0 && route ? undefined : '10, 0',
                    opacity: isPrimary ? 10.95 : 0,
                  }}
                >
                  <Tooltip
                    permanent={isPrimary}
                    direction="center"
                    className="text-xs font-semibold"
                  >
                    #{idx + 1} {fac.name}: {dist} km • ~{eta} min
                  </Tooltip>
                </Polyline>
              )
            })}

          {/* Pulsing Ring Highlights on the Top 3 Closest Facilities */}
          {closestThree.map((fac, idx) => {
            if (!fac?.latitude || !fac?.longitude) return null
            const facKey = String(fac.id || fac._id || fac.name)
            const style = RANK_STYLES[idx] || RANK_STYLES[0]
            return (
              <CircleMarker
                key={`ring_${facKey}`}
                center={[fac.latitude, fac.longitude]}
                radius={idx === 0 ? 24 : 20}
                pathOptions={{
                  color: style.color,
                  fillColor: style.color,
                  fillOpacity: idx === selectedRank ? 2.25 : 0.12,
                  weight: idx === selectedRank ? 6 : 2.5,
                }}
              />
            )
          })}

          {/* User Active SOS Location Pin */}
          {activeSOS?.latitude && activeSOS?.longitude && (
            <Marker
              position={[activeSOS.latitude, activeSOS.longitude]}
              icon={sosUserIcon}
            >
              <Popup>
                <div className="text-neutral-900 text-xs p-1">
                  <h4 className="font-bold text-sm text-red-600 mb-1">Your Active SOS</h4>
                  <p><strong>Ticket:</strong> {activeSOS.ticketNumber || activeSOS.id}</p>
                  <p><strong>Barangay:</strong> {activeSOS.barangay}</p>
                  <p><strong>Type:</strong> {activeSOS.incidentType}</p>
                </div>
              </Popup>
            </Marker>
          )}

          {/* Render Active Facility Markers */}
          {facilities.map((facility) => {
            const facId = String(facility.id || facility._id || facility.name)
            const rankIndex = closestThree.findIndex(
              (c) => String(c.id || c._id || c.name) === facId
            )
            const isRanked = rankIndex !== -1
            const rankedFac = isRanked ? closestThree[rankIndex] : null
            const route = isRanked ? streetRoutes[facId] : null
            const displayDist = route ? route.distanceKm : rankedFac?.distance_km
            const style = isRanked ? RANK_STYLES[rankIndex] : null

            return (
              <Marker
                key={facId}
                position={[facility.latitude, facility.longitude]}
                icon={facilityIcon(facility.facility_type, rankIndex)}
              >
                <Popup>
                  <div className="text-neutral-900 text-xs p-1">
                    {isRanked && (
                      <div
                        className={`mb-1 px-1.5 py-0.5 rounded text-[10px] font-bold inline-block ${style.badge}`}
                      >
                        #{rankIndex + 1} CLOSEST FACILITY ({displayDist} km)
                      </div>
                    )}
                    <h4 className="font-bold text-sm text-red-600 mb-1">{facility.name}</h4>
                    <p><strong>Type:</strong> {typeInfo(facility.facility_type).label}</p>
                    <p><strong>Address:</strong> {facility.address}</p>
                    <p><strong>Barangay:</strong> {facility.barangay}</p>
                    <p><strong>Contact:</strong> {facility.contact_number}</p>
                  </div>
                </Popup>
              </Marker>
            )
          })}
        </MapContainer>

        {/* Facility Types Color Legend Overlay */}
        <div className="absolute bottom-2 left-2 z-[1000] bg-zinc-900/90 border border-zinc-700 rounded p-2 text-xs text-zinc-300 flex flex-col gap-1">
          {FACILITY_TYPES.map((t) => (
            <div key={t.value} className="flex items-center gap-2">
              <span className="inline-block w-3 h-3 rounded-full" style={{ background: t.color }} />
              {t.label}
            </div>
          ))}
        </div>

        {/* Error Notification Overlay */}
        {error && (
          <p className="absolute top-2 right-2 z-[1000] text-red-400 text-xs border border-red-500/30 bg-zinc-900/90 rounded p-2">
            Map Error: {error}
          </p>
        )}
      </div>
    </div>
  )
}

export default UserMap