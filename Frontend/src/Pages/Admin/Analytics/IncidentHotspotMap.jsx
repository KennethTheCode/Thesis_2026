import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { CircleMarker, MapContainer, Popup, TileLayer, Tooltip, useMap } from 'react-leaflet'
import 'leaflet/dist/leaflet.css'
import { INCIDENT_TYPE_OPTIONS, MONTH_OPTIONS, YEAR_OPTIONS } from '../Incidents/incidentCsvParser.js'
import { getDecisionTreeRisk, getIncidentWSUrl } from './SpatialAnalysisApi.js'

const BINAN_CENTER = [14.3165, 121.0765]

const RISK_STYLE = {
  high: {
    color: '#ef4444',
    fillColor: '#ef4444',
    badge: 'bg-red-500/20 text-red-400 border-red-500/30',
    label: 'High Risk',
  },
  moderate: {
    color: '#f59e0b',
    fillColor: '#f59e0b',
    badge: 'bg-amber-500/20 text-amber-400 border-amber-500/30',
    label: 'Moderate Risk',
  },
  low: {
    color: '#10b981',
    fillColor: '#10b981',
    badge: 'bg-emerald-500/20 text-emerald-400 border-emerald-500/30',
    label: 'Low Risk',
  },
}

const RISK_FILTER_OPTIONS = [
  { value: 'all', label: 'All Risk Levels' },
  { value: 'high', label: 'High Risk' },
  { value: 'moderate', label: 'Moderate Risk' },
  { value: 'low', label: 'Low Risk' },
]

function FlyToBarangay({ target }) {
  const map = useMap()
  useEffect(() => {
    if (target && target.latitude && target.longitude) {
      map.flyTo([target.latitude, target.longitude], 15, { duration: 0.8 })
    }
  }, [target, map])
  return null
}

function IncidentHotspotMap() {
  const [hotspots, setHotspots] = useState([])
  const [dtInsights, setDtInsights] = useState({ top_features: [], rules_summary: '' })
  const [showRulesPanel, setShowRulesPanel] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [selectedBarangay, setSelectedBarangay] = useState(null)

  const [riskFilter, setRiskFilter] = useState('all')
  const [yearFilter, setYearFilter] = useState('all')
  const [monthFilter, setMonthFilter] = useState('all')
  const [typeFilter, setTypeFilter] = useState('all')

  const loadDecisionTreeMap = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const dtData = await getDecisionTreeRisk({
        year: yearFilter,
        month: monthFilter,
        incidentType: typeFilter,
      })
      setHotspots(dtData.barangays || [])
      setDtInsights({
        top_features: dtData.top_features || [],
        rules_summary: dtData.rules_summary || '',
      })
    } catch (err) {
      setError(err.message || 'Failed to load Decision Tree risk map data.')
    } finally {
      setLoading(false)
    }
  }, [yearFilter, monthFilter, typeFilter])

  useEffect(() => {
    loadDecisionTreeMap()
  }, [loadDecisionTreeMap])

  // Auto-refresh map when a live SOS incident is resolved
  useEffect(() => {
    const ws = new WebSocket(getIncidentWSUrl())
    ws.onmessage = (event) => {
      try {
        const payload = JSON.parse(event.data)
        if (payload.event === 'INCIDENT_STATUS_UPDATED' && payload.data?.status === 'resolved') {
          loadDecisionTreeMap()
        }
      } catch (err) {
        console.error('Decision Tree map WS error:', err)
      }
    }
    return () => ws.close()
  }, [loadDecisionTreeMap])

  const filteredHotspots = useMemo(() => {
    if (riskFilter === 'all') return hotspots
    return hotspots.filter((spot) => (spot.risk_level || '').toLowerCase() === riskFilter)
  }, [hotspots, riskFilter])

  const { totalIncidents, maxCount } = useMemo(() => {
    const total = filteredHotspots.reduce((sum, item) => sum + (item.total_incidents || 0), 0)
    const max = filteredHotspots.reduce((m, item) => Math.max(m, item.total_incidents || 0), 1)
    return { totalIncidents: total, maxCount: max }
  }, [filteredHotspots])

  const getRadius = (count) => {
    const normalized = Math.sqrt((count || 0) / maxCount)
    return Math.round(10 + normalized * 24)
  }

  return (
    <div className="bg-zinc-900 border border-zinc-800 rounded w-full p-3 flex flex-col gap-3 text-white">
      {/* Header & Filters */}
      <div className="flex flex-wrap justify-between items-center border-b border-zinc-800 pb-2.5 gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-sm font-bold text-white">
            Biñan City Incident Risk Map (Decision Tree)
          </h2>
          <span className="px-2 py-0.5 rounded-full bg-red-500/15 text-red-400 text-[10px] font-semibold">
            {totalIncidents.toLocaleString()} Total Incidents
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setShowRulesPanel((prev) => !prev)}
            className="px-2.5 py-1.5 rounded bg-blue-500/15 hover:bg-blue-500/25 border border-blue-500/30 text-xs text-blue-300 font-medium cursor-pointer transition-colors"
          >
            {showRulesPanel ? 'Hide XAI Rules' : 'View XAI Rules'}
          </button>

          <select
            value={riskFilter}
            onChange={(e) => {
              setRiskFilter(e.target.value)
              setSelectedBarangay(null)
            }}
            className="bg-zinc-800/70 border border-zinc-700 rounded px-2.5 py-1.5 text-xs text-zinc-200 focus:outline-none focus:border-zinc-500 cursor-pointer"
          >
            {RISK_FILTER_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>

          <select
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value)}
            className="bg-zinc-800/70 border border-zinc-700 rounded px-2.5 py-1.5 text-xs text-zinc-200 focus:outline-none focus:border-zinc-500 cursor-pointer"
          >
            <option value="all">All Incident Types</option>
            {INCIDENT_TYPE_OPTIONS.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>

          <select
            value={yearFilter}
            onChange={(e) => setYearFilter(e.target.value)}
            className="bg-zinc-800/70 border border-zinc-700 rounded px-2.5 py-1.5 text-xs text-zinc-200 focus:outline-none focus:border-zinc-500 cursor-pointer"
          >
            <option value="all">All Years</option>
            {YEAR_OPTIONS.map((yr) => (
              <option key={yr} value={yr}>
                {yr}
              </option>
            ))}
          </select>

          <select
            value={monthFilter}
            onChange={(e) => setMonthFilter(e.target.value)}
            className="bg-zinc-800/70 border border-zinc-700 rounded px-2.5 py-1.5 text-xs text-zinc-200 focus:outline-none focus:border-zinc-500 cursor-pointer"
          >
            <option value="all">All Months</option>
            {MONTH_OPTIONS.map((m) => (
              <option key={m.value} value={m.value}>
                {m.label}
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={loadDecisionTreeMap}
            className="px-2.5 py-1.5 rounded bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-xs text-zinc-200 cursor-pointer transition-colors"
          >
            Refresh
          </button>
        </div>
      </div>

      {error && (
        <p className="text-red-400 text-xs border border-red-500/30 bg-red-500/10 rounded px-2.5 py-1.5">
          {error}
        </p>
      )}

      {/* Collapsible Decision Tree XAI Rules & Feature Importance Panel */}
      {showRulesPanel && (
        <div className="bg-zinc-950/80 border border-zinc-800 rounded p-3 grid grid-cols-1 lg:grid-cols-2 gap-3 text-xs">
          <div>
            <div className="font-semibold text-zinc-200 mb-1.5">
              Top CART Gini Feature Importances
            </div>
            <div className="space-y-1.5">
              {dtInsights.top_features.map((item) => (
                <div key={item.feature} className="space-y-0.5">
                  <div className="flex justify-between text-[11px] text-zinc-300">
                    <span className="font-mono">{item.feature}</span>
                    <span>{item.importance}%</span>
                  </div>
                  <div className="w-full bg-zinc-800 h-1.5 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-blue-500 rounded-full"
                      style={{ width: `${Math.min(100, item.importance)}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div>
            <div className="font-semibold text-zinc-200 mb-1.5">
              Decision Tree Splitting Rules (Depth 1–3)
            </div>
            <pre className="bg-zinc-900 border border-zinc-800 rounded p-2 text-[10px] text-zinc-300 overflow-x-auto max-h-36">
              {dtInsights.rules_summary || 'No rules available.'}
            </pre>
          </div>
        </div>
      )}

      {/* Map + Ranked Risk Sidebar */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-3 h-[58vh]">
        <div className="lg:col-span-2 rounded border border-zinc-800 overflow-hidden relative z-0">
          <MapContainer
            center={BINAN_CENTER}
            zoom={13}
            className="w-full h-full"
            scrollWheelZoom={true}
          >
            <TileLayer
              attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
              url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
            />

            <FlyToBarangay target={selectedBarangay} />

            {filteredHotspots.map((spot) => {
              const style = RISK_STYLE[spot.risk_level] || RISK_STYLE.low
              return (
                <CircleMarker
                  key={spot.barangay}
                  center={[spot.latitude, spot.longitude]}
                  radius={getRadius(spot.total_incidents)}
                  pathOptions={{
                    color: style.color,
                    fillColor: style.fillColor,
                    fillOpacity: 0.45,
                    weight: 2,
                  }}
                  eventHandlers={{
                    click: () => setSelectedBarangay(spot),
                  }}
                >
                  <Tooltip direction="top" offset={[0, -6]}>
                    <span className="font-semibold">{spot.barangay}</span>: {spot.total_incidents}{' '}
                    incidents ({style.label}
                    {spot.confidence ? ` • ${spot.confidence}%` : ''})
                  </Tooltip>

                  <Popup>
                    <div className="text-zinc-900 text-xs space-y-1 min-w-[210px]">
                      <div className="font-bold text-sm">{spot.barangay}</div>
                      <div>
                        <span className="font-semibold">Predicted Risk:</span> {spot.risk_label}
                        {spot.confidence ? ` (${spot.confidence}% conf.)` : ''}
                      </div>
                      <div>
                        <span className="font-semibold">Total Incidents:</span>{' '}
                        {spot.total_incidents}
                      </div>
                      <div>
                        <span className="font-semibold">Primary Type:</span>{' '}
                        {spot.top_incident_type}
                      </div>
                      {Array.isArray(spot.decision_factors) && (
                        <div>
                          <span className="font-semibold">Decision Factors:</span>{' '}
                          {spot.decision_factors.join(', ')}
                        </div>
                      )}
                      {spot.landmark_reference && (
                        <div className="text-zinc-600 text-[11px]">{spot.landmark_reference}</div>
                      )}
                    </div>
                  </Popup>
                </CircleMarker>
              )
            })}
          </MapContainer>

          {/* Decision Tree Legend Overlay */}
          <div className="absolute bottom-3 left-3 z-[1000] bg-zinc-900/90 border border-zinc-700 rounded px-2.5 py-2 text-[11px] space-y-1">
            <div className="font-semibold text-zinc-300">Decision Tree Risk Levels (CART)</div>
            <div className="flex items-center gap-1.5 text-zinc-400">
              <span className="w-2.5 h-2.5 rounded-full bg-red-500 inline-block" />
              <span>Predicted High Risk</span>
            </div>
            <div className="flex items-center gap-1.5 text-zinc-400">
              <span className="w-2.5 h-2.5 rounded-full bg-amber-500 inline-block" />
              <span>Predicted Moderate Risk</span>
            </div>
            <div className="flex items-center gap-1.5 text-zinc-400">
              <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 inline-block" />
              <span>Predicted Low Risk</span>
            </div>
          </div>
        </div>

        {/* Ranked Barangays Sidebar */}
        <div className="bg-zinc-950/60 border border-zinc-800 rounded p-2.5 flex flex-col gap-2 overflow-hidden">
          <div className="flex justify-between items-center border-b border-zinc-800 pb-1.5">
            <span className="text-xs font-bold text-zinc-200">Predicted Risk Ranking</span>
            <span className="text-[11px] text-zinc-400">{filteredHotspots.length} Barangays</span>
          </div>

          <div className="flex-1 overflow-y-auto space-y-1.5 pr-1">
            {loading && (
              <p className="text-xs text-zinc-500 text-center py-8">
                Evaluating barangays with Decision Tree...
              </p>
            )}

            {!loading && filteredHotspots.length === 0 && (
              <p className="text-xs text-zinc-500 text-center py-8">
                No barangays match the selected risk or incident filters.
              </p>
            )}

            {!loading &&
              filteredHotspots.map((spot, idx) => {
                const style = RISK_STYLE[spot.risk_level] || RISK_STYLE.low
                const pct = totalIncidents
                  ? ((spot.total_incidents / totalIncidents) * 100).toFixed(1)
                  : '0.0'
                const isSelected = selectedBarangay?.barangay === spot.barangay

                return (
                  <button
                    key={spot.barangay}
                    type="button"
                    onClick={() => setSelectedBarangay(spot)}
                    className={`w-full text-left p-2 rounded border transition-colors cursor-pointer ${
                      isSelected
                        ? 'bg-zinc-800 border-zinc-600'
                        : 'bg-zinc-900/70 border-zinc-800 hover:bg-zinc-800/50'
                    }`}
                  >
                    <div className="flex justify-between items-center gap-2">
                      <span className="text-xs font-semibold text-zinc-100 truncate">
                        #{idx + 1} {spot.barangay}
                      </span>
                      <span
                        className={`px-1.5 py-0.5 rounded border text-[10px] font-medium ${style.badge}`}
                      >
                        {spot.confidence
                          ? `${spot.total_incidents} • ${spot.confidence}%`
                          : `${spot.total_incidents} (${pct}%)`}
                      </span>
                    </div>

                    <div className="mt-1 flex justify-between items-center text-[11px] text-zinc-400">
                      <span>Top: {spot.top_incident_type}</span>
                      <span>{style.label}</span>
                    </div>

                    {Array.isArray(spot.decision_factors) && (
                      <div className="mt-1 text-[10px] text-zinc-500 truncate">
                        {spot.decision_factors.join(' • ')}
                      </div>
                    )}

                    <div className="mt-1.5 w-full bg-zinc-800 h-1.5 rounded-full overflow-hidden">
                      <div
                        className="h-full rounded-full"
                        style={{
                          width: `${Math.max(6, (spot.total_incidents / maxCount) * 100)}%`,
                          backgroundColor: style.color,
                        }}
                      />
                    </div>
                  </button>
                )
              })}
          </div>
        </div>
      </div>
    </div>
  )
}

export default IncidentHotspotMap