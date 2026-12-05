const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:8000'
const PAGE_SIZE = 5

async function parseResponse(res, fallbackMsg) {
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    const detail = Array.isArray(data.detail)
      ? data.detail.map((d) => d.msg).join(', ')
      : data.detail || fallbackMsg
    throw new Error(detail)
  }
  return data
}

export async function loginFacility({ username, passkey }) {
  const res = await fetch(`${API_URL}/facilities/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify({ username, passkey }),
  })
  return parseResponse(res, 'Invalid facility username or passkey.')
}

export async function getFacilities({
  status = 'active',
  search = '',
  facility_type = '',
  barangay = '',
  page = 1,
} = {}) {
  const params = new URLSearchParams()
  if (status) params.set('status', status)
  if (search && search.trim()) params.set('q', search.trim())
  if (facility_type) params.set('facility_type', facility_type)
  if (barangay) params.set('barangay', barangay)

  const res = await fetch(`${API_URL}/facilities/?${params.toString()}`, {
    credentials: 'include',
  })
  const raw = await parseResponse(res, 'Failed to load facilities.')

  if (Array.isArray(raw)) {
    const total = raw.length
    const pages = Math.max(1, Math.ceil(total / PAGE_SIZE))
    const safePage = Math.min(Math.max(1, page), pages)
    const start = (safePage - 1) * PAGE_SIZE
    return {
      items: raw.slice(start, start + PAGE_SIZE),
      total,
      pages,
      page: safePage,
    }
  }

  const items = Array.isArray(raw?.items) ? raw.items : []
  const total = typeof raw?.total === 'number' ? raw.total : items.length
  const pages =
    typeof raw?.pages === 'number'
      ? Math.max(1, raw.pages)
      : Math.max(1, Math.ceil(total / PAGE_SIZE))
  return { items, total, pages, page }
}

export async function getMapFacilities() {
  const res = await fetch(`${API_URL}/facilities/map`, {
    credentials: 'include',
  })
  const data = await parseResponse(res, 'Failed to load map facilities.')
  return Array.isArray(data) ? data : []
}

export async function createFacility(payload) {
  const res = await fetch(`${API_URL}/facilities/`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify(payload),
  })
  return parseResponse(res, 'Failed to create facility.')
}

export async function updateFacility(id, payload) {
  const res = await fetch(`${API_URL}/facilities/${id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify(payload),
  })
  return parseResponse(res, 'Failed to update facility.')
}

export async function archiveFacility(id) {
  const res = await fetch(`${API_URL}/facilities/${id}`, {
    method: 'DELETE',
    credentials: 'include',
  })
  return parseResponse(res, 'Failed to archive facility.')
}

export async function restoreFacility(id) {
  const res = await fetch(`${API_URL}/facilities/${id}/restore`, {
    method: 'POST',
    credentials: 'include',
  })
  return parseResponse(res, 'Failed to restore facility.')
}