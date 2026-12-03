const API_BASE = import.meta.env.VITE_API_URL || 'http://127.0.0.1:8000';

export function getIncidentWSUrl() {
  return API_BASE.replace(/^http/, 'ws') + '/incidents/ws';
}

export async function getDropdownOptions() {
  const res = await fetch(`${API_BASE}/incidents/dropdown-options`);
  if (!res.ok) throw new Error('Failed to load dropdown options.');
  return res.json();
}

export async function sendSOSIncident(payload) {
  const res = await fetch(`${API_BASE}/incidents`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.detail || 'Failed to send SOS request.');
  return data;
}

export const createSosIncident = sendSOSIncident;

export async function checkActiveUserIncident(userIdOrEmail) {
  const res = await fetch(
    `${API_BASE}/incidents/active/${encodeURIComponent(userIdOrEmail)}`
  );
  const data = await res.json();
  if (!res.ok) throw new Error(data.detail || 'Failed to check active SOS.');
  return data;
}

export async function getMapIncidents() {
  const res = await fetch(`${API_BASE}/incidents/map`);
  const data = await res.json();
  if (!res.ok) throw new Error(data.detail || 'Failed to load map incidents.');
  return data;
}

export async function getIncidentHotspots(params = {}) {
  const query = new URLSearchParams();
  Object.entries(params).forEach(([key, val]) => {
    if (val !== undefined && val !== null && val !== '' && val !== 'all') {
      query.append(key, String(val));
    }
  });
  const qs = query.toString() ? `?${query.toString()}` : '';

  const res = await fetch(`${API_BASE}/incidents/hotspots${qs}`);
  if (res.ok) {
    return res.json();
  }

  // Fallback: compute barangay hotspots from /incidents/resolved if /hotspots route is not mounted
  const resolved = await getResolvedIncidents();
  const list = Array.isArray(resolved) ? resolved : resolved?.items || [];
  const grouped = {};

  list.forEach((item) => {
    const brgy = item.barangay || 'Poblacion';
    if (!grouped[brgy]) {
      grouped[brgy] = {
        barangay: brgy,
        latitude: Number(item.latitude) || 14.3323,
        longitude: Number(item.longitude) || 121.082,
        count: 0,
        high_risk_count: 0,
        incident_types: {},
      };
    }
    grouped[brgy].count += 1;
    if (String(item.risk_level || '').toLowerCase() === 'high') {
      grouped[brgy].high_risk_count += 1;
    }
    const incType = item.incident_type || 'MEDICAL ASSISTANCE';
    grouped[brgy].incident_types[incType] = (grouped[brgy].incident_types[incType] || 0) + 1;
  });

  return Object.values(grouped)
    .map((g) => ({
      ...g,
      risk_level:
        g.high_risk_count >= 5 || g.count >= 15
          ? 'High'
          : g.count >= 5
          ? 'Moderate'
          : 'Low',
    }))
    .sort((a, b) => b.count - a.count);
}

export async function updateIncidentStatus(referenceNo, status) {
  const res = await fetch(
    `${API_BASE}/incidents/${encodeURIComponent(referenceNo)}/status`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status }),
    }
  );
  const data = await res.json();
  if (!res.ok) throw new Error(data.detail || 'Failed to update incident status.');
  return data;
}

export async function classifyTicketDropdown(ticketOrRef, { priority, incident_type }) {
  const res = await fetch(
    `${API_BASE}/incidents/tickets/${encodeURIComponent(ticketOrRef)}/classify`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ priority, incident_type }),
    }
  );
  const data = await res.json();
  if (!res.ok) throw new Error(data.detail || 'Failed to update ticket classification.');
  return data;
}

export async function uploadTicketVoicemail(ticketOrRef, audioBlob) {
  const formData = new FormData();
  formData.append('audio_file', audioBlob, `${ticketOrRef}_voicemail.webm`);

  const res = await fetch(
    `${API_BASE}/incidents/${encodeURIComponent(ticketOrRef)}/voicemail`,
    {
      method: 'POST',
      body: formData,
    }
  );
  const data = await res.json();
  if (!res.ok) throw new Error(data.detail || 'Failed to upload voicemail.');
  return data;
}

export const uploadVoicemail = uploadTicketVoicemail;

export function getVoicemailUrl(fileId) {
  return `${API_BASE}/incidents/voicemail/${encodeURIComponent(fileId)}`;
}

export async function getResolvedIncidents() {
  const res = await fetch(`${API_BASE}/incidents/resolved`);
  const data = await res.json();
  if (!res.ok) throw new Error(data.detail || 'Failed to load resolved incidents.');
  return data;
}

export async function importIncidentsCsv(file) {
  const formData = new FormData();
  formData.append('file', file);

  const res = await fetch(`${API_BASE}/incidents/import-csv`, {
    method: 'POST',
    body: formData,
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.detail || 'Failed to import CSV file.');
  return data;
}