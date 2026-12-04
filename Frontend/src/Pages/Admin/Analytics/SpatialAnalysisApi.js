import { getIncidentWSUrl } from '../Incidents/IncidentApi.js'

const API_BASE_URL = import.meta.env.VITE_API_URL || 'http://localhost:8000'

export { getIncidentWSUrl }

export async function getDecisionTreeRisk({
  year = 'all',
  month = 'all',
  incidentType = 'all',
} = {}) {
  const params = new URLSearchParams()

  if (year && year !== 'all') {
    params.append('year', String(year))
  }
  if (month && month !== 'all') {
    params.append('month', String(month))
  }
  if (incidentType && incidentType !== 'all') {
    params.append('incident_type', incidentType)
  }

  const queryString = params.toString()
  const url = `${API_BASE_URL}/incidents/decision-tree-risk${
    queryString ? `?${queryString}` : ''
  }`

  const response = await fetch(url)

  if (!response.ok) {
    const errBody = await response.json().catch(() => ({}))
    throw new Error(
      errBody.detail || `Failed to compute Decision Tree risk (${response.status})`
    )
  }

  return response.json()
}