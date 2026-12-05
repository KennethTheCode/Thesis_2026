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

// Dynamically generate round colored pins per facility type
const iconCache = {}
function facilityIcon(type, isAssigned = false) {
  const key = `${type}_${isAssigned ? 'assigned' : 'normal'}`
  if (!iconCache[key]) {
    const { color, icon } = typeInfo(type)
    const size = isAssigned ? 38 : 30
    const ring = isAssigned
      ? 'box-shadow:0 0 0 6px rgba(16,185,129,0.45), 0 2px 8px rgba(0,0,0,.6);'
      : 'box-shadow:0 1px 4px rgba(0,0,0,.5);'
    const badge = isAssigned
      ? '<span style="position:absolute;top:-6px;right:-6px;background:#10b981;color:white;font-size:10px;font-weight:800;width:16px;height:16px;border-radius:9999px;border:1.5px solid white;display:flex;align-items:center;justify-content:center;">✓</span>'
      : ''

    iconCache[key] = L.divIcon({
      className: '',
      html: `<div style="position:relative;background:${color};width:${size}px;height:${size}px;border-radius:50%;border:2.5px solid white;${ring}display:flex;align-items:center;justify-content:center;">
               <span class="material-symbols-outlined" style="font-size:${isAssigned ? 20 : 18}px;color:white;">${icon}</span>
               ${badge}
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

// Auto-frame the user SOS pin and the accepted facility
function FrameSOSDispatch({ activeSOS, acceptedFacility, streetRoute }) {
  const map = useMap()
  useEffect(() => {
    if (!activeSOS?.latitude || !activeSOS?.longitude) return

    const points = [[activeSOS.latitude, activeSOS.longitude]]

    if (acceptedFacility) {
      if (streetRoute?.positions?.length > 1) {
        points.push(...streetRoute.positions)
      } else if (acceptedFacility.latitude && acceptedFacility.longitude) {
        points.push([acceptedFacility.latitude, acceptedFacility.longitude])
      }
    }

    if (points.length > 1) {
      const bounds = L.latLngBounds(points)
      map.fitBounds(bounds, { padding: [65, 65], maxZoom: 16 })
    } else {
      map.flyTo([activeSOS.latitude, activeSOS.longitude], 15, { duration: 0.8 })
    }
  }, [activeSOS, acceptedFacility, streetRoute, map])
  return null
}

function UserMap({ refreshKey = 0, activeSOS = null }) {
  const mapWrapperRef = useRef(null)
  const centerCoordinates = [14.3323, 121.082] // Biñan City Center Coordinates
  const [facilities, setFacilities] = useState([])
  const [streetRoute, setStreetRoute] = useState(null)
  const [error, setError] = useState('')

  // Fetch active facilities from backend MongoDB on mount
  useEffect(() => {
    let ignore = false
    getMapFacilities()
      .then((data) => {
        if (!ignore) {
          setFacilities(Array.isArray(data) ? data : [])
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

  // Display the assigned facility ONLY once the facility has accepted & dispatched the ticket
  const isFacilityAccepted = (activeSOS?.status || '').trim().toLowerCase() === 'dispatched'

  const acceptedFacility = useMemo(() => {
    const rawAssigned = activeSOS?.assigned_facility
    if (!isFacilityAccepted || !activeSOS?.latitude || !activeSOS?.longitude || !rawAssigned) {
      return null
    }

    const assignedId = String(rawAssigned.id || rawAssigned._id || '').trim()
    const assignedName = (rawAssigned.name || '').trim().toLowerCase()

    const matchedFromList = facilities.find(
      (f) =>
        (assignedId && String(f.id || f._id) === assignedId) ||
        (assignedName && (f.name || '').trim().toLowerCase() === assignedName)
    )

    const merged = {
      ...(matchedFromList || {}),
      ...rawAssigned,
      latitude: rawAssigned.latitude ?? matchedFromList?.latitude ?? null,
      longitude: rawAssigned.longitude ?? matchedFromList?.longitude ?? null,
    }

    if (merged.latitude == null || merged.longitude == null) return null

    const distKm = haversineKm(
      Number(activeSOS.latitude),
      Number(activeSOS.longitude),
      Number(merged.latitude),
      Number(merged.longitude)
    )

    return {
      ...merged,
      distance_km: Number(distKm.toFixed(3)),
      eta_minutes: Math.max(1, Math.round((distKm / 30.0) * 60)),
    }
  }, [activeSOS, facilities, isFacilityAccepted])

  // Fetch road-snapped route from OSRM ONLY after the facility accepts the ticket
  useEffect(() => {
    if (
      !activeSOS?.latitude ||
      !activeSOS?.longitude ||
      !acceptedFacility?.latitude ||
      !acceptedFacility?.longitude
    ) {
      setStreetRoute(null)
      return
    }

    const controller = new AbortController()
    const url = `https://router.project-osrm.org/route/v1/driving/${acceptedFacility.longitude},${acceptedFacility.latitude};${activeSOS.longitude},${activeSOS.latitude}?overview=full&geometries=geojson`

    fetch(url, { signal: controller.signal })
      .then((res) => res.json())
      .then((data) => {
        if (controller.signal.aborted) return
        const route = data?.routes?.[0]
        if (route?.geometry?.coordinates?.length) {
          const latLngs = route.geometry.coordinates.map(([lng, lat]) => [lat, lng])
          setStreetRoute({
            positions: latLngs,
            distanceKm: (route.distance / 1000).toFixed(2),
            etaMinutes: Math.max(1, Math.round(route.duration / 60)),
          })
        } else {
          setStreetRoute(null)
        }
      })
      .catch((err) => {
        if (err.name !== 'AbortError') setStreetRoute(null)
      })

    return () => controller.abort()
  }, [
    activeSOS?.latitude,
    activeSOS?.longitude,
    acceptedFacility?.latitude,
    acceptedFacility?.longitude,
  ])

  const acceptedKey = acceptedFacility
    ? String(acceptedFacility.id || acceptedFacility._id || acceptedFacility.name)
    : null
  const displayDistance = streetRoute ? streetRoute.distanceKm : acceptedFacility?.distance_km
  const displayEta = streetRoute ? streetRoute.etaMinutes : acceptedFacility?.eta_minutes

  return (
    <div className="flex flex-col w-full h-[calc(80vh-80px)] p-4 text-white rounded-lg shadow-lg">
      {/* Banner: Displayed ONLY after the facility accepts the ticket */}
      {acceptedFacility && (
        <div className="mb-2 px-3 py-2 rounded-lg bg-zinc-900/95 border border-emerald-500/40 flex flex-col gap-2 text-xs">
          <div className="flex items-center gap-2">
            <span className="w-2.5 h-2.5 rounded-full bg-emerald-400 animate-ping inline-block" />
            <span className="font-semibold text-emerald-300">
              Dispatched Response Facility (Accepted):
            </span>
          </div>

          <div className="px-2.5 py-1.5 rounded border border-emerald-500/50 bg-emerald-500/15 text-emerald-100">
            <div className="flex items-center justify-between gap-2">
              <span className="font-bold truncate">{acceptedFacility.name}</span>
              <span className="text-emerald-300 font-semibold whitespace-nowrap">
                {displayDistance} km (~{displayEta}m)
              </span>
            </div>
            <div className="text-[11px] text-zinc-300 truncate">
              {typeInfo(acceptedFacility.facility_type).label}
              {acceptedFacility.contact_number ? ` • ${acceptedFacility.contact_number}` : ''}
            </div>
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
            acceptedFacility={acceptedFacility}
            streetRoute={streetRoute}
          />

          {/* Road-Snapped Route to Accepted Facility Only */}
          {activeSOS?.latitude && activeSOS?.longitude && acceptedFacility && (
            <Polyline
              key={`route_${acceptedKey}`}
              positions={
                streetRoute?.positions || [
                  [activeSOS.latitude, activeSOS.longitude],
                  [acceptedFacility.latitude, acceptedFacility.longitude],
                ]
              }
              pathOptions={{
                color: '#10b981',
                weight: 5,
                opacity: 0.95,
              }}
            >
              <Tooltip permanent direction="center" className="text-xs font-semibold">
                Dispatched: {acceptedFacility.name}: {displayDistance} km • ~{displayEta} min
              </Tooltip>
            </Polyline>
          )}

          {/* Pulsing Ring Highlight on Accepted Facility Only */}
          {acceptedFacility && (
            <CircleMarker
              key={`ring_${acceptedKey}`}
              center={[acceptedFacility.latitude, acceptedFacility.longitude]}
              radius={24}
              pathOptions={{
                color: '#10b981',
                fillColor: '#10b981',
                fillOpacity: 0.25,
                weight: 4,
              }}
            />
          )}

          {/* User Active SOS Location Pin */}
          {activeSOS?.latitude && activeSOS?.longitude && (
            <Marker position={[activeSOS.latitude, activeSOS.longitude]} icon={sosUserIcon}>
              <Popup>
                <div className="text-neutral-900 text-xs p-1">
                  <h4 className="font-bold text-sm text-red-600 mb-1">Your Active SOS</h4>
                  <p><strong>Ticket:</strong> {activeSOS.ticketNumber || activeSOS.id}</p>
                  <p><strong>Barangay:</strong> {activeSOS.barangay}</p>
                  <p><strong>Type:</strong> {activeSOS.incidentType}</p>
                  <p>
                    <strong>Response Facility:</strong>{' '}
                    {acceptedFacility?.name || 'Awaiting Facility Acceptance'}
                  </p>
                </div>
              </Popup>
            </Marker>
          )}

          {/* Render Active Facility Markers */}
          {facilities.map((facility) => {
            const facId = String(facility.id || facility._id || facility.name)
            const isAccepted =
              Boolean(acceptedFacility) &&
              (facId === acceptedKey ||
                (facility.name || '').trim().toLowerCase() ===
                  (acceptedFacility.name || '').trim().toLowerCase())

            return (
              <Marker
                key={facId}
                position={[facility.latitude, facility.longitude]}
                icon={facilityIcon(facility.facility_type, isAccepted)}
              >
                <Popup>
                  <div className="text-neutral-900 text-xs p-1">
                    {isAccepted && (
                      <div className="mb-1 px-1.5 py-0.5 rounded text-[10px] font-bold inline-block bg-emerald-600 text-white">
                        DISPATCHED FACILITY ({displayDistance} km)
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